/* Concurrent task edits against the REAL rules (findings 1.1 and 1.2).
   Drives the same client code paths as src/App.jsx — the editor's transactional save
   (planTaskEdit), per-key link writes (links.<key>) and the workflow transition with
   link edits (planTransition) — through the Web SDK as signed-in users.

     npm run test:emulator   (throwaway emulator) */
import { assertThrowawayProject } from "./emulatorGuard.js";
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import { doc, setDoc, getDoc, updateDoc, serverTimestamp, runTransaction } from "firebase/firestore";
import { editorSnapshot, planTaskEdit } from "../src/taskEdit.js";
import { planTransition, workflowCapability, retryTransitionOnce } from "../src/workflowTransition.js";
import { isTaskAssignee } from "../src/data.js";

const PROJECT_ID = assertThrowawayProject("demo-task-concurrency");
let env;
const emu = (v, port) => { const [h, p] = String(process.env[v] || "").split(":"); return { host: h || "127.0.0.1", port: Number(p) || port }; };
const seed = (path, id, data) => env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), path, id), data));
const as = (uid) => env.authenticatedContext(uid).firestore();
const read = async (id) => { let d; await env.withSecurityRulesDisabled(async (ctx) => { d = (await getDoc(doc(ctx.firestore(), "tasks", id))).data(); }); return d; };

const USERS = {
  admin: { name: "Ada Admin", role: "admin", status: "approved" },
  owner: { name: "Otis Owner", role: "member", status: "approved" },
  member: { name: "Mel Member", role: "member", status: "approved" },
  outsider: { name: "Odell Outsider", role: "member", status: "approved" },
  qa: { name: "Quinn QA", role: "member", status: "approved", qa: true },
};
const roster = Object.entries(USERS).map(([id, u]) => ({ id, ...u }));
const poster = (over = {}) => ({
  title: "easter poster", type: "Poster", status: "In Progress", priority: "Medium", brief: "b",
  postDate: "2027-04-01", reminders: [{ id: "r1" }],
  owner: "Otis Owner", ownerUid: "owner", support: [{ name: "Mel Member", uid: "member", role: "design" }],
  assigneeUids: ["owner", "member"],
  links: { ig: "https://x.com/ig", landscape: "https://x.com/land" }, blockedOn: "",
  activity: [{ type: "created", by: "Ada Admin", at: 1 }, { type: "started", by: "Otis Owner", uid: "owner", at: 2 }],
  ...over,
});

// The editor's save, exactly as App.saveTask runs it.
const editorSave = (db, id, baseline, form, opts = {}) => runTransaction(db, async (tx) => {
  const ref = doc(db, "tasks", id);
  const snap = await tx.get(ref);
  const p = planTaskEdit(snap.exists() ? snap.data() : null, baseline, form, roster, opts);
  if (p.ok && !p.noop) tx.update(ref, { ...p.update, updatedAt: serverTimestamp() });
  return p;
});
// A workflow transition, exactly as App.advanceTask runs it.
const advance = (db, uid, id, opts) => retryTransitionOnce(() => runTransaction(db, async (tx) => {
  const ref = doc(db, "tasks", id);
  const snap = await tx.get(ref);
  const actor = { uid, name: USERS[uid].name, cap: workflowCapability({ id: uid, ...USERS[uid] }, opts.kind) };
  const plan = planTransition(snap.exists() ? snap.data() : null, { ...opts, actor });
  if (plan.ok && !plan.idempotent) tx.update(ref, { ...plan.update, updatedAt: serverTimestamp() });
  return plan;
}));
const setLinkField = (db, id, key, value) => updateDoc(doc(db, "tasks", id), { [`links.${key}`]: value, updatedAt: serverTimestamp() });

before(async () => {
  env = await initializeTestEnvironment({ projectId: PROJECT_ID, firestore: { rules: readFileSync("firestore.rules", "utf8"), ...emu("FIRESTORE_EMULATOR_HOST", 8080) } });
});
after(async () => { if (env) await env.cleanup(); });
beforeEach(async () => { await env.clearFirestore(); for (const [k, u] of Object.entries(USERS)) await seed("users", k, u); });

/* ---- 1.1: the admin editor ---- */

test("1.1 a stale editor save keeps a member's newer links and blocker (only the edited field is written)", async () => {
  await seed("tasks", "t1", poster());
  const opened = await read("t1");
  const baseline = editorSnapshot(opened); const form = { ...baseline, postDate: "2027-04-03" };
  await assertSucceeds(setLinkField(as("member"), "t1", "landscape", "https://x.com/land-NEW"));
  await assertSucceeds(updateDoc(doc(as("member"), "tasks", "t1"), { blockedOn: "waiting on music", updatedAt: serverTimestamp() }));
  const plan = await assertSucceeds(editorSave(as("admin"), "t1", baseline, form));
  assert.deepEqual(Object.keys(plan.update), ["postDate"]);
  const t = await read("t1");
  assert.equal(t.postDate, "2027-04-03");
  assert.equal(t.links.landscape, "https://x.com/land-NEW");
  assert.equal(t.blockedOn, "waiting on music");
});

test("1.1 a status change while the editor was open: the edit still saves and history is intact", async () => {
  await seed("tasks", "t2", poster());
  const baseline = editorSnapshot(await read("t2")); const form = { ...baseline, title: "easter poster v2" };
  const moved = await advance(as("owner"), "owner", "t2", { fromStatus: "In Progress", toStatus: "In Review", kind: "qa_sent" });
  assert.equal(moved.ok, true);
  await assertSucceeds(editorSave(as("admin"), "t2", baseline, form));
  const t = await read("t2");
  assert.equal(t.status, "In Review");
  assert.equal(t.title, "easter poster v2");
  assert.equal(t.activity.length, 3);
  assert.equal(t.activity[2].type, "qa_sent");
});

test("1.1 the same field changed by someone else is a conflict: nothing is written", async () => {
  await seed("tasks", "t3", poster());
  const baseline = editorSnapshot(await read("t3")); const form = { ...baseline, brief: "mine" };
  await seed("tasks", "t3", poster({ brief: "theirs" }));       // another admin saved first
  const plan = await editorSave(as("admin"), "t3", baseline, form);
  assert.equal(plan.reason, "conflict");
  assert.equal((await read("t3")).brief, "theirs");
});

test("1.1 trashed while editing: the save writes nothing; a raw stale write stays denied", async () => {
  await seed("tasks", "t4", poster());
  const opened = await read("t4");
  const baseline = editorSnapshot(opened); const form = { ...baseline, brief: "late" };
  await seed("tasks", "t4", poster({ deletedAt: 1, deletedBy: "admin", deletedByName: "Ada Admin" }));
  assert.equal((await editorSave(as("admin"), "t4", baseline, form)).reason, "trashed");
  await assertFails(updateDoc(doc(as("admin"), "tasks", "t4"), { brief: "late", updatedAt: serverTimestamp() }));
});

test("1.1 a legacy task (no assigneeUids) keeps its owner-name authority after an unrelated edit", async () => {
  const legacy = poster({ status: "Planned" }); delete legacy.assigneeUids; delete legacy.ownerUid; legacy.support = [];
  await seed("tasks", "t5", legacy);
  const baseline = editorSnapshot(await read("t5"));
  await assertSucceeds(editorSave(as("admin"), "t5", baseline, { ...baseline, brief: "new" }));
  const t = await read("t5");
  assert.equal("assigneeUids" in t, false);
  assert.equal(isTaskAssignee(t, { id: "owner", name: "Otis Owner" }), true);
  const started = await advance(as("owner"), "owner", "t5", { fromStatus: "Planned", toStatus: "In Progress", kind: "started" });
  assert.equal(started.ok, true, "the rules' owner-name fallback still lets the owner start work");
});

test("1.1 a member can't use the editor path to change assignment", async () => {
  await seed("tasks", "t6", poster());
  const baseline = editorSnapshot(await read("t6"));
  await assertFails(editorSave(as("member"), "t6", baseline, { ...baseline, owner: "Mel Member", ownerUid: "member" }));
});

/* ---- 1.2: per-key link writes and transitions carrying link edits ---- */

test("1.2 per-key link writes by two assignees both persist; outsiders and QA-only users are denied", async () => {
  await seed("tasks", "l1", poster());
  await assertSucceeds(setLinkField(as("owner"), "l1", "ig", "https://x.com/ig-OWNER"));
  await assertSucceeds(setLinkField(as("member"), "l1", "landscape", "https://x.com/land-MEMBER"));
  const t = await read("l1");
  assert.deepEqual(t.links, { ig: "https://x.com/ig-OWNER", landscape: "https://x.com/land-MEMBER" });
  await assertFails(setLinkField(as("outsider"), "l1", "ig", "https://x.com/x"));
  await seed("tasks", "l1", poster({ assigneeUids: ["owner", "member", "qa"] }));
  await assertFails(setLinkField(as("qa"), "l1", "ig", "https://x.com/x"));
});

test("1.2 a per-key link write on a legacy task without links creates the map; on a trashed task it is denied", async () => {
  const legacy = poster(); delete legacy.links;
  await seed("tasks", "l2", legacy);
  await assertSucceeds(setLinkField(as("owner"), "l2", "ig", "https://x.com/ig"));
  assert.deepEqual((await read("l2")).links, { ig: "https://x.com/ig" });
  await seed("tasks", "l2", poster({ deletedAt: 1, deletedBy: "admin", deletedByName: "Ada Admin" }));
  await assertFails(setLinkField(as("owner"), "l2", "ig", "https://x.com/ig2"));
  await assertFails(setLinkField(as("admin"), "l2", "ig", "https://x.com/ig2"));
});

test("1.2 submit with a link edit while a co-assignee changed another link: both kept, one qa_sent entry", async () => {
  await seed("tasks", "l3", poster());
  await assertSucceeds(setLinkField(as("member"), "l3", "landscape", "https://x.com/land-B"));   // B, after A opened the drawer
  const plan = await advance(as("owner"), "owner", "l3", { fromStatus: "In Progress", toStatus: "In Review", kind: "qa_sent", linkEdits: { ig: "https://x.com/ig-A" } });
  assert.equal(plan.ok, true);
  const t = await read("l3");
  assert.deepEqual(t.links, { ig: "https://x.com/ig-A", landscape: "https://x.com/land-B" });
  assert.equal(t.activity.filter((e) => e.type === "qa_sent").length, 1);
  assert.equal(t.activity.length, 3);
});

test("1.2 a required link cleared by someone else blocks the submit; an invalid edit writes nothing", async () => {
  await seed("tasks", "l4", poster());
  await assertSucceeds(setLinkField(as("member"), "l4", "landscape", ""));
  const p1 = await advance(as("owner"), "owner", "l4", { fromStatus: "In Progress", toStatus: "In Review", kind: "qa_sent", linkEdits: { ig: "https://x.com/ig-A" } });
  assert.equal(p1.reason, "links");
  const p2 = await advance(as("owner"), "owner", "l4", { fromStatus: "In Progress", toStatus: "In Review", kind: "qa_sent", linkEdits: { landscape: "not a url" } });
  assert.equal(p2.reason, "invalid-link");
  const t = await read("l4");
  assert.equal(t.status, "In Progress");
  assert.equal(t.links.ig, "https://x.com/ig");
});

test("1.2 two racing submits with link edits: one applies, the loser hears 'already moved' (not a failure), one qa_sent entry", async () => {
  for (let i = 0; i < 4; i++) {
    await seed("tasks", "l5", poster());
    const go = (uid) => advance(as(uid), uid, "l5", { fromStatus: "In Progress", toStatus: "In Review", kind: "qa_sent", linkEdits: { ig: `https://x.com/ig-${uid}` } });
    const [a, b] = await Promise.all([go("owner"), go("member")]);
    assert.equal([a, b].filter((r) => r.ok && !r.idempotent).length, 1);
    assert.equal([a, b].filter((r) => r.ok && r.idempotent).length, 1, "the loser is an idempotent no-op, not an error");
    const t = await read("l5");
    assert.equal(t.activity.filter((e) => e.type === "qa_sent").length, 1);
  }
});

test("retryTransitionOnce: a genuine permission problem still fails; other errors aren't retried", async () => {
  await seed("tasks", "l6", poster());
  await assertFails(advance(as("outsider"), "outsider", "l6", { fromStatus: "In Progress", toStatus: "In Review", kind: "qa_sent" }));
  let calls = 0;
  await assert.rejects(retryTransitionOnce(async () => { calls += 1; throw Object.assign(new Error("x"), { code: "unavailable" }); }));
  assert.equal(calls, 1);
});
