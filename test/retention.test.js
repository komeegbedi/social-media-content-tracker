/* Retention cleanup (findings 2.5, 2.6; emulator, synthetic data).
   2.5: every retention query selects only deletable docs, so docs that must be
   KEPT (unread notifications, failed deliveries under 180 days, fresh push
   tokens) can never fill the page and block deletable ones behind them.
   2.6: a reminder that fails for good gets processedAt, and failed instances
   written before that (no processedAt) are still removed after 90 days.

     npm run test:emulator                     (throwaway emulator) */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.GCLOUD_PROJECT = "demo-retention";
process.env.FIRESTORE_EMULATOR_HOST ||= "127.0.0.1:8080";
process.env.FUNCTIONS_EMULATOR = "true";

const { db, Timestamp } = await import("../functions/lib.js");
const { runCleanup } = await import("../functions/cleanupRetention.js");
const { runDispatch } = await import("../functions/dispatchReminders.js");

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
async function bulk(n, make) {
  for (let i = 0; i < n; i += 400) {
    const b = db.batch();
    for (let j = i; j < Math.min(n, i + 400); j++) { const [ref, data] = make(j); b.set(ref, data); }
    await b.commit();
  }
}
beforeEach(async () => {
  await Promise.all(["notifications", "emailDeliveries", "reminderInstances", "systemUsage", "tasks", "users", "settings", "reminderDigests"].map(wipe));
  await wipeTokens();
});

test("2.5: read notifications are removed even behind more than a page of older UNREAD ones", async () => {
  await bulk(520, (i) => [db.collection("notifications").doc(`unread${String(i).padStart(4, "0")}`), { uid: "u", read: false, createdAt: ago(300, i) }]);
  await bulk(3, (i) => [db.collection("notifications").doc(`read${i}`), { uid: "u", read: true, createdAt: ago(200, i) }]);
  await db.collection("notifications").doc("recent-read").set({ uid: "u", read: true, createdAt: ago(10) });
  const out = await runCleanup();
  assert.equal(out.notifications, 3);
  assert.equal((await db.collection("notifications").where("read", "==", true).get()).size, 1, "only the recent read one is left");
  assert.equal((await db.collection("notifications").where("read", "==", false).get()).size, 520, "unread are kept regardless of age");
});

test("2.5: sent deliveries past 90 days are removed even behind more than a page of FAILED ones under 180 days", async () => {
  await bulk(520, (i) => [db.collection("emailDeliveries").doc(`f${String(i).padStart(4, "0")}`), { status: "failed", createdAt: ago(150, i) }]);
  await bulk(3, (i) => [db.collection("emailDeliveries").doc(`s${i}`), { status: "sent", createdAt: ago(95, i) }]);
  await db.collection("emailDeliveries").doc("old-failed").set({ status: "failed", createdAt: ago(200) });
  await db.collection("emailDeliveries").doc("recent-sent").set({ status: "sent", createdAt: ago(10) });
  const out = await runCleanup();
  assert.equal(out.emailDeliveries, 4, "3 sent > 90 days + 1 of anything > 180 days");
  assert.equal((await db.collection("emailDeliveries").where("status", "==", "sent").get()).size, 1);
  assert.equal((await db.collection("emailDeliveries").where("status", "==", "failed").get()).size, 520);
});

test("2.5: stale push tokens are removed even when more than 1,000 fresh tokens come first", async () => {
  await bulk(1010, (i) => [db.doc(`users/a${String(i).padStart(4, "0")}/fcmTokens/t`), { token: "synthetic", lastSeen: ago(1) }]);
  await db.doc("users/zz-stale/fcmTokens/t").set({ token: "synthetic", lastSeen: ago(200) });
  await db.doc("users/zz-nolastseen/fcmTokens/t").set({ token: "synthetic" });
  const out = await runCleanup();
  assert.equal(out.fcmTokens, 1);
  assert.equal((await db.doc("users/zz-stale/fcmTokens/t").get()).exists, false);
  assert.equal((await db.doc("users/zz-nolastseen/fcmTokens/t").get()).exists, true, "a token without lastSeen is kept (as before)");
});

test("2.5: work per run is bounded; a backlog is finished by later runs", async () => {
  await bulk(30, (i) => [db.collection("notifications").doc(`r${i}`), { uid: "u", read: true, createdAt: ago(200, i) }]);
  const first = await runCleanup({ pageSize: 10, maxPages: 2 });
  assert.equal(first.notifications, 20);
  const second = await runCleanup({ pageSize: 10, maxPages: 2 });
  assert.equal(second.notifications, 10);
});

test("2.5: old daily usage docs go; recent daily and every monthly usage doc stay", async () => {
  const day = (ms) => new Date(Date.now() - ms).toISOString().slice(0, 10);
  await db.doc(`systemUsage/emailDaily-${day(100 * DAY)}`).set({ sentCount: 1 });
  await db.doc(`systemUsage/emailDaily-${day(5 * DAY)}`).set({ sentCount: 1 });
  await db.doc("systemUsage/email-2020-01").set({ sentCount: 1 });
  await db.doc("systemUsage/resendQuota").set({ x: 1 });
  const out = await runCleanup();
  assert.equal(out.dailyUsage, 1);
  const ids = (await db.collection("systemUsage").get()).docs.map((d) => d.id).sort();
  assert.deepEqual(ids, ["email-2020-01", `emailDaily-${day(5 * DAY)}`, "resendQuota"].sort());
});

test("2.6: a reminder that fails for the last time is stamped processedAt", async () => {
  await db.collection("users").doc("u-own").set({ uid: "u-own", name: "Ada Owner", status: "approved", role: "member" });
  await db.collection("settings").doc("notifications").set({ reminderHourLocal: 25, leadershipAlertRoles: ["admin"] });
  await db.collection("tasks").doc("t1").set({ title: "Reel", status: "In Progress", owner: "Ada Owner", postDate: "2027-01-15" });
  await db.collection("reminderInstances").doc("t1_r1").set({
    taskId: "t1", reminderId: "r1", scheduleRev: "rev1", fireAt: ago(0, 3600_000), recipients: ["owner"],
    channels: "malformed",                       // synthetic: makes processing throw
    status: "pending", attempts: 2, leaseUntil: null, claimedBy: null, lastError: "",
  });
  await runDispatch();
  const inst = (await db.collection("reminderInstances").doc("t1_r1").get()).data();
  assert.equal(inst.status, "failed");
  assert.ok(inst.processedAt && inst.processedAt.toMillis, "processedAt is set on terminal failure");
});

test("2.6: failed reminders are removed after 90 days — including ones written without processedAt", async () => {
  const col = db.collection("reminderInstances");
  await col.doc("legacy-failed").set({ status: "failed", fireAt: ago(120) });                      // no processedAt
  await col.doc("failed").set({ status: "failed", fireAt: ago(120), processedAt: ago(100) });
  await col.doc("processed").set({ status: "processed", fireAt: ago(120), processedAt: ago(100) });
  await col.doc("recent-failed").set({ status: "failed", fireAt: ago(10), processedAt: ago(10) });
  await col.doc("old-pending").set({ status: "pending", fireAt: ago(120) });
  const out = await runCleanup();
  assert.equal(out.reminderInstances, 3);
  const left = (await col.get()).docs.map((d) => d.id).sort();
  assert.deepEqual(left, ["old-pending", "recent-failed"]);
});
