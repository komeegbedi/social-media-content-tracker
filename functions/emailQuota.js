/* ===================================================================
   Email quota safeguards (Resend).

   The Resend plan allows 3,000 emails/month. We cap OURSELVES lower
   (2,800) so manual tests, dashboard sends, retries and usage drift
   can't push the account over. A daily safety limit (90 by default,
   RESEND_DAILY_SAFETY_LIMIT, never above the plan's daily limit) stops a
   bug from burning the month in a day.

   Usage is tracked in server-only Firestore docs and mutated inside
   transactions, so many concurrent function instances can't oversend:
     systemUsage/email-{YYYY-MM}      (monthly, UTC calendar month)
     systemUsage/emailDaily-{YYYY-MM-DD} (daily, UTC date)

   Reservation model:  reserve() → send via Resend → commitSent()
   (or release()/commitFailed()/leave "unknown" for reconcile).

   NOTE: emails sent OUTSIDE the app (e.g. straight from the Resend
   dashboard) are not seen here — that's why the internal cap sits below
   the true 3,000 allowance. This counter is the app's own estimate.
   =================================================================== */
const { db, FieldValue, loadUsers, notifyUsers } = require("./lib");
const { logger } = require("firebase-functions/v2");

const posInt = (v, dflt) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : dflt; };

// The provider's ACTUAL plan limits (account-level, incl. out-of-band usage) — used for
// the account-aware deny below, kept SEPARATE from the app's safety caps. Defaults match
// this Free account (3,000/mo, 100/day); override via env.
const RESEND_PLAN_MONTHLY_LIMIT = posInt(process.env.RESEND_MONTHLY_LIMIT, 3000);
const RESEND_PLAN_DAILY_LIMIT = posInt(process.env.RESEND_DAILY_LIMIT, 100);

// The app's CONSERVATIVE sending safety caps (local, atomic) — deliberately below the
// provider plan so app-initiated sends alone can't exhaust the account. The DAILY cap
// defaults to 90 (ten below the 100/day Free plan, leaving headroom for out-of-band
// activity). GUARD: the safety cap can never exceed the plan limit — if misconfigured
// higher, it's clamped to the plan limit and a warning is logged at startup.
const MONTHLY_LIMIT = Math.min(posInt(process.env.RESEND_MONTHLY_EMAIL_LIMIT, 2800), RESEND_PLAN_MONTHLY_LIMIT);
const RAW_DAILY_SAFETY = posInt(process.env.RESEND_DAILY_SAFETY_LIMIT, 90);
const DAILY_LIMIT = Math.min(RAW_DAILY_SAFETY, RESEND_PLAN_DAILY_LIMIT);
if (RAW_DAILY_SAFETY > RESEND_PLAN_DAILY_LIMIT)
  logger.warn("RESEND_DAILY_SAFETY_LIMIT exceeds the plan daily limit — clamping to the plan limit",
    { requested: RAW_DAILY_SAFETY, planDaily: RESEND_PLAN_DAILY_LIMIT, applied: DAILY_LIMIT });

const RESEND_QUOTA_DOC = "systemUsage/resendQuota";        // legacy provider cache (never read for enforcement here)
// The v1 sanitized display doc. settleReservation publishes ONLY app-owned internal
// telemetry here (a disjoint merge field); the provider snapshot is written separately by
// resendObservationV1.js. This is a one-way publish of app stats — reserve()/gates never
// read it, so display stays fully decoupled from enforcement.
const DIAGNOSTICS_DOC = "adminDiagnostics/emailUsageV1";
const RESEND_GATE_MAX_AGE_MS = posInt(process.env.RESEND_GATE_MAX_AGE_MS, 15 * 60 * 1000);

// AUTHORITATIVE server-side switch for provider-PERIOD-based enforcement (denying a
// reservation because the provider's own daily/monthly quota window is believed exhausted).
// It is FALSE, and hard-coded off — NOT env-overridable — because Resend's reset boundaries
// are unproven (QUOTA_HEADER_MODEL_PROVEN=true, but MONTHLY_PERIOD_PROVEN=DAILY_PERIOD_PROVEN
// =false). While this is false, reserve() must never deny on a provider period marker: the
// app's own caps (2,800/UTC-month, 90/UTC-day) and priority gates are the only enforcement.
// See docs/incident-resend-usage.md (Option A). Do NOT flip this to re-use the legacy
// dailyExhaustedDay/monthlyExhaustedMonth fields — those are an INCOMPATIBLE legacy schema
// keyed on an UNVERIFIED UTC boundary; any future enforcement must use NEW versioned
// provider-period fields (or an explicit, reviewed migration), not these.
const PROVIDER_PERIOD_BASED_ENFORCEMENT_ENABLED = false;

// The latest Resend account state, read OUTSIDE the reservation transaction (eventually
// consistent; avoids contention with the usage writer). Returns the monthly-used (when
// recent) and whether the current UTC MONTH/DAY are marked exhausted by a provider
// quota_exceeded. The exhaustion MARKERS are NOT gated by snapshot age — a monthly
// marker suppresses for the remainder of that month regardless of observation freshness;
// a marker from a previous period never blocks. Null/absent → local safety cap governs.
async function readResendGate(period) {
  // CONTAINMENT: while header semantics are unproven, provider header-derived usage must
  // NOT drive send suppression at all (a value in [0, plan] is not proven to be "used").
  // The local safety cap alone governs projected volume. Provider PERIOD exhaustion markers
  // are ALSO ignored here (their reset boundary is unproven) — see the return block below.
  const { HEADER_SEMANTICS_PROVEN } = require("./resendUsage");
  try {
    const s = await db.doc(RESEND_QUOTA_DOC).get();
    if (!s.exists) return { monthlyUsed: null, monthlyExhausted: false, dailyExhausted: false };
    const x = s.data();
    const fresh = x.observedAt && (Date.now() - Date.parse(x.observedAt)) < RESEND_GATE_MAX_AGE_MS;
    const headerUsable = HEADER_SEMANTICS_PROVEN && fresh
      && Number.isInteger(x.monthlyUsed) && x.monthlyUsed >= 0 && x.monthlyUsed <= RESEND_PLAN_MONTHLY_LIMIT;
    return {
      // Unproven semantics OR a structurally invalid value (poisoned 3001) → ignore it and
      // fall back to the local cap; never let the provider header block email.
      monthlyUsed: headerUsable ? x.monthlyUsed : null,
      // PROVIDER-PERIOD ENFORCEMENT IS DISABLED (unproven reset boundaries): the legacy
      // exhaustion markers (x.monthlyExhaustedMonth / x.dailyExhaustedDay) are READ but
      // deliberately IGNORED — both flags resolve to false while the switch is off, so
      // reserve() can never deny on them. The fields are left untouched in Firestore (a
      // passive, non-destructive read); they are an incompatible legacy schema and are NOT
      // to be revived by flipping the switch. This is the single authoritative choke point.
      monthlyExhausted: PROVIDER_PERIOD_BASED_ENFORCEMENT_ENABLED
        && !!(period && period.month) && x.monthlyExhaustedMonth === period.month,
      dailyExhausted: PROVIDER_PERIOD_BASED_ENFORCEMENT_ENABLED
        && !!(period && period.day) && x.dailyExhaustedDay === period.day,
    };
  } catch { return { monthlyUsed: null, monthlyExhausted: false, dailyExhausted: false }; }
}

// NOTE: the former markDailyExhausted / markMonthlyExhausted writers were REMOVED (Option A).
// On a real quota 429 the current delivery is settled suppressed_quota_limit and an alert is
// raised, but NO provider period exhaustion marker is written — provider-period enforcement is
// disabled (unproven reset boundaries; PROVIDER_PERIOD_BASED_ENFORCEMENT_ENABLED=false). Any
// pre-existing dailyExhaustedDay/monthlyExhaustedMonth fields are ignored by readResendGate and
// left untouched. See docs/incident-resend-usage.md (Option A).

// Priority by notification type (callers may override, e.g. new-signup alerts).
const PRIORITY = {
  assigned: "critical", qa: "critical", changes: "critical", account_approved: "critical",
  approved: "standard", ready: "standard", reminder: "standard",
  overdue: "low", mention: "low", event: "low", leadership: "standard",
};
const priorityOf = (type, override) => override || PRIORITY[type] || "standard";

// Percentage thresholds that trigger a one-time admin alert.
const THRESHOLDS = [70, 85, 95, 100];

// UTC period keys — one canonical definition used everywhere.
const monthKey = (d = new Date()) => d.toISOString().slice(0, 7);      // YYYY-MM
const dayKey = (d = new Date()) => d.toISOString().slice(0, 10);       // YYYY-MM-DD
function periods() { const d = new Date(); return { month: monthKey(d), day: dayKey(d) }; }
const monthRef = (p) => db.doc(`systemUsage/email-${p}`);
const dayRef = (p) => db.doc(`systemUsage/emailDaily-${p}`);

const monthDefaults = (period) => ({ provider: "resend", period, monthlyLimit: MONTHLY_LIMIT,
  reservedCount: 0, sentCount: 0, failedCount: 0, suppressedCount: 0, alertedThresholds: [] });
const dayDefaults = (period) => ({ provider: "resend", period, dailyLimit: DAILY_LIMIT,
  reservedCount: 0, sentCount: 0, suppressedCount: 0, alertedDaily: false });

// A period's usage: sent + held reservations + units whose send is UNCERTAIN (the
// provider may have accepted them — counted conservatively, never as sent).
const usedOf = (x) => (x.sentCount || 0) + (x.reservedCount || 0) + (x.uncertainCount || 0);
const samePeriod = (a, b) => !!a && !!b && a.month === b.month && a.day === b.day;

/* Atomically reserve ONE email against the monthly + daily budgets, applying
   priority gating — and, in the SAME transaction, stamp the delivery doc as
   `reserved` (with the UTC month/day the unit is held in: usagePeriod/usageDay)
   so a reservation and its record can never disagree. Called on EVERY attempt:
   • not yet reserved            → a new reservation (or a terminal suppression);
   • reserved in THIS UTC day    → reused ({ already: true }); never a second unit;
   • reserved in an EARLIER day  → a retry in a new period: the unit MOVES to the
     current day (and month, if that changed) only if the current caps allow it;
     otherwise the delivery is suppressed and the old unit released. Same-month
     moves keep the monthly unit (already admitted under this month's gates).
     If the earlier attempt's outcome is UNCERTAIN (priorUncertain: a network
     failure or a crashed attempt — the provider may have accepted it then), the
     old period keeps it as `uncertainCount` instead of simply releasing it;
   • a legacy reservation without usagePeriod/usageDay → reused (its period is
     unknown, so it can't be moved; settlement falls back to the caller's period);
   • settled / sent              → { allowed: false, terminal: true } (stale worker).
   Returns { allowed, reason?, already?, carried?, terminal?, period?, usedPct,
   newThresholds[], dailyAlert }. `period` is where the unit is held for this attempt. */
async function reserve({ type, priority, period, deliveryRef }) {
  const pr = priorityOf(type, priority);
  const mRef = monthRef(period.month), dRef = dayRef(period.day);
  // Authoritative account usage (Resend), read before the tx. Combined with local
  // in-flight reservations below to stop a send that would push the ACCOUNT over its
  // plan limit — even from out-of-band usage the local counters can't see.
  const gate = await readResendGate(period);
  const accountUsed = gate.monthlyUsed;
  return db.runTransaction(async (tx) => {
    // Reads first.
    const dvSnap = deliveryRef ? await tx.get(deliveryRef) : null;
    const dv = dvSnap && dvSnap.exists ? dvSnap.data() : null;
    if (dv && (dv.settled || dv.status === "sent")) return { allowed: false, terminal: true, status: dv.status };
    let held = null;
    if (dv && dv.reserved) {
      if (!dv.usagePeriod || !dv.usageDay) return { allowed: true, already: true, legacy: true };
      held = { month: dv.usagePeriod, day: dv.usageDay };
      if (samePeriod(held, period)) return { allowed: true, already: true, period: held };
    }
    const moveMonth = !held || held.month !== period.month;     // a unit is needed in the current month
    const uncertain = !!(held && dv.priorUncertain);
    const oldDRef = held ? dayRef(held.day) : null;
    const oldMRef = held && moveMonth ? monthRef(held.month) : null;
    const [mSnap, dSnap, oDSnap, oMSnap] = await Promise.all([tx.get(mRef), tx.get(dRef),
      oldDRef ? tx.get(oldDRef) : null, oldMRef ? tx.get(oldMRef) : null]);
    const m = mSnap.exists ? mSnap.data() : monthDefaults(period.month);
    const d = dSnap.exists ? dSnap.data() : dayDefaults(period.day);
    const mLimit = m.monthlyLimit || MONTHLY_LIMIT;
    const dLimit = d.dailyLimit || DAILY_LIMIT;
    const mUsed = usedOf(m);
    const dUsed = usedOf(d);
    const usedPct = Math.round((mUsed / mLimit) * 100);

    // Gating (most restrictive first). The account-aware check uses Resend usage +
    // this-app's in-flight reservations (not yet reflected by Resend) vs the plan limit;
    // it only applies when a recent snapshot exists (else the safety cap alone governs).
    // The monthly gates apply when a unit has to be taken in this month (a new send, or a
    // retry whose reservation is from an earlier month); the daily cap applies always.
    const accountProjected = accountUsed != null ? accountUsed + (m.reservedCount || 0) + 1 : null;
    let deny = null;
    // gate.monthlyExhausted / gate.dailyExhausted are forced false by readResendGate while
    // PROVIDER_PERIOD_BASED_ENFORCEMENT_ENABLED is off, so these two provider-period branches
    // are INERT (never fire). They are retained only as the wiring a future, reviewed
    // provider-period design would re-enable through that single switch — see readResendGate.
    if (moveMonth && gate.monthlyExhausted) deny = "resend_monthly_exhausted";      // inert (provider-period enforcement disabled)
    else if (moveMonth && mUsed >= mLimit) deny = "monthly_limit";                  // APP-owned monthly safety cap (2,800/UTC month)
    else if (moveMonth && accountProjected != null && accountProjected > RESEND_PLAN_MONTHLY_LIMIT) deny = "resend_account_limit"; // inert: accountUsed is null while header semantics unproven
    else if (gate.dailyExhausted) deny = "resend_daily_exhausted";     // inert (provider-period enforcement disabled)
    else if (dUsed >= dLimit) deny = "daily_limit";                    // APP-owned daily safety cap (90/UTC day)
    else if (moveMonth && usedPct >= 95 && pr !== "critical") deny = "quota_95_noncritical";
    else if (moveMonth && usedPct >= 85 && pr === "low") deny = "quota_85_low";

    // The unit held in an earlier day/month leaves it: released, or kept as uncertain.
    const leaveOld = (ref, x) => {
      if (!ref) return;
      tx.set(ref, { reservedCount: Math.max(0, (x.reservedCount || 0) - 1),
        ...(uncertain ? { uncertainCount: (x.uncertainCount || 0) + 1 } : {}),
        lastUpdatedAt: FieldValue.serverTimestamp() }, { merge: true });
    };
    const oldD = oDSnap && oDSnap.exists ? oDSnap.data() : {};
    const oldM = oMSnap && oMSnap.exists ? oMSnap.data() : {};

    if (deny) {
      // A same-month carried unit that is refused gives its monthly unit back too.
      const mPatch = { suppressedCount: (m.suppressedCount || 0) + 1, lastUpdatedAt: FieldValue.serverTimestamp() };
      if (held && !moveMonth) {
        mPatch.reservedCount = Math.max(0, (m.reservedCount || 0) - 1);
        if (uncertain) mPatch.uncertainCount = (m.uncertainCount || 0) + 1;
      }
      tx.set(mRef, { ...m, ...mPatch }, { merge: true });
      tx.set(dRef, { ...d, suppressedCount: (d.suppressedCount || 0) + 1, lastUpdatedAt: FieldValue.serverTimestamp() }, { merge: true });
      leaveOld(oldDRef, oldD); leaveOld(oldMRef, oldM);
      // Suppressed is terminal — the delivery holds no reservation afterwards.
      if (deliveryRef) tx.update(deliveryRef, { status: "suppressed_quota_limit", suppressReason: deny, reserved: false, settled: true,
        failedAt: FieldValue.serverTimestamp(), ...(held ? { carriedFrom: { ...held, uncertain } } : {}) });
      return { allowed: false, reason: deny, usedPct };
    }

    let newThresholds = [];
    let newUsedM = mUsed;
    if (moveMonth) {
      const newReservedM = (m.reservedCount || 0) + 1;
      newUsedM = mUsed + 1;
      const alerted = m.alertedThresholds || [];
      newThresholds = THRESHOLDS.filter((t) => !alerted.includes(t) && newUsedM >= Math.round((t / 100) * mLimit));
      tx.set(mRef, { ...m, reservedCount: newReservedM,
        alertedThresholds: [...alerted, ...newThresholds], lastUpdatedAt: FieldValue.serverTimestamp() }, { merge: true });
    }
    const newReservedD = (d.reservedCount || 0) + 1;
    const dailyAlert = !d.alertedDaily && (dUsed + 1) >= dLimit;
    tx.set(dRef, { ...d, reservedCount: newReservedD,
      alertedDaily: d.alertedDaily || dailyAlert, lastUpdatedAt: FieldValue.serverTimestamp() }, { merge: true });
    leaveOld(oldDRef, oldD); leaveOld(oldMRef, oldM);

    if (deliveryRef) tx.update(deliveryRef, { reserved: true, settled: false,
      usagePeriod: period.month, usageDay: period.day, reservedAt: FieldValue.serverTimestamp(),
      ...(held ? { carriedFrom: { ...held, uncertain }, priorUncertain: false, periodMoves: (dv.periodMoves || 0) + 1 } : {}) });

    return { allowed: true, ...(held ? { carried: true } : {}), period: { month: period.month, day: period.day },
      usedPct: Math.round((newUsedM / mLimit) * 100), newThresholds, dailyAlert };
  });
}

// Counter adjustments per settlement kind (r = reserved, s = sent, f = failed,
// u = uncertain; M = month, D = day). "uncertain" = given up without knowing whether
// the provider accepted the send: the unit stays counted, as uncertain, never as sent.
const ADJ = {
  sent: { rM: -1, sM: +1, rD: -1, sD: +1 },
  failed: { rM: -1, fM: +1, rD: -1 },
  release: { rM: -1, rD: -1 },
  uncertain: { rM: -1, uM: +1, rD: -1, uD: +1 },
};
// Releases that happened WITHOUT a confirmed provider answer for this delivery (given up
// after retries, or by reconcile). A later confirmed success for it is accounted as sent.
const RELEASED_UNCONFIRMED = new Set(["exhausted", "reconciled"]);

/* Settlement inside a caller's transaction. `dv` is the delivery as read in `tx`
   (all reads here happen before any write). Returns { settled, terminal?, status?, own? }.
   opts.heldPeriod: the period the CALLING attempt held its unit in (from reserve()).
   If another worker has since moved the unit to a later period, a confirmed send is
   credited to the attempt's own period and the unit is released where it now is. */
async function settleInTx(tx, deliveryRef, dv, kind, period, extra = {}, opts = {}) {
  const held = opts.heldPeriod && opts.heldPeriod.month && opts.heldPeriod.day ? opts.heldPeriod : null;
  if (dv.settled || dv.status === "sent") {
    // A confirmed send for a record that was released without an answer (given up on or
    // reconciled) is the truth: record it as sent and count it, once. Anything else that
    // is already settled is terminal and unchanged.
    if (kind === "sent" && dv.status === "failed" && !dv.reserved && RELEASED_UNCONFIRMED.has(dv.errorCode)) {
      const at = held || (dv.usagePeriod && dv.usageDay ? { month: dv.usagePeriod, day: dv.usageDay } : period);
      const [mS, dS] = await Promise.all([tx.get(monthRef(at.month)), tx.get(dayRef(at.day))]);
      const m = mS.exists ? mS.data() : {}, day = dS.exists ? dS.data() : {};
      tx.set(monthRef(at.month), { sentCount: (m.sentCount || 0) + 1, lastUpdatedAt: FieldValue.serverTimestamp() }, { merge: true });
      tx.set(dayRef(at.day), { sentCount: (day.sentCount || 0) + 1, lastUpdatedAt: FieldValue.serverTimestamp() }, { merge: true });
      tx.update(deliveryRef, { ...extra, sentAfterRelease: true, releasedAs: dv.errorCode });
      return { settled: true, late: true };
    }
    return { settled: false, terminal: true, status: dv.status };
  }
  if (!dv.reserved) {
    if (Object.keys(extra).length) tx.update(deliveryRef, extra);
    return { settled: false };
  }
  const own = dv.usagePeriod && dv.usageDay ? { month: dv.usagePeriod, day: dv.usageDay } : period;
  const credit = kind === "sent" && held && !samePeriod(held, own) ? held : own;   // where the send happened
  const refs = { m: monthRef(own.month), d: dayRef(own.day), cm: monthRef(credit.month), cd: dayRef(credit.day) };
  const [mS, dS, cmS, cdS] = await Promise.all([tx.get(refs.m), tx.get(refs.d),
    credit === own ? null : tx.get(refs.cm), credit === own ? null : tx.get(refs.cd)]);
  const m = mS.exists ? mS.data() : monthDefaults(own.month);
  const day = dS.exists ? dS.data() : dayDefaults(own.day);
  const adj = ADJ[kind] || ADJ.release;
  if (credit === own) {
    tx.set(refs.m, { reservedCount: Math.max(0, (m.reservedCount || 0) + adj.rM),
      sentCount: (m.sentCount || 0) + (adj.sM || 0), failedCount: (m.failedCount || 0) + (adj.fM || 0),
      ...(adj.uM ? { uncertainCount: (m.uncertainCount || 0) + adj.uM } : {}),
      lastUpdatedAt: FieldValue.serverTimestamp() }, { merge: true });
    tx.set(refs.d, { reservedCount: Math.max(0, (day.reservedCount || 0) + adj.rD),
      sentCount: (day.sentCount || 0) + (adj.sD || 0),
      ...(adj.uD ? { uncertainCount: (day.uncertainCount || 0) + adj.uD } : {}),
      lastUpdatedAt: FieldValue.serverTimestamp() }, { merge: true });
  } else {
    // Sent by an attempt that held the unit in an earlier period: release it where it is
    // now, count the send where it happened (and undo that period's "uncertain" mark if
    // the move recorded one for this delivery). Same month → one monthly doc.
    const cm = cmS.exists ? cmS.data() : {}, cd = cdS.exists ? cdS.data() : {};
    const wasUncertain = !!(dv.carriedFrom && dv.carriedFrom.uncertain && dv.carriedFrom.day === credit.day);
    if (credit.month === own.month) {
      tx.set(refs.m, { reservedCount: Math.max(0, (m.reservedCount || 0) - 1), sentCount: (m.sentCount || 0) + 1,
        lastUpdatedAt: FieldValue.serverTimestamp() }, { merge: true });
    } else {
      tx.set(refs.m, { reservedCount: Math.max(0, (m.reservedCount || 0) - 1), lastUpdatedAt: FieldValue.serverTimestamp() }, { merge: true });
      tx.set(refs.cm, { sentCount: (cm.sentCount || 0) + 1,
        ...(wasUncertain ? { uncertainCount: Math.max(0, (cm.uncertainCount || 0) - 1) } : {}),
        lastUpdatedAt: FieldValue.serverTimestamp() }, { merge: true });
    }
    tx.set(refs.d, { reservedCount: Math.max(0, (day.reservedCount || 0) - 1), lastUpdatedAt: FieldValue.serverTimestamp() }, { merge: true });
    tx.set(refs.cd, { sentCount: (cd.sentCount || 0) + 1,
      ...(wasUncertain ? { uncertainCount: Math.max(0, (cd.uncertainCount || 0) - 1) } : {}),
      lastUpdatedAt: FieldValue.serverTimestamp() }, { merge: true });
  }
  tx.update(deliveryRef, { reserved: false, settled: true, ...extra });
  // On a SUCCESSFUL send, publish the app's internal safety usage to the real-time
  // panel doc (merge → preserves the sanitized provider fields). Concurrent settlements
  // serialize on the monthly doc, so appInitiatedThisMonth advances monotonically. No
  // recipient/delivery data is written. Failed/released sends never increment sentCount.
  // (Only for a send counted in the CURRENT UTC day — so also the current month: a
  // late settlement into an earlier period must not publish that period's counts as
  // "this month / this day".)
  if (kind === "sent" && credit === own && own.day === dayKey()) {
    // Internal telemetry: monthly is UTC-CALENDAR-MONTH scoped (NOT the Resend provider
    // period) → telemetry only, not a provider safety cap. Daily is the real enforced guard.
    const appInitiatedThisMonth = (m.sentCount || 0) + 1;
    const appDailyThisDay = (day.sentCount || 0) + 1;
    // Publish ONLY app-owned internal telemetry (unchanged sanitized shape) into the v1
    // display doc as a DISJOINT merge field — never any provider field. The provider
    // snapshot (model/monthly/daily/observedAt) is owned solely by resendObservationV1.js;
    // merge keeps the two field sets independent. No display flag is imported here.
    const pub = { internalTelemetry: { appInitiatedThisMonth, appSafetyCap: m.monthlyLimit || MONTHLY_LIMIT,
      appDailyThisDay, appDailyLimit: day.dailyLimit || DAILY_LIMIT } };
    tx.set(db.doc(DIAGNOSTICS_DOC), pub, { merge: true });
  }
  return { settled: true, own };
}

/* Settle a delivery's SINGLE reservation EXACTLY ONCE, atomically with the
   delivery-doc flag flip, so a reservation can never leak or be double-released.
   kind: "sent" | "failed" | "release" | "uncertain". `extra` patches the delivery doc.
   • The reservation is settled against the UTC month/day it is HELD in (stored on the
     delivery as usagePeriod/usageDay), not the caller's current period. `period` is
     only a fallback for legacy records without them. opts.heldPeriod: see settleInTx.
   • A settled (or sent) delivery is TERMINAL: a late outcome from an overlapping or
     stale attempt is a no-op and never rewrites its status — this is also what makes
     double-release impossible. The one exception is a confirmed send for a record that
     was released without an answer (given up on / reconciled): it becomes "sent" and
     is counted once. Returns { settled, terminal?, status?, late? }.
   • A delivery that was never reserved (and isn't settled) just records `extra`. */
async function settleReservation(deliveryRef, kind, period, extra = {}, opts = {}) {
  return db.runTransaction(async (tx) => {
    const dvSnap = await tx.get(deliveryRef);
    if (!dvSnap.exists) return { settled: false };
    return settleInTx(tx, deliveryRef, dvSnap.data(), kind, period, extra, opts);
  });
}

/* Post-reservation admin alerts about EMAIL DELIVERY HEALTH. These are a REQUIRED
   admin type (admin_delivery_health): IN-APP ONLY (never rely on email to warn about
   email), always on (NOT gated by the Leadership opt-out — a delivery outage must
   reach admins regardless of preferences), active admins only, deep-linked to the
   admin console. Routed through notifyUsers so account + capability eligibility (and
   idempotency: one per threshold per period) are enforced centrally. */
async function alertAdmins({ monthlyThresholds = [], daily = false, period, usedPct }) {
  if (!monthlyThresholds.length && !daily) return;
  const { list } = await loadUsers();
  const admins = list.filter((u) => u.role === "admin"); // notifyUsers enforces active + admin capability
  if (!admins.length) return;
  for (const t of monthlyThresholds) {
    const body = t >= 100
      ? "External email delivery is paused for the rest of this month (internal limit reached). In-app notifications continue."
      : `Email usage has reached ${t}% of the monthly limit.`;
    await notifyUsers(admins, {
      type: "admin_delivery_health", required: true, keyBase: `emailquota_${t}_${period.month}`, route: "/admin",
      title: t >= 100 ? "Email delivery paused (monthly limit)" : `Email usage at ${t}%`, body });
  }
  if (daily) await notifyUsers(admins, {
    type: "admin_delivery_health", required: true, keyBase: `emaildaily_${period.day}`, route: "/admin",
    title: "Daily email safety limit reached", body: "Email sends are paused for today; in-app notifications continue." });
}

/* Backstop for deliveries left unresolved past the grace window — a crash with no
   retry loop to finish them. The retry loops (the notification delivery sweep and
   the digest flush) normally resolve `unknown`/`pending` by re-attempting with the
   same idempotency key; reconcile only gives up on the stragglers, releasing the
   single reservation EXACTLY ONCE. Idempotency keys mean we never resend.
   The query is only a candidate list: each record is re-read and re-checked INSIDE
   its settlement transaction, so a record that an attempt has claimed since (status
   processing, a live lease, or a higher attemptCount than the snapshot showed), or
   that was attempted within the grace window, is left alone. Grace runs from the
   LAST attempt (lastAttemptAt; reservedAt for older records): the longest normal gap
   between attempts is about an hour (backoff 40 min + jitter + the 15-minute sweep,
   or the hourly digest flush), so the default grace is two hours. A record whose last
   attempt had an uncertain outcome is settled as "uncertain" (still counted), not
   released. Legacy records without a stored period get the same checks. */
const RECONCILE_GRACE_MS = 2 * 60 * 60 * 1000;
const millisOf = (v) => (v && typeof v.toMillis === "function" ? v.toMillis() : (Number.isFinite(v) ? v : 0));
/* Candidates are read in pages ordered by document id, resuming each run after the
   last id the previous run examined (systemUsage/emailReconcileCursor) and wrapping
   to the start when the end is reached. Records that are skipped (fresh, claimed,
   never reserved) therefore can't occupy the first page forever and starve older
   ones behind them: every candidate is examined within a bounded number of runs.
   At most `maxPages` × `pageSize` candidates are examined per run. */
const RECONCILE_CURSOR_DOC = "systemUsage/emailReconcileCursor";
async function reconcile(graceMs = RECONCILE_GRACE_MS, { hooks = {}, pageSize = 50, maxPages = 10 } = {}) {
  const { FieldPath } = require("firebase-admin/firestore");
  const cursorRef = db.doc(RECONCILE_CURSOR_DOC);
  const base = () => db.collection("emailDeliveries").where("status", "in", ["unknown", "pending"]).orderBy(FieldPath.documentId());
  const saved = await cursorRef.get();
  let after = saved.exists ? saved.data().lastId || null : null;
  let wrapped = !after;                       // starting from the top: no wrap needed
  const docs = [];
  for (let page = 0; page < maxPages; page++) {
    const snap = await (after ? base().startAfter(after) : base()).limit(pageSize).get();
    docs.push(...snap.docs);
    if (snap.size) after = snap.docs[snap.size - 1].id;
    if (snap.size < pageSize) {               // reached the end
      if (wrapped) { after = null; break; }
      wrapped = true; after = null;           // wrap once to the start for this run
    }
  }
  await cursorRef.set({ lastId: after, updatedAt: FieldValue.serverTimestamp() });
  let released = 0;
  const seenIds = new Set();
  for (const doc of docs) {
    if (seenIds.has(doc.id)) continue;        // a wrapped run can meet a record twice
    seenIds.add(doc.id);
    const seen = doc.data();
    if (seen.settled || !seen.reserved) continue;                 // already accounted for
    if (hooks.beforeSettle) await hooks.beforeSettle(doc.id);
    const r = await db.runTransaction(async (tx) => {
      const s = await tx.get(doc.ref);
      if (!s.exists) return null;
      const x = s.data();
      const now = Date.now();
      if (x.settled || x.status === "sent" || !x.reserved) return null;            // settled meanwhile
      if (x.status !== "unknown" && x.status !== "pending") return null;            // claimed since the snapshot
      if ((x.attemptCount || 0) !== (seen.attemptCount || 0)) return null;          // a newer attempt exists
      if (x.leaseUntil && x.leaseUntil > now) return null;                          // an attempt holds a live lease
      const last = Math.max(millisOf(x.reservedAt), millisOf(x.lastAttemptAt));
      if (last && last > now - graceMs) return null;                                // still within grace
      const kind = x.status === "unknown" ? "uncertain" : "release";
      const extra = { status: "failed", errorCode: "reconciled", errorMessage: "released after grace (gave up)" };
      if (!x.usagePeriod || !x.usageDay) {
        // Legacy record: its period is unknown, so no counter can be adjusted safely.
        tx.update(doc.ref, { ...extra, reserved: false, settled: true });
        return { settled: false };
      }
      return settleInTx(tx, doc.ref, x, kind, { month: x.usagePeriod, day: x.usageDay }, extra);
    });
    if (r && r.settled) released++;
  }
  return released;
}

async function snapshot() {
  const p = periods();
  const [m, d] = await Promise.all([monthRef(p.month).get(), dayRef(p.day).get()]);
  return { month: m.exists ? m.data() : monthDefaults(p.month), day: d.exists ? d.data() : dayDefaults(p.day) };
}

module.exports = {
  MONTHLY_LIMIT, DAILY_LIMIT, RESEND_PLAN_DAILY_LIMIT, priorityOf, periods,
  reserve, settleReservation, alertAdmins, reconcile, snapshot, RECONCILE_GRACE_MS, RECONCILE_CURSOR_DOC,
};
