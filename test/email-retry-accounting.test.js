/* Email retries across UTC accounting periods, and reconcile racing live attempts
   (emulator). No email is sent: the quota functions are called directly, and the
   end-to-end cases use a stubbed global fetch (as test/email-usage-e2e.test.js does).

     npm run test:emulator                     (throwaway emulator) */
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

process.env.GCLOUD_PROJECT = "demo-email-retry";
process.env.FIRESTORE_EMULATOR_HOST ||= "127.0.0.1:8080";
process.env.FUNCTIONS_EMULATOR = "true";

const { db, Timestamp } = await import("../functions/lib.js");
const quota = await import("../functions/emailQuota.js");
const { retryOrGiveUp, claimDelivery, sendNotificationEmail } = await import("../functions/emailService.js");

const D1 = { month: "2031-03", day: "2031-03-14" }, D2 = { month: "2031-03", day: "2031-03-15" };
const M1 = { month: "2031-03", day: "2031-03-31" }, M2 = { month: "2031-04", day: "2031-04-01" };
const Y1 = { month: "2031-12", day: "2031-12-31" }, Y2 = { month: "2032-01", day: "2032-01-01" };
const del = (id) => db.collection("emailDeliveries").doc(id);
const mDoc = async (month) => (await db.doc(`systemUsage/email-${month}`).get()).data() || {};
const dDoc = async (day) => (await db.doc(`systemUsage/emailDaily-${day}`).get()).data() || {};
const n = (v) => v || 0;
const get = async (id) => (await del(id).get()).data();
const META = { notificationType: "reminder", provider: "resend" };

/* A delivery whose first attempt reserved in `p` and ended `status` ("pending" = provider
   error, "unknown" = network/uncertain); then a retry worker claims it (real claimDelivery). */
async function reservedThenClaimed(id, p, status = "pending") {
  await claimDelivery(del(id), { ...META, notificationId: id });
  assert.equal((await quota.reserve({ type: "reminder", period: p, deliveryRef: del(id) })).allowed, true);
  await del(id).update({ status, leaseUntil: 0 });
  const c = await claimDelivery(del(id), META);
  assert.equal(c.status, "claimed");
  return c;
}

beforeEach(async () => {
  for (const c of ["emailDeliveries", "systemUsage", "adminDiagnostics", "users"]) {
    const s = await db.collection(c).get();
    await Promise.all(s.docs.map((x) => x.ref.delete()));
  }
});

/* ---------------------------------------------------------------- retries */
test("same-day retry reuses the one reservation", async () => {
  await reservedThenClaimed("a1", D1);
  const r = await quota.reserve({ type: "reminder", period: D1, deliveryRef: del("a1") });
  assert.equal(r.allowed, true); assert.equal(r.already, true); assert.deepEqual(r.period, D1);
  assert.equal((await dDoc(D1.day)).reservedCount, 1);
  assert.equal((await mDoc(D1.month)).reservedCount, 1);
});

test("retry after midnight: the unit moves to the new day; the month keeps its one unit", async () => {
  await reservedThenClaimed("a2", D1);
  const r = await quota.reserve({ type: "reminder", period: D2, deliveryRef: del("a2") });
  assert.equal(r.allowed, true); assert.equal(r.carried, true); assert.deepEqual(r.period, D2);
  assert.equal(n((await dDoc(D1.day)).reservedCount), 0, "the old day no longer holds it");
  assert.equal((await dDoc(D2.day)).reservedCount, 1, "the current day's cap now counts it");
  assert.equal((await mDoc(D1.month)).reservedCount, 1, "same month: still exactly one unit");
  const d = await get("a2");
  assert.equal(d.usageDay, D2.day); assert.deepEqual(d.carriedFrom, { ...D1, uncertain: false }); assert.equal(d.periodMoves, 1);
  await quota.settleReservation(del("a2"), "sent", D2, { status: "sent" }, { heldPeriod: r.period });
  assert.equal((await dDoc(D2.day)).sentCount, 1);
  assert.equal(n((await dDoc(D1.day)).sentCount), 0);
  const m = await mDoc(D1.month);
  assert.equal(m.sentCount, 1); assert.equal(m.reservedCount, 0);
});

for (const [label, A, B] of [["month rollover", M1, M2], ["year rollover", Y1, Y2]]) {
  test(`retry after ${label}: the unit moves to the new day AND month`, async () => {
    await reservedThenClaimed("a3", A);
    const r = await quota.reserve({ type: "reminder", period: B, deliveryRef: del("a3") });
    assert.equal(r.carried, true);
    assert.equal(n((await mDoc(A.month)).reservedCount), 0); assert.equal(n((await dDoc(A.day)).reservedCount), 0);
    assert.equal((await mDoc(B.month)).reservedCount, 1); assert.equal((await dDoc(B.day)).reservedCount, 1);
    await quota.settleReservation(del("a3"), "sent", B, { status: "sent" }, { heldPeriod: r.period });
    assert.equal((await mDoc(B.month)).sentCount, 1); assert.equal(n((await mDoc(A.month)).sentCount), 0);
  });
}

test("current daily cap exhausted: the retry is suppressed and the old unit released (no leak)", async () => {
  await reservedThenClaimed("a4", D1);
  await db.doc(`systemUsage/emailDaily-${D2.day}`).set({ sentCount: quota.DAILY_LIMIT, reservedCount: 0 });
  const r = await quota.reserve({ type: "reminder", period: D2, deliveryRef: del("a4") });
  assert.equal(r.allowed, false); assert.equal(r.reason, "daily_limit");
  assert.equal(n((await dDoc(D1.day)).reservedCount), 0);
  assert.equal(n((await dDoc(D2.day)).reservedCount), 0);
  assert.equal((await dDoc(D2.day)).suppressedCount, 1);
  assert.equal(n((await mDoc(D1.month)).reservedCount), 0, "the month's unit is given back");
  const d = await get("a4");
  assert.equal(d.status, "suppressed_quota_limit"); assert.equal(d.settled, true); assert.equal(d.reserved, false);
  // settling it again later releases nothing more
  await quota.settleReservation(del("a4"), "release", D2, { status: "failed" });
  assert.equal(n((await mDoc(D1.month)).reservedCount), 0);
});

test("current monthly cap exhausted after a month rollover: suppressed, old month and day released", async () => {
  await reservedThenClaimed("a5", M1);
  await db.doc(`systemUsage/email-${M2.month}`).set({ sentCount: quota.MONTHLY_LIMIT, reservedCount: 0 });
  const r = await quota.reserve({ type: "reminder", period: M2, deliveryRef: del("a5") });
  assert.equal(r.allowed, false); assert.equal(r.reason, "monthly_limit");
  assert.equal(n((await mDoc(M1.month)).reservedCount), 0); assert.equal(n((await dDoc(M1.day)).reservedCount), 0);
  assert.equal(n((await mDoc(M2.month)).reservedCount), 0);
});

test("a same-month retry isn't refused by the monthly cap: its unit is already counted in this month", async () => {
  await reservedThenClaimed("a6", D1);
  await db.doc(`systemUsage/email-${D1.month}`).set({ sentCount: quota.MONTHLY_LIMIT - 1 }, { merge: true });   // 2,799 sent + this 1 reserved = at the cap
  const r = await quota.reserve({ type: "reminder", period: D2, deliveryRef: del("a6") });
  assert.equal(r.allowed, true); assert.equal(r.carried, true);
  assert.equal((await mDoc(D1.month)).reservedCount, 1);
});

test("priority shedding still applies to a unit taken in a new month", async () => {
  for (const [id, type] of [["p1", "mention"], ["p2", "assigned"]]) await reservedThenClaimed(id, M1);
  await db.doc(`systemUsage/email-${M2.month}`).set({ sentCount: Math.ceil(quota.MONTHLY_LIMIT * 0.96) });
  assert.equal((await quota.reserve({ type: "mention", period: M2, deliveryRef: del("p1") })).reason, "quota_95_noncritical");
  assert.equal((await quota.reserve({ type: "assigned", period: M2, deliveryRef: del("p2") })).allowed, true, "critical still goes");
});

test("an UNCERTAIN previous attempt stays counted (as uncertain) in its period when the retry moves", async () => {
  await reservedThenClaimed("u1", M1, "unknown");
  assert.equal((await get("u1")).priorUncertain, true);
  const r = await quota.reserve({ type: "reminder", period: M2, deliveryRef: del("u1") });
  assert.equal(r.carried, true);
  const oldD = await dDoc(M1.day), oldM = await mDoc(M1.month);
  assert.equal(n(oldD.reservedCount), 0); assert.equal(oldD.uncertainCount, 1);
  assert.equal(n(oldM.reservedCount), 0); assert.equal(oldM.uncertainCount, 1);
  assert.equal(n(oldM.sentCount), 0, "never counted as sent without a confirmation");
  assert.equal((await dDoc(M2.day)).reservedCount, 1, "the retry is checked against the current caps");
  assert.deepEqual((await get("u1")).carriedFrom, { ...M1, uncertain: true });
  // an uncertain unit counts toward that period's usage
  await db.doc(`systemUsage/emailDaily-${M1.day}`).set({ dailyLimit: 1 }, { merge: true });
  const other = await quota.reserve({ type: "reminder", period: M1, deliveryRef: null });
  assert.equal(other.reason, "daily_limit");
});

test("duplicate retry workers move the unit exactly once", async () => {
  await reservedThenClaimed("w1", D1);
  const rs = await Promise.all([1, 2, 3].map(() => quota.reserve({ type: "reminder", period: D2, deliveryRef: del("w1") })));
  assert.ok(rs.every((r) => r.allowed));
  assert.equal(rs.filter((r) => r.carried).length, 1);
  assert.equal(rs.filter((r) => r.already).length, 2);
  assert.equal((await dDoc(D2.day)).reservedCount, 1);
  assert.equal(n((await dDoc(D1.day)).reservedCount), 0);
  assert.equal((await mDoc(D1.month)).reservedCount, 1);
  assert.equal((await get("w1")).periodMoves, 1);
});

test("a stale worker reserving for an already-settled delivery gets a terminal answer", async () => {
  await reservedThenClaimed("t1", D1);
  await quota.settleReservation(del("t1"), "sent", D1, { status: "sent" });
  const r = await quota.reserve({ type: "reminder", period: D2, deliveryRef: del("t1") });
  assert.deepEqual(r, { allowed: false, terminal: true, status: "sent" });
  assert.equal(n((await dDoc(D2.day)).reservedCount), 0);
});

test("a legacy reservation without a stored period is reused, never moved or double-charged", async () => {
  await del("l1").set({ status: "pending", attemptCount: 1, reserved: true, settled: false });
  await db.doc(`systemUsage/email-${D1.month}`).set({ reservedCount: 1 });
  await db.doc(`systemUsage/emailDaily-${D1.day}`).set({ reservedCount: 1 });
  const r = await quota.reserve({ type: "reminder", period: D2, deliveryRef: del("l1") });
  assert.equal(r.allowed, true); assert.equal(r.already, true); assert.equal(r.legacy, true);
  assert.equal(n((await dDoc(D2.day)).reservedCount), 0);
  await quota.settleReservation(del("l1"), "sent", D1, { status: "sent" });   // falls back to the caller's period
  assert.equal((await mDoc(D1.month)).sentCount, 1); assert.equal((await mDoc(D1.month)).reservedCount, 0);
});

test("a delayed settlement of a send made before midnight is counted there, with no new reservation", async () => {
  await claimDelivery(del("s1"), META);
  const r = await quota.reserve({ type: "reminder", period: D1, deliveryRef: del("s1") });
  // the send happened on D1; its settlement only runs after midnight (no other attempt)
  await quota.settleReservation(del("s1"), "sent", D2, { status: "sent" }, { heldPeriod: r.period });
  assert.equal((await dDoc(D1.day)).sentCount, 1); assert.equal((await dDoc(D1.day)).reservedCount, 0);
  assert.equal(n((await dDoc(D2.day)).reservedCount), 0); assert.equal(n((await dDoc(D2.day)).sentCount), 0);
});

test("a send whose settlement lands after another worker moved its unit is counted where it was sent, once", async () => {
  await claimDelivery(del("s2"), META);
  const a = await quota.reserve({ type: "reminder", period: M1, deliveryRef: del("s2") });     // attempt A, sends on M1
  await del("s2").update({ leaseUntil: 0 });                                                  // A stalls past its lease
  await claimDelivery(del("s2"), META);                                                       // worker B (prior "processing" → uncertain)
  const b = await quota.reserve({ type: "reminder", period: M2, deliveryRef: del("s2") });
  assert.equal(b.carried, true);
  assert.equal((await mDoc(M1.month)).uncertainCount, 1);
  // A's confirmation arrives: the send was on M1
  const sa = await quota.settleReservation(del("s2"), "sent", M1, { status: "sent" }, { heldPeriod: a.period });
  assert.equal(sa.settled, true);
  const m1 = await mDoc(M1.month), d1 = await dDoc(M1.day), m2 = await mDoc(M2.month), d2 = await dDoc(M2.day);
  assert.equal(m1.sentCount, 1); assert.equal(d1.sentCount, 1);
  assert.equal(n(m1.uncertainCount), 0, "the uncertainty is resolved"); assert.equal(n(d1.uncertainCount), 0);
  assert.equal(n(m2.reservedCount), 0); assert.equal(n(d2.reservedCount), 0); assert.equal(n(m2.sentCount), 0);
  // B's own send (deduplicated by the provider) settles nothing more
  const sb = await quota.settleReservation(del("s2"), "sent", M2, { status: "sent" }, { heldPeriod: b.period });
  assert.equal(sb.terminal, true);
  assert.equal((await mDoc(M1.month)).sentCount, 1);
});

test("giving up after an uncertain outcome keeps the unit counted as uncertain", async () => {
  await reservedThenClaimed("g1", D1);
  await retryOrGiveUp(del("g1"), quota, D1, 5, "unknown", "network", "timeout", "g1");
  const d = await dDoc(D1.day), m = await mDoc(D1.month);
  assert.equal(n(d.reservedCount), 0); assert.equal(d.uncertainCount, 1); assert.equal(m.uncertainCount, 1);
  assert.equal((await get("g1")).errorCode, "exhausted");
});

test("a confirmed send after the record was given up on becomes sent and is counted once", async () => {
  await reservedThenClaimed("g2", D1);
  await retryOrGiveUp(del("g2"), quota, D1, 5, "pending", "503", "unavailable", "g2");
  assert.equal(n((await mDoc(D1.month)).reservedCount), 0);
  const r = await quota.settleReservation(del("g2"), "sent", D1, { status: "sent", providerMessageId: "m9" }, { heldPeriod: D1 });
  assert.equal(r.late, true);
  assert.equal((await get("g2")).status, "sent"); assert.equal((await get("g2")).sentAfterRelease, true);
  assert.equal((await mDoc(D1.month)).sentCount, 1);
  const again = await quota.settleReservation(del("g2"), "sent", D1, { status: "sent" }, { heldPeriod: D1 });
  assert.equal(again.terminal, true);
  assert.equal((await mDoc(D1.month)).sentCount, 1, "never twice");
});

/* ------------------------------------------------------ end to end (stubbed) */
const origFetch = globalThis.fetch;
afterEach(() => { delete process.env.EMAIL_FORCE_SEND; delete process.env.RESEND_API_KEY; globalThis.fetch = origFetch; });
const USER = { uid: "u1", name: "Ada", email: "ada@example.com", status: "approved" };
const yesterday = () => { const d = new Date(Date.now() - 86400000); return { month: d.toISOString().slice(0, 7), day: d.toISOString().slice(0, 10) }; };
function stubFetch(calls) {
  globalThis.fetch = async (url, init) => { calls.push(init.headers["Idempotency-Key"]);
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ id: "msg-1" }) }; };
}

test("end to end: a retry the next UTC day is reserved there and sent once with the same idempotency key", async () => {
  process.env.EMAIL_FORCE_SEND = "true"; process.env.RESEND_API_KEY = "re_test_key";
  const OLD = yesterday(), NOW = quota.periods();
  await reservedThenClaimed("e1", OLD);
  await del("e1").update({ status: "pending", leaseUntil: 0 });
  const calls = []; stubFetch(calls);
  const r = await sendNotificationEmail({ user: USER, type: "reminder", title: "T", url: "/", notificationId: "e1" });
  assert.equal(r.status, "sent");
  assert.deepEqual(calls, ["e1"]);
  assert.equal(n((await dDoc(OLD.day)).reservedCount), 0);
  assert.equal((await dDoc(NOW.day)).sentCount, 1);
});

test("end to end: with today's cap used up, the retry is suppressed and nothing is sent", async () => {
  process.env.EMAIL_FORCE_SEND = "true"; process.env.RESEND_API_KEY = "re_test_key";
  const OLD = yesterday(), NOW = quota.periods();
  await reservedThenClaimed("e2", OLD);
  await del("e2").update({ status: "pending", leaseUntil: 0 });
  await db.doc(`systemUsage/emailDaily-${NOW.day}`).set({ sentCount: quota.DAILY_LIMIT }, { merge: true });
  const calls = []; stubFetch(calls);
  const r = await sendNotificationEmail({ user: USER, type: "reminder", title: "T", url: "/", notificationId: "e2" });
  assert.deepEqual(r, { status: "suppressed", reason: "daily_limit" });
  assert.deepEqual(calls, [], "the provider is never called");
  assert.equal(n((await dDoc(OLD.day)).reservedCount), 0);
});

/* -------------------------------------------------- reconcile vs live attempts */
const stale = (ms = 3 * 60 * 60 * 1000) => Timestamp.fromMillis(Date.now() - ms);

test("reconcile leaves a record that a retry claims after the snapshot (live lease)", async () => {
  await reservedThenClaimed("r1", D1);
  await del("r1").update({ status: "pending", reservedAt: stale(), lastAttemptAt: Date.now() - 3 * 60 * 60 * 1000 });
  const released = await quota.reconcile(undefined, { hooks: { beforeSettle: async () => { await claimDelivery(del("r1"), META); } } });
  assert.equal(released, 0);
  const d = await get("r1");
  assert.equal(d.status, "processing"); assert.equal(d.reserved, true); assert.equal(d.settled, false);
  assert.equal((await mDoc(D1.month)).reservedCount, 1, "the live attempt keeps its reservation");
  await quota.settleReservation(del("r1"), "sent", D1, { status: "sent" });
  assert.equal((await mDoc(D1.month)).sentCount, 1);
});

test("a stale snapshot can't finalize a newer attempt that has already ended (attempt count moved)", async () => {
  await reservedThenClaimed("r2", D1);
  await del("r2").update({ status: "pending", reservedAt: stale(), lastAttemptAt: Date.now() - 3 * 60 * 60 * 1000 });
  const released = await quota.reconcile(1, { hooks: { beforeSettle: async () => {
    await del("r2").update({ attemptCount: 3, status: "pending", leaseUntil: 0, lastAttemptAt: Date.now() - 3 * 60 * 60 * 1000 });
  } } });
  assert.equal(released, 0);
  assert.equal((await get("r2")).settled, false);
});

test("reconcile measures grace from the last attempt, not the first reservation", async () => {
  await reservedThenClaimed("r3", D1);
  await del("r3").update({ status: "pending", reservedAt: stale(), lastAttemptAt: Date.now() - 10 * 60 * 1000, leaseUntil: 0 });
  assert.equal(await quota.reconcile(), 0);
  await del("r3").update({ lastAttemptAt: Date.now() - 3 * 60 * 60 * 1000 });
  assert.equal(await quota.reconcile(), 1);
  const d = await get("r3");
  assert.equal(d.status, "failed"); assert.equal(d.errorCode, "reconciled");
  assert.equal(n((await mDoc(D1.month)).reservedCount), 0);
});

test("reconciling an uncertain record keeps it counted; a later confirmed send turns it into sent, once", async () => {
  await reservedThenClaimed("r4", D1);
  await del("r4").update({ status: "unknown", reservedAt: stale(), lastAttemptAt: Date.now() - 3 * 60 * 60 * 1000, leaseUntil: 0 });
  assert.equal(await quota.reconcile(), 1);
  assert.equal((await mDoc(D1.month)).uncertainCount, 1);
  const r = await quota.settleReservation(del("r4"), "sent", D1, { status: "sent" }, { heldPeriod: D1 });
  assert.equal(r.late, true);
  assert.equal((await get("r4")).status, "sent");
  assert.equal((await mDoc(D1.month)).sentCount, 1);
});

test("legacy records without a stored period get the same live-attempt protection", async () => {
  await del("r5").set({ status: "pending", attemptCount: 1, reserved: true, settled: false, reservedAt: stale() });
  const released = await quota.reconcile(undefined, { hooks: { beforeSettle: async () => { await claimDelivery(del("r5"), META); } } });
  assert.equal(released, 0);
  assert.equal((await get("r5")).status, "processing");
  assert.equal((await get("r5")).settled, false);
  await del("r5").set({ status: "pending", attemptCount: 2, reserved: true, settled: false, reservedAt: stale(), leaseUntil: 0 });
  await quota.reconcile();
  const d = await get("r5");
  assert.equal(d.settled, true); assert.equal(d.reserved, false); assert.equal(d.status, "failed");
});

/* ------------------------------------------------ reconcile can't be starved */
// Fresh records (still within grace) sort before an old stuck one and fill the first
// page of candidates. The stuck record must still be reached, in this run (several
// pages) or — with one page per run — in a following run (the cursor moves on).
async function freshPending(count) {
  const writes = [];
  for (let i = 0; i < count; i++) {
    const id = `a${String(i).padStart(2, "0")}`;
    writes.push(del(id).set({ status: "pending", attemptCount: 1, reserved: true, settled: false,
      usagePeriod: D1.month, usageDay: D1.day, reservedAt: Timestamp.now(), lastAttemptAt: Date.now(), leaseUntil: 0 }));
  }
  await Promise.all(writes);
}

test("reconcile reaches an old stuck record behind more than one page of fresh ones", async () => {
  await freshPending(60);
  await reservedThenClaimed("zz-stuck", D1);
  await del("zz-stuck").update({ status: "pending", reservedAt: stale(), lastAttemptAt: Date.now() - 3 * 60 * 60 * 1000, leaseUntil: 0 });
  assert.equal(await quota.reconcile(), 1);
  const d = await get("zz-stuck");
  assert.equal(d.status, "failed"); assert.equal(d.errorCode, "reconciled");
  assert.equal((await get("a00")).settled, false, "fresh records are left alone");
});

test("with one page per run, the next run continues after the last record examined", async () => {
  await freshPending(60);
  await reservedThenClaimed("zz-stuck", D1);
  await del("zz-stuck").update({ status: "pending", reservedAt: stale(), lastAttemptAt: Date.now() - 3 * 60 * 60 * 1000, leaseUntil: 0 });
  assert.equal(await quota.reconcile(undefined, { maxPages: 1 }), 0);   // a00…a49: all fresh
  assert.equal(await quota.reconcile(undefined, { maxPages: 1 }), 1);   // a50…a59, zz-stuck
  assert.equal((await get("zz-stuck")).errorCode, "reconciled");
  assert.equal(await quota.reconcile(undefined, { maxPages: 1 }), 0);   // wraps to the start; nothing else is due
});
