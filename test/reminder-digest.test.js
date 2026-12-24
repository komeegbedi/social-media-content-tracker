/* Durable reminder digest — Firestore-bound (emulator).
   Proves the email requirement is durably recorded (so a crash after an instance
   is marked processed can't lose it) and flushed idempotently, retrying only
   non-terminal outcomes.

     node --test test/reminder-digest.test.js      (vs a running emulator)
     npm run test:emulator                         (throwaway emulator) */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.GCLOUD_PROJECT = "demo-digest-test";
process.env.FIRESTORE_EMULATOR_HOST ||= "127.0.0.1:8080";
process.env.FUNCTIONS_EMULATOR = "true";

const { db } = await import("../functions/lib.js");
const { enqueueDigestItem, flushDigests, digestId } = await import("../functions/reminderDigest.js");

const DAY = "2026-07-27";
const byUid = { u1: { uid: "u1", name: "Ada", status: "approved", email: "ada@example.com" } };
const col = () => db.collection("reminderDigests");
const getDigest = (uid) => col().doc(digestId(uid, DAY)).get().then((s) => s.data());

beforeEach(async () => {
  const snap = await col().get();
  await Promise.all(snap.docs.map((d) => d.ref.delete()));
});

test("enqueue durably records a pending digest; arrayUnion dedupes identical items", async () => {
  await enqueueDigestItem("u1", DAY, { taskId: "t1", title: "X", dueText: "due tomorrow" });
  await enqueueDigestItem("u1", DAY, { taskId: "t1", title: "X", dueText: "due tomorrow" }); // reclaim → no-op
  await enqueueDigestItem("u1", DAY, { taskId: "t2", title: "Y", dueText: "due today" });
  const d = await getDigest("u1");
  assert.equal(d.status, "pending");
  assert.equal(d.items.length, 2);
  assert.equal(d.notificationId, `reminderdigest_u1_${DAY}`);
});

test("flush sends a pending digest and marks it done; a second flush is a no-op", async () => {
  await enqueueDigestItem("u1", DAY, { taskId: "t1", title: "X", dueText: "due" });
  let calls = 0;
  const send = async () => { calls++; return { status: "sent" }; };
  const r1 = await flushDigests({ byUid, send });
  assert.equal(r1.sent, 1);
  assert.equal((await getDigest("u1")).status, "sent");

  const r2 = await flushDigests({ byUid, send }); // nothing pending now
  assert.equal(r2.sent, 0);
  assert.equal(calls, 1, "an already-sent digest is never re-sent");
});

test("a non-terminal (uncertain) send leaves the digest pending for retry", async () => {
  await enqueueDigestItem("u1", DAY, { taskId: "t1", title: "X", dueText: "due" });
  const r = await flushDigests({ byUid, send: async () => ({ status: "unknown" }) });
  assert.equal(r.retry, 1);
  assert.equal((await getDigest("u1")).status, "pending"); // will be retried next run

  // Later the provider resolves → sent.
  const r2 = await flushDigests({ byUid, send: async () => ({ status: "sent" }) });
  assert.equal(r2.sent, 1);
  assert.equal((await getDigest("u1")).status, "sent");
});

test("a digest for a removed recipient is closed out, not retried forever", async () => {
  await enqueueDigestItem("ghost", DAY, { taskId: "t1", title: "X", dueText: "due" });
  const r = await flushDigests({ byUid, send: async () => ({ status: "sent" }) }); // 'ghost' not in byUid
  assert.equal(r.sent, 0);
  assert.equal((await getDigest("ghost")).status, "sent");
});

/* ---- Finding 4.3: eligibility and task state are re-checked when the digest is SENT ---- */
test("4.3: a digest is not emailed to a recipient who became ineligible or turned email/reminders off", async () => {
  const cases = [
    ["disabled", { uid: "d1", name: "D", status: "approved", disabled: true, email: "d@example.com" }, "ineligible-recipient"],
    ["became QA", { uid: "d2", name: "Q", status: "approved", qa: true, email: "q@example.com" }, "ineligible-recipient"],
    ["removed (tombstone)", { uid: "d3", name: "R", status: "removed", disabled: true }, "ineligible-recipient"],
    ["email off", { uid: "d4", name: "E", status: "approved", email: "e@example.com", notifPrefs: { email: false } }, "email-off"],
    ["reminders off", { uid: "d5", name: "F", status: "approved", email: "f@example.com", notifPrefs: { perType: { reminder: false } } }, "type-off"],
  ];
  const users = Object.fromEntries(cases.map(([, u]) => [u.uid, u]));
  for (const [, u] of cases) await enqueueDigestItem(u.uid, DAY, { taskId: "t1", title: "X", dueText: "due" });
  let calls = 0;
  await flushDigests({ byUid: users, send: async () => { calls++; return { status: "sent" }; } });
  assert.equal(calls, 0, "nothing is sent");
  for (const [label, u, note] of cases) {
    const d = await getDigest(u.uid);
    assert.equal(d.status, "skipped", label);
    assert.equal(d.note, note, label);
  }
});

test("4.3: tasks trashed or Posted since the reminder are left out; nothing left → no email", async () => {
  await db.doc("tasks/t1").set({ title: "X", status: "In Progress" });
  await db.doc("tasks/t3").set({ title: "Z", status: "Posted" });
  await db.doc("tasks/t4").set({ title: "W", status: "In Progress", deletedAt: new Date() });
  await enqueueDigestItem("u1", DAY, { taskId: "t1", title: "X", dueText: "due" });
  await enqueueDigestItem("u1", DAY, { taskId: "t3", title: "Z", dueText: "due" });
  await enqueueDigestItem("u1", DAY, { taskId: "t4", title: "W", dueText: "due" });
  const seen = [];
  await flushDigests({ byUid, send: async ({ items }) => { seen.push(items.map((i) => i.taskId)); return { status: "sent" }; } });
  assert.deepEqual(seen, [["t1"]]);

  await col().doc(digestId("u1", DAY)).delete();
  await enqueueDigestItem("u1", DAY, { taskId: "t3", title: "Z", dueText: "due" });
  let calls = 0;
  await flushDigests({ byUid, send: async () => { calls++; return { status: "sent" }; } });
  assert.equal(calls, 0);
  assert.equal((await getDigest("u1")).note, "no-active-items");
});

/* ---- the recipient is re-checked against the task's CURRENT assignment at send time ---- */
const people = {
  u1: { uid: "u1", name: "Ada", status: "approved", email: "ada@example.com" },
  u2: { uid: "u2", name: "Bo", status: "approved", email: "bo@example.com" },
  l1: { uid: "l1", name: "Lee", status: "approved", lead: true, email: "lee@example.com" },
};
const task = (id, data) => db.collection("tasks").doc(id).set({ title: id, type: "Reel", status: "In Progress", ...data });
const sentItems = () => { const got = []; return { got, send: async ({ items }) => { got.push(items.map((i) => i.taskId)); return { status: "sent" }; } }; };

test("someone taken off the task after the reminder was queued isn't emailed about it", async () => {
  await task("dg-1", { owner: "Bo", ownerUid: "u2", assigneeUids: ["u2"] });                // u1 was removed meanwhile
  await task("dg-2", { owner: "Ada", ownerUid: "u1", assigneeUids: ["u1"] });               // still u1's
  await enqueueDigestItem("u1", DAY, { taskId: "dg-1", title: "A", dueText: "due", roles: ["owner", "crew"] });
  await enqueueDigestItem("u1", DAY, { taskId: "dg-2", title: "B", dueText: "due", roles: ["owner", "crew"] });
  const s = sentItems();
  await flushDigests({ byUid: people, send: s.send });
  assert.deepEqual(s.got, [["dg-2"]]);
});

test("if nothing is still theirs, no email is sent and the digest is skipped", async () => {
  await task("dg-3", { owner: "Bo", ownerUid: "u2", assigneeUids: ["u2"] });
  await enqueueDigestItem("u1", DAY, { taskId: "dg-3", title: "C", dueText: "due", roles: ["owner"] });
  const s = sentItems();
  await flushDigests({ byUid: people, send: s.send });
  assert.deepEqual(s.got, []);
  const d = await getDigest("u1");
  assert.equal(d.status, "skipped");
  assert.equal(d.note, "no-active-items");
});

test("a crew reminder stays only while they're still crew; a lead reminder follows the lead flag", async () => {
  await task("dg-4", { owner: "Bo", ownerUid: "u2", assigneeUids: ["u2", "u1"] });          // u1 is crew
  await enqueueDigestItem("u1", DAY, { taskId: "dg-4", title: "D", dueText: "due", roles: ["crew"] });
  await enqueueDigestItem("l1", DAY, { taskId: "dg-4", title: "D", dueText: "due", roles: ["lead"] });
  const s = sentItems();
  await flushDigests({ byUid: people, send: s.send });
  assert.deepEqual(s.got.sort(), [["dg-4"], ["dg-4"]]);
});

test("an item queued before roles were recorded (across the release) keeps the previous behaviour", async () => {
  await task("dg-5", { owner: "Bo", ownerUid: "u2", assigneeUids: ["u2"] });
  await enqueueDigestItem("u1", DAY, { taskId: "dg-5", title: "E", dueText: "due" });        // legacy item: no roles
  const s = sentItems();
  await flushDigests({ byUid: people, send: s.send });
  assert.deepEqual(s.got, [["dg-5"]]);
});

/* ---- each queued reminder is checked on its own roles BEFORE one row per task is kept ---- */
const sentRows = () => { const got = []; return { got, send: async ({ items }) => { got.push(items.map((i) => `${i.taskId}:${i.title}`)); return { status: "sent" }; } }; };
const item = (taskId, title, roles) => ({ taskId, title, dueText: "due", ...(roles ? { roles } : {}) });

test("same task, several reminder roles that all still apply: one digest row", async () => {
  await task("dr-1", { owner: "Ada", ownerUid: "u1", assigneeUids: ["u1"] });
  await enqueueDigestItem("u1", DAY, item("dr-1", "owner", ["owner"]));
  await enqueueDigestItem("u1", DAY, item("dr-1", "crew", ["owner", "crew"]));
  const s = sentRows();
  await flushDigests({ byUid: people, send: s.send });
  assert.deepEqual(s.got, [["dr-1:owner"]]);
});

test("the first reminder for a task no longer applies but a later one does: the task stays in the digest", async () => {
  await task("dr-2", { owner: "Bo", ownerUid: "u2", assigneeUids: ["u2", "u1"] });          // u1 moved from owner to crew
  await enqueueDigestItem("u1", DAY, item("dr-2", "first", ["owner"]));
  await enqueueDigestItem("u1", DAY, item("dr-2", "second", ["crew"]));
  const s = sentRows();
  await flushDigests({ byUid: people, send: s.send });
  assert.deepEqual(s.got, [["dr-2:second"]]);
});

test("only the later reminder no longer applies: the first one is the row", async () => {
  await task("dr-3", { owner: "Bo", ownerUid: "u2", assigneeUids: ["u2", "u1"] });
  await enqueueDigestItem("u1", DAY, item("dr-3", "first", ["crew"]));
  await enqueueDigestItem("u1", DAY, item("dr-3", "second", ["owner"]));
  const s = sentRows();
  await flushDigests({ byUid: people, send: s.send });
  assert.deepEqual(s.got, [["dr-3:first"]]);
});

test("no reminder for the task applies any more: nothing is sent", async () => {
  await task("dr-4", { owner: "Bo", ownerUid: "u2", assigneeUids: ["u2"] });
  await enqueueDigestItem("u1", DAY, item("dr-4", "first", ["owner"]));
  await enqueueDigestItem("u1", DAY, item("dr-4", "second", ["crew"]));
  const s = sentRows();
  await flushDigests({ byUid: people, send: s.send });
  assert.deepEqual(s.got, []);
  assert.equal((await getDigest("u1")).note, "no-active-items");
});

test("duplicate reminders for one task: identical ones are stored once, near-identical ones give one row", async () => {
  await task("dr-5", { owner: "Ada", ownerUid: "u1", assigneeUids: ["u1"] });
  await enqueueDigestItem("u1", DAY, item("dr-5", "same", ["owner"]));
  await enqueueDigestItem("u1", DAY, item("dr-5", "same", ["owner"]));
  assert.equal((await getDigest("u1")).items.length, 1);
  await enqueueDigestItem("u1", DAY, { ...item("dr-5", "same", ["owner"]), dueText: "due tomorrow" });
  const s = sentRows();
  await flushDigests({ byUid: people, send: s.send });
  assert.deepEqual(s.got, [["dr-5:same"]]);
});

test("legacy (no roles) and current items mixed: legacy items keep the old rule; current items are checked", async () => {
  await task("dr-6", { owner: "Bo", ownerUid: "u2", assigneeUids: ["u2"] });
  await task("dr-7", { owner: "Bo", ownerUid: "u2", assigneeUids: ["u2"] });
  await enqueueDigestItem("u1", DAY, item("dr-6", "current", ["owner"]));   // no longer u1's
  await enqueueDigestItem("u1", DAY, item("dr-6", "legacy"));               // legacy: no assignment check
  await enqueueDigestItem("u1", DAY, item("dr-7", "current", ["owner"]));   // no longer u1's, no legacy item
  const s = sentRows();
  await flushDigests({ byUid: people, send: s.send });
  assert.deepEqual(s.got, [["dr-6:legacy"]]);
});

test("different tasks are judged independently", async () => {
  await task("dr-8", { owner: "Ada", ownerUid: "u1", assigneeUids: ["u1"] });
  await task("dr-9", { owner: "Bo", ownerUid: "u2", assigneeUids: ["u2"] });
  await task("dr-10", { owner: "Bo", ownerUid: "u2", assigneeUids: ["u2", "u1"] });
  await enqueueDigestItem("u1", DAY, item("dr-9", "gone", ["owner"]));
  await enqueueDigestItem("u1", DAY, item("dr-8", "owner", ["owner"]));
  await enqueueDigestItem("u1", DAY, item("dr-10", "crew", ["crew"]));
  await enqueueDigestItem("u1", DAY, item("dr-9", "still gone", ["crew"]));
  const s = sentRows();
  await flushDigests({ byUid: people, send: s.send });
  assert.deepEqual(s.got, [["dr-8:owner", "dr-10:crew"]]);
});
