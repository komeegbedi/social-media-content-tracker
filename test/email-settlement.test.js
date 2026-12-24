/* Email reservation settlement across UTC period boundaries, and terminal
   delivery records (emulator; findings 2.3 and 2.7). No email is sent: the
   quota functions and the transient-outcome writer are called directly.

     npm run test:emulator                     (throwaway emulator) */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.GCLOUD_PROJECT = "demo-email-settlement";
process.env.FIRESTORE_EMULATOR_HOST ||= "127.0.0.1:8080";
process.env.FUNCTIONS_EMULATOR = "true";

const { db } = await import("../functions/lib.js");
const quota = await import("../functions/emailQuota.js");
const { retryOrGiveUp } = await import("../functions/emailService.js");

const OLD = { month: "2026-11", day: "2026-11-30" };      // reserved just before a UTC day + month boundary
const NOW = quota.periods();                              // settled "now" (a later period)
const del = (id) => db.collection("emailDeliveries").doc(id);
const usage = async (p) => ({
  m: (await db.doc(`systemUsage/email-${p.month}`).get()).data() || {},
  d: (await db.doc(`systemUsage/emailDaily-${p.day}`).get()).data() || {},
});
const seed = (id, over = {}) => del(id).set({ status: "processing", attemptCount: 1, reserved: false, settled: false, ...over });

beforeEach(async () => {
  for (const c of ["emailDeliveries", "systemUsage", "adminDiagnostics"]) {
    const snap = await db.collection(c).get();
    await Promise.all(snap.docs.map((x) => x.ref.delete()));
  }
});

test("2.3: a reservation made before midnight UTC is settled against ITS day and month, not the current ones", async () => {
  await seed("x1");
  assert.equal((await quota.reserve({ type: "reminder", period: OLD, deliveryRef: del("x1") })).allowed, true);
  const r = await quota.settleReservation(del("x1"), "sent", NOW, { status: "sent" });   // caller passes the CURRENT period
  assert.equal(r.settled, true);
  const old = await usage(OLD);
  assert.equal(old.m.reservedCount, 0, "the old month's reservation is released");
  assert.equal(old.m.sentCount, 1, "…and counted as sent there");
  assert.equal(old.d.reservedCount, 0);
  assert.equal(old.d.sentCount, 1);
  const now = await usage(NOW);
  assert.equal(now.m.sentCount || 0, 0, "the current month is not charged for it");
  assert.equal(now.d.sentCount || 0, 0, "the current day is not charged for it");
  assert.equal((await db.doc("adminDiagnostics/emailUsageV1").get()).exists, false,
    "an earlier period's counts are never published as this month's / today's telemetry");
});

test("2.3: release and failure settle against the stored period too (no leaked reservation in the old day)", async () => {
  for (const [id, kind] of [["x2", "release"], ["x3", "failed"]]) {
    await seed(id);
    await quota.reserve({ type: "reminder", period: OLD, deliveryRef: del(id) });
    await quota.settleReservation(del(id), kind, NOW, { status: "failed" });
  }
  const old = await usage(OLD);
  assert.equal(old.m.reservedCount, 0);
  assert.equal(old.d.reservedCount, 0);
  assert.equal(old.m.failedCount, 1);
  const now = await usage(NOW);
  assert.equal(now.m.reservedCount || 0, 0);
});

test("2.3: a same-period settlement still publishes the app's telemetry", async () => {
  await seed("x4");
  await quota.reserve({ type: "reminder", period: NOW, deliveryRef: del("x4") });
  await quota.settleReservation(del("x4"), "sent", NOW, { status: "sent" });
  const pub = (await db.doc("adminDiagnostics/emailUsageV1").get()).data();
  assert.equal(pub.internalTelemetry.appDailyThisDay, 1);
});

test("2.7: a late failure/release for a delivery already SENT changes nothing", async () => {
  await seed("y1");
  await quota.reserve({ type: "reminder", period: NOW, deliveryRef: del("y1") });
  await quota.settleReservation(del("y1"), "sent", NOW, { status: "sent", providerMessageId: "m1" });
  const before = await usage(NOW);
  const r = await quota.settleReservation(del("y1"), "failed", NOW, { status: "failed", errorCode: "500" });
  assert.equal(r.settled, false);
  assert.equal(r.terminal, true);
  const d = (await del("y1").get()).data();
  assert.equal(d.status, "sent");
  assert.equal(d.providerMessageId, "m1");
  assert.equal(d.errorCode, undefined);
  assert.deepEqual(await usage(NOW), before, "no counter moves");
});

test("2.7: a late outcome never rewrites a reconciled (given-up) or quota-suppressed record", async () => {
  await seed("y2");
  await quota.reserve({ type: "reminder", period: NOW, deliveryRef: del("y2") });
  await quota.settleReservation(del("y2"), "release", NOW, { status: "failed", errorCode: "reconciled" });
  await quota.settleReservation(del("y2"), "release", NOW, { status: "suppressed_quota_limit" });
  assert.equal((await del("y2").get()).data().status, "failed");
  assert.equal((await del("y2").get()).data().errorCode, "reconciled");
  await seed("y3", { status: "suppressed_quota_limit", settled: true, reserved: false });
  await quota.settleReservation(del("y3"), "sent", NOW, { status: "sent" });
  assert.equal((await del("y3").get()).data().status, "suppressed_quota_limit");
});

test("2.7: a transient outcome from an overlapping attempt never overwrites a settled delivery", async () => {
  await seed("z1");
  await quota.reserve({ type: "reminder", period: NOW, deliveryRef: del("z1") });
  await quota.settleReservation(del("z1"), "sent", NOW, { status: "sent" });     // attempt B finished
  const r = await retryOrGiveUp(del("z1"), quota, NOW, 2, "unknown", "network", "timeout", "z1");   // attempt A times out late
  assert.deepEqual(r, { status: "already-sent" });
  assert.equal((await del("z1").get()).data().status, "sent", "status stays sent");
  // the same at the attempt cap (the give-up path)
  const r2 = await retryOrGiveUp(del("z1"), quota, NOW, 5, "pending", "503", "unavailable", "z1");
  assert.deepEqual(r2, { status: "already-sent" });
  assert.equal((await del("z1").get()).data().status, "sent");
});

test("2.7: an unsettled delivery still takes the transient status (control)", async () => {
  await seed("z2");
  await quota.reserve({ type: "reminder", period: NOW, deliveryRef: del("z2") });
  const r = await retryOrGiveUp(del("z2"), quota, NOW, 1, "unknown", "network", "timeout", "z2");
  assert.deepEqual(r, { status: "unknown" });
  const d = (await del("z2").get()).data();
  assert.equal(d.status, "unknown");
  assert.equal(d.reserved, true, "the one reservation is kept for the retry");
});
