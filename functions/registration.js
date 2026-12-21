/* ===================================================================
   Registration decisions — the lifecycle of a sign-up that isn't approved yet.

     pending ──approve (client transaction, src/userEdit.js)──▶ approved
        │
        ├──rejectRegistration {mode:"reject"}──▶ rejected ──requestRegistrationReview──▶ pending
        │                                          │          (the applicant, after the cooldown)
        │                                          └──reconsiderRegistration──▶ pending
        │                                                     (an admin, any time)
        └──rejectRegistration {mode:"block"}──▶ removed (the removal saga: Auth disabled, no restore)

   Every decision is taken inside a Firestore transaction that re-reads the
   caller's and the target's CURRENT profiles, so a stale request (another admin
   approved, rejected or removed the person meanwhile) is refused instead of
   acting on an account in a different state. Each decision writes ONE immutable
   audit event with a deterministic id (per application round), created in the
   same transaction — a retry finds the decision already made and returns
   success without writing a second event.

   Applicant-visible vs private: `rejectionMessage` is stored on the profile (the
   applicant can read their own profile); the admin's private note is stored ONLY
   on the audit event (admin-read-only in firestore.rules).
   =================================================================== */
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { logger } = require("firebase-functions/v2");
const { db, FieldValue, Timestamp } = require("./lib");
const { removalOpId, buildTombstonePatch, runRemoval } = require("./removalSaga");

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_COOLDOWN_DAYS = 7;
const MESSAGE_MAX = 500;
const NOTE_MAX = 1000;

/* The reapplication cooldown in days: REGISTRATION_REAPPLY_COOLDOWN_DAYS (a whole
   number 0–365), else 7. Read at decision time; the resulting date is stored on the
   profile (`reapplyAfter`), so a later config change never moves an existing date. */
function cooldownDays(env = process.env) {
  const raw = String(env.REGISTRATION_REAPPLY_COOLDOWN_DAYS ?? "").trim();
  if (!/^\d+$/.test(raw)) return DEFAULT_COOLDOWN_DAYS;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 && n <= 365 ? n : DEFAULT_COOLDOWN_DAYS;
}

const roundOf = (p) => (Number.isInteger(p && p.applicationRound) && p.applicationRound >= 1 ? p.applicationRound : 1);
const millisOf = (v) => (v && typeof v.toMillis === "function" ? v.toMillis() : (Number.isFinite(v) ? v : null));
const isActiveAdmin = (p) => !!p && p.role === "admin" && p.disabled !== true;
const err = (code, message, details) => new HttpsError(code, message, details);

/* Lifecycle fields only the server writes (firestore.rules keeps clients off them). */
const LIFECYCLE_FIELDS = ["applicationRound", "rejectedAt", "rejectedBy", "reapplyAfter", "rejectionMessage",
  "previouslyRejectedAt", "pendingSource", "reappliedAt", "reconsideredAt", "reconsideredBy",
  "removalState", "removalFailedPhase"];

/* What a pending profile may be turned into is decided from its CURRENT state.
   Returns null when the target is a pending application, else the refusal. */
function pendingTargetIssue(target) {
  if (!target) return ["not-found", "That registration no longer exists."];
  if (target.status === "removed" || target.disabled === true)
    return ["failed-precondition", "This account has already been removed."];
  if (target.status === "approved")
    return ["failed-precondition", "Another admin has already approved this person. Refresh to see their account."];
  if (target.status === "rejected")
    return ["failed-precondition", "This application has already been rejected."];
  if (target.status !== "pending") return ["failed-precondition", "This registration isn't waiting for a decision."];
  if (target.role === "admin") return ["failed-precondition", "An admin account can't be rejected. Use Remove from team instead."];
  return null;
}

function cleanText(v, max, label) {
  if (v == null) return "";
  if (typeof v !== "string") throw err("invalid-argument", `${label} must be text.`);
  const t = v.trim();
  if (t.length > max) throw err("invalid-argument", `${label} must be ${max} characters or fewer.`);
  return t;
}
// The application round a decision screen captured when it opened (optional; older
// clients omit it → null, not checked).
function cleanRound(v) {
  if (v == null) return null;
  if (!(Number.isInteger(v) && v >= 1 && v <= 10000)) throw err("invalid-argument", "Unknown application round.");
  return v;
}
const STALE_ROUND = "This person asked for another review after you opened this page. Refresh, then decide again.";

function cleanUid(v) {
  const s = typeof v === "string" ? v.trim() : "";
  if (!s || s.length > 128 || s.includes("/")) throw err("invalid-argument", "No valid account was specified.");
  return s;
}

/* Privileges a non-approved profile never keeps: rejecting or re-queuing an
   application also resets them, so a decision can't leave a flag behind. */
const NO_PRIVILEGES = { role: "member", qa: false, captions: false, lead: false, academyEditor: false };

/* ---- reject (Authentication stays enabled) / reject and block ---- */
async function rejectRegistrationCore({ database = db, callerUid, data = {}, now = () => Date.now(), env = process.env, deps = {} }) {
  const targetUid = cleanUid(data.targetUid);
  const mode = data.mode === "block" ? "block" : data.mode === "reject" || data.mode == null ? "reject" : null;
  if (!mode) throw err("invalid-argument", "Unknown decision.");
  const applicantMessage = cleanText(data.applicantMessage, MESSAGE_MAX, "The message to the applicant");
  const privateNote = cleanText(data.privateNote, NOTE_MAX, "The private note");
  // The application round the admin was looking at. A person who asked for another
  // review since the page loaded is not decided on from the stale view.
  const expectedRound = cleanRound(data.expectedRound);
  if (targetUid === callerUid) throw err("failed-precondition", "You can't reject your own account.");
  const staleRound = (target) => expectedRound !== null && roundOf(target) !== expectedRound;
  const callerRef = database.doc(`users/${callerUid}`);
  const targetRef = database.doc(`users/${targetUid}`);

  if (mode === "reject") {
    return database.runTransaction(async (tx) => {
      const [cs, ts] = await Promise.all([tx.get(callerRef), tx.get(targetRef)]);
      const caller = cs.exists ? cs.data() : null;
      if (!isActiveAdmin(caller)) throw err("permission-denied", "Only an active admin can review registrations.");
      const target = ts.exists ? ts.data() : null;
      // Idempotent retry: this exact application round is already rejected. A LATER
      // round that was rejected is a different decision: refused as stale.
      if (target && target.status === "rejected" && target.disabled !== true) {
        if (staleRound(target)) throw err("failed-precondition", STALE_ROUND);
        return { ok: true, alreadyRejected: true, reapplyAfter: millisOf(target.reapplyAfter) };
      }
      const issue = pendingTargetIssue(target);
      if (issue) throw err(issue[0], issue[1]);
      if (staleRound(target)) throw err("failed-precondition", STALE_ROUND);
      const round = roundOf(target);
      const reapplyAfterMs = now() + cooldownDays(env) * DAY_MS;
      tx.update(targetRef, {
        ...NO_PRIVILEGES,
        status: "rejected", rejectedAt: FieldValue.serverTimestamp(), rejectedBy: callerUid,
        reapplyAfter: Timestamp.fromMillis(reapplyAfterMs),
        rejectionMessage: applicantMessage ? applicantMessage : FieldValue.delete(),
        pendingSource: FieldValue.delete(),
      });
      tx.create(database.doc(`auditEvents/registration_rejected_${targetUid}_${round}`), {
        type: "registration_rejected", targetUid, targetName: target.name || "", round,
        decidedBy: callerUid, decidedByName: caller.name || "", blocked: false,
        applicantMessage, privateNote, reapplyAfter: Timestamp.fromMillis(reapplyAfterMs),
        authAccountPreserved: true, at: FieldValue.serverTimestamp(),
      });
      return { ok: true, reapplyAfter: reapplyAfterMs };
    });
  }

  // Reject and block: the pending check, the tombstone and the removal op are
  // committed together, so the account can't have been approved in between. The
  // remaining saga phases (Auth disable, tokens, tasks, removal audit) then run —
  // or resume, on a retry after a crash — exactly as for any removal.
  const opRef = database.collection("adminOps").doc(removalOpId(targetUid));
  const decided = await database.runTransaction(async (tx) => {
    const [cs, ts, os] = await Promise.all([tx.get(callerRef), tx.get(targetRef), tx.get(opRef)]);
    const caller = cs.exists ? cs.data() : null;
    if (!isActiveAdmin(caller)) throw err("permission-denied", "Only an active admin can review registrations.");
    const target = ts.exists ? ts.data() : null;
    if (os.exists) {
      // Retry of a block that already committed (or a removal under way): resume it —
      // but only as the SAME decision. A block op records its application round; a
      // request for another round is refused before anything resumes. An op from
      // before rounds were stored (no `round`) is accepted as before.
      const op = os.data();
      if (op.reason !== "registration_blocked") throw err("failed-precondition", "This account is already being removed.");
      if (expectedRound !== null && Number.isInteger(op.round) && op.round !== expectedRound) throw err("failed-precondition", STALE_ROUND);
      return { resume: true, targetName: op.targetName || "" };
    }
    const issue = pendingTargetIssue(target);
    if (issue) throw err(issue[0], issue[1]);
    if (staleRound(target)) throw err("failed-precondition", STALE_ROUND);
    const round = roundOf(target);
    tx.set(targetRef, buildTombstonePatch(callerUid), { merge: true });
    tx.create(opRef, {
      type: "user_removal", reason: "registration_blocked", targetUid, targetName: target.name || "", round,
      requestedBy: callerUid, policy: { mode: "unassign" }, resolvedTargetName: null, phase: "validating",
      createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
    });
    // The DECISION, and only what this transaction commits: the profile is restricted
    // (tombstoned) now. Disabling sign-in and the rest of the removal happen after
    // the commit; their completion is recorded by auditEvents/remove_{uid}
    // (user_removed, authAccountDisabled confirmed) and a failure by
    // remove_{uid}_incomplete_{phase}.
    tx.create(database.doc(`auditEvents/registration_blocked_${targetUid}_${round}`), {
      type: "registration_rejected", targetUid, targetName: target.name || "", round,
      decidedBy: callerUid, decidedByName: caller.name || "", blocked: true,
      decision: "reject_and_block", profileRestricted: true,
      removalOpId: removalOpId(targetUid), removalStatus: "started",
      applicantMessage: "", privateNote, restorationAvailable: false,
      at: FieldValue.serverTimestamp(),
    });
    return { resume: false, targetName: target.name || "" };
  });
  const phase = await runRemoval({
    db: database, opRef, targetUid, targetName: decided.targetName, removedBy: callerUid,
    disableAuthUser: deps.disableAuthUser || require("./removeUser").disableAuthUser, hooks: (deps.hooks && deps.hooks.saga) || {},
    now: deps.now,
  });
  return { ok: true, blocked: true, phase, ...(decided.resume ? { resumed: true } : {}) };
}

/* ---- the applicant asks for another review (own account only) ---- */
async function requestRegistrationReviewCore({ database = db, uid, now = () => Date.now(), env = process.env }) {
  const ref = database.doc(`users/${uid}`);
  return database.runTransaction(async (tx) => {
    const s = await tx.get(ref);
    const p = s.exists ? s.data() : null;
    if (!p) throw err("not-found", "We couldn't find your account. Sign out and sign in again.");
    if (p.disabled === true || p.status === "removed") throw err("permission-denied", "This account can't apply for access.");
    if (p.status === "pending") return { ok: true, alreadyPending: true };      // a duplicate click or retry
    if (p.status === "approved" || p.role === "admin") throw err("failed-precondition", "Your account already has access.");
    if (p.status !== "rejected") throw err("failed-precondition", "There's no application to review again.");
    const after = millisOf(p.reapplyAfter) ?? ((millisOf(p.rejectedAt) ?? 0) + cooldownDays(env) * DAY_MS);
    if (now() < after) throw err("failed-precondition", "You can't request another review yet.", { reapplyAfter: after });
    const round = roundOf(p) + 1;
    tx.update(ref, {
      ...NO_PRIVILEGES,
      status: "pending", applicationRound: round, pendingSource: "reapplication",
      reappliedAt: FieldValue.serverTimestamp(),
      previouslyRejectedAt: p.rejectedAt || FieldValue.delete(),
      rejectedAt: FieldValue.delete(), rejectedBy: FieldValue.delete(),
      reapplyAfter: FieldValue.delete(), rejectionMessage: FieldValue.delete(),
    });
    tx.create(database.doc(`auditEvents/registration_reapplied_${uid}_${round}`), {
      type: "registration_reapplied", targetUid: uid, targetName: p.name || "", round,
      at: FieldValue.serverTimestamp(),
    });
    return { ok: true, round };
  });
}

/* ---- an admin returns a rejected application to the queue (no cooldown) ---- */
async function reconsiderRegistrationCore({ database = db, callerUid, data = {} }) {
  const targetUid = cleanUid(data.targetUid);
  const expectedRound = cleanRound(data.expectedRound);
  const callerRef = database.doc(`users/${callerUid}`);
  const ref = database.doc(`users/${targetUid}`);
  return database.runTransaction(async (tx) => {
    const [cs, ts] = await Promise.all([tx.get(callerRef), tx.get(ref)]);
    const caller = cs.exists ? cs.data() : null;
    if (!isActiveAdmin(caller)) throw err("permission-denied", "Only an active admin can review registrations.");
    const p = ts.exists ? ts.data() : null;
    if (!p) throw err("not-found", "That registration no longer exists.");
    if (p.disabled === true || p.status === "removed") throw err("failed-precondition", "This account has been removed and can't be reconsidered.");
    // Already back in the queue: the round right after the one the admin saw (this
    // decision's retry, another admin's, or the person's own request) is the outcome
    // asked for — nothing to write. Any other round is a different application.
    if (p.status === "pending") {
      if (expectedRound !== null && roundOf(p) !== expectedRound + 1)
        throw err("failed-precondition", "This application has changed since you opened this page. Refresh, then decide again.");
      return { ok: true, alreadyPending: true };
    }
    if (p.status !== "rejected") throw err("failed-precondition", "This application isn't rejected.");
    if (expectedRound !== null && roundOf(p) !== expectedRound)
      throw err("failed-precondition", "This application was reviewed again and rejected after you opened this page. Refresh, then decide again.");
    const round = roundOf(p) + 1;
    tx.update(ref, {
      ...NO_PRIVILEGES,
      status: "pending", applicationRound: round, pendingSource: "reconsidered",
      reconsideredAt: FieldValue.serverTimestamp(), reconsideredBy: callerUid,
      previouslyRejectedAt: p.rejectedAt || FieldValue.delete(),
      rejectedAt: FieldValue.delete(), rejectedBy: FieldValue.delete(),
      reapplyAfter: FieldValue.delete(), rejectionMessage: FieldValue.delete(),
    });
    tx.create(database.doc(`auditEvents/registration_reconsidered_${targetUid}_${round}`), {
      type: "registration_reconsidered", targetUid, targetName: p.name || "", round,
      decidedBy: callerUid, decidedByName: caller.name || "", at: FieldValue.serverTimestamp(),
    });
    return { ok: true, round };
  });
}

/* Callable wrappers: authenticate, then map anything unexpected to a generic
   error (never the raw message). */
const wrap = (name, fn) => onCall({ memory: "256MiB", timeoutSeconds: 120 }, async (req) => {
  if (!req.auth) throw new HttpsError("unauthenticated", "Please sign in and try again.");
  try { return await fn(req); }
  catch (e) {
    if (e instanceof HttpsError) throw e;
    logger.error(`${name} failed`, { message: String((e && e.message) || e).slice(0, 300) });
    throw new HttpsError("internal", "Something went wrong. The error has been logged; please try again.");
  }
});

exports.rejectRegistration = wrap("rejectRegistration", (req) => rejectRegistrationCore({ callerUid: req.auth.uid, data: req.data || {} }));
exports.requestRegistrationReview = wrap("requestRegistrationReview", (req) => requestRegistrationReviewCore({ uid: req.auth.uid }));
exports.reconsiderRegistration = wrap("reconsiderRegistration", (req) => reconsiderRegistrationCore({ callerUid: req.auth.uid, data: req.data || {} }));

exports.rejectRegistrationCore = rejectRegistrationCore;
exports.requestRegistrationReviewCore = requestRegistrationReviewCore;
exports.reconsiderRegistrationCore = reconsiderRegistrationCore;
exports.cooldownDays = cooldownDays;
exports.pendingTargetIssue = pendingTargetIssue;
exports.LIFECYCLE_FIELDS = LIFECYCLE_FIELDS;
exports.DEFAULT_COOLDOWN_DAYS = DEFAULT_COOLDOWN_DAYS;
