/* Retention cleanup under concurrent updates (emulator, synthetic data).
   A document that changes between the cleanup's query and its delete must be
   kept: a push token refreshed, a notification marked unread again, an email
   delivery retried, a reminder processed. The legacy failed-reminder rule
   (by fireAt) applies only to reminders WITHOUT processedAt, and docs the
   cleanup skips never stall the run (cursor paging).

     npm run test:emulator                     (throwaway emulator) */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.GCLOUD_PROJECT = "demo-retention-concurrency";
process.env.FIRESTORE_EMULATOR_HOST ||= "127.0.0.1:8080";
process.env.FUNCTIONS_EMULATOR = "true";

const { db, Timestamp } = await import("../functions/lib.js");
const { runCleanup } = await import("../functions/cleanupRetention.js");

const DAY = 86400000;
const ago = (days, extraMs = 0) => Timestamp.fromMillis(Date.now() - days * DAY - extraMs);
async function wipe(coll) {
  for (;;) {
    const s = await db.collection(coll).limit(400).get();
    if (s.empty) return;
    const b = db.batch(); s.docs.forEach((d) => b.delete(d.ref)); await b.commit();
  }
}
async function wipeTokens() {
  for (;;) {
    const s = await db.collectionGroup("fcmTokens").limit(400).get();
    if (s.empty) return;
    const b = db.batch(); s.docs.forEach((d) => b.delete(d.ref)); await b.commit();
  }
}
beforeEach(async () => {
  await Promise.all(["notifications", "emailDeliveries", "reminderInstances", "systemUsage"].map(wipe));
  await wipeTokens();
});
const exists = async (path) => (await db.doc(path).get()).exists;
// Runs `change` once, for the named section, after the query and before the deletes.
const between = (sectionName, change) => {
  let done = false;
  return { beforeDelete: async (name, docs) => { if (name === sectionName && !done && docs.length) { done = true; await change(docs); } } };
};

test("a push token refreshed after the query is kept; stale ones are removed", async () => {
  await db.doc("users/a/fcmTokens/t").set({ token: "synthetic-a", lastSeen: ago(200) });
  await db.doc("users/b/fcmTokens/t").set({ token: "synthetic-b", lastSeen: ago(200) });
  const out = await runCleanup({ hooks: between("fcmTokens", () => db.doc("users/a/fcmTokens/t").update({ lastSeen: Timestamp.now() })) });
  assert.equal(out.fcmTokens, 1);
  assert.equal(await exists("users/a/fcmTokens/t"), true, "refreshed between read and delete");
  assert.equal(await exists("users/b/fcmTokens/t"), false);
});

test("a notification marked unread after the query is kept", async () => {
  await db.doc("notifications/n1").set({ uid: "u", read: true, createdAt: ago(200) });
  await db.doc("notifications/n2").set({ uid: "u", read: true, createdAt: ago(200) });
  const out = await runCleanup({ hooks: between("notifications", () => db.doc("notifications/n1").update({ read: false })) });
  assert.equal(out.notifications, 1);
  assert.equal(await exists("notifications/n1"), true);
  assert.equal(await exists("notifications/n2"), false);
});

test("an email delivery updated after the query is kept", async () => {
  await db.doc("emailDeliveries/d1").set({ status: "sent", createdAt: ago(95) });
  await db.doc("emailDeliveries/d2").set({ status: "sent", createdAt: ago(95) });
  const out = await runCleanup({ hooks: between("emailDeliveries", () => db.doc("emailDeliveries/d1").update({ status: "pending", attemptCount: 2 })) });
  assert.equal(out.emailDeliveries, 1);
  assert.equal(await exists("emailDeliveries/d1"), true);
  assert.equal(await exists("emailDeliveries/d2"), false);
});

test("a legacy failed reminder that is processed after the query is kept", async () => {
  const col = db.collection("reminderInstances");
  await col.doc("legacy-a").set({ status: "failed", fireAt: ago(120), processedAt: null });
  await col.doc("legacy-b").set({ status: "failed", fireAt: ago(120) });
  const out = await runCleanup({ hooks: between("reminderInstances", () => col.doc("legacy-a").update({ status: "processed", processedAt: Timestamp.now() })) });
  assert.equal(out.reminderInstances, 1);
  assert.equal(await exists("reminderInstances/legacy-a"), true);
  assert.equal(await exists("reminderInstances/legacy-b"), false);
});

test("a failed reminder with an old fireAt but a recent processedAt is kept until ITS window ends", async () => {
  const col = db.collection("reminderInstances");
  await col.doc("recently-failed").set({ status: "failed", fireAt: ago(120), processedAt: ago(10) });
  await col.doc("legacy-null").set({ status: "failed", fireAt: ago(120), processedAt: null });
  await col.doc("legacy-missing").set({ status: "failed", fireAt: ago(120) });
  await col.doc("old-failed").set({ status: "failed", fireAt: ago(200), processedAt: ago(100) });
  const out = await runCleanup();
  assert.equal(out.reminderInstances, 3);
  assert.deepEqual((await col.get()).docs.map((d) => d.id), ["recently-failed"]);
  // 81 days later its processedAt is past 90 days: now it goes.
  const later = await runCleanup({ now: Date.now() + 81 * DAY });
  assert.equal(later.reminderInstances, 1);
});

test("more than a page of kept reminders never stalls the legacy ones behind them", async () => {
  const col = db.collection("reminderInstances");
  for (let i = 0; i < 25; i++) await col.doc(`kept${String(i).padStart(2, "0")}`).set({ status: "failed", fireAt: ago(150, i), processedAt: ago(5) });
  for (let i = 0; i < 3; i++) await col.doc(`legacy${i}`).set({ status: "failed", fireAt: ago(100, i) });
  const out = await runCleanup({ pageSize: 10, maxPages: 5 });
  assert.equal(out.reminderInstances, 3);
  assert.equal((await col.get()).size, 25);
});

test("docs changed after the query don't stall the page: the rest are removed now, the changed ones on a later run", async () => {
  for (let i = 0; i < 8; i++) await db.doc(`notifications/n${i}`).set({ uid: "u", read: true, createdAt: ago(200, i) });
  // Touch the whole first page (still read and old, but changed since the read).
  const hooks = between("notifications", (docs) => Promise.all(docs.map((d) => d.ref.update({ touchedAt: Timestamp.now() }))));
  const first = await runCleanup({ pageSize: 5, maxPages: 3, hooks });
  assert.equal(first.notifications, 3, "the 3 behind the changed page are removed in the same run");
  assert.equal((await db.collection("notifications").get()).size, 5);
  const second = await runCleanup({ pageSize: 5, maxPages: 3 });
  assert.equal(second.notifications, 5, "unchanged since this read, so removed now");
});
