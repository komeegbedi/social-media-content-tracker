/* ===================================================================
   User-removal saga — durable, resumable phases.

   Firebase Auth and Firestore can't share a transaction, so removal is modelled
   as a saga: a durable operation doc (adminOps/remove_<uid>) records the last
   completed phase, and every phase is IDEMPOTENT, so a crash after any phase
   resumes safely by re-running the current phase.

     validating → disabled → tokens_cleared → tasks_detached → audited → done
     (validating: tombstone the profile, then disable Auth; tokens_cleared: FCM
      tokens deleted; tasks_detached: active tasks reassigned or released,
      Posted history kept; audited: immutable audit event written)

   Nothing is permanently deleted: the Firebase Auth account is disabled (never
   deleted) and the profile becomes a tombstone that keeps name + uid for
   historical attribution while stripping access and operational fields. There is
   NO restore feature — re-onboarding is manual (audit: restorationAvailable: false).

   Attribution and visibility (so an unfinished removal can be found and finished
   by any admin, after the original screen is gone):
     • the op's `requestedBy` is the admin who made the decision; it is kept on the
       tombstone (`removedBy`) and the final audit event whoever finishes the saga.
       An admin who resumes it is recorded separately (`resumedBy`, `completedBy`).
     • the tombstoned profile carries `removalState`: "in_progress" while phases
       remain, "failed" (+ `removalFailedPhase`) when a phase threw, "done" at the
       end. Admins see every profile, so Admin → People lists unfinished removals
       and offers "Finish removal" (removeUser with resumeOnly) — no adminOps data
       reaches a client.
     • a failed phase writes ONE immutable `user_removal_incomplete` audit event per
       phase (create-if-absent); the completion audit (`user_removed`) is written
       only after Auth disabling, token clean-up and task detachment succeeded.

   Ownership (concurrent workers: two admins pressing Finish, a retry racing a
   resume, a worker that outlives its lease). A worker first CLAIMS the op in a
   transaction: a bounded lease (`lease.owner`, `lease.expiresAt`, LEASE_MS) that
   another worker can take over only after it expires. Every write that moves the
   op on — each phase transition, the reassignment decision, every task-detach
   chunk with its cursor, and the completion — runs in a transaction that first
   checks this worker still owns the op and that it is still on the phase (and
   cursor) the worker expects; otherwise the worker stops ("superseded") without
   writing. So a done op stays done, a phase never moves backwards, the cursor
   never moves backwards, and a stale worker's failure is never recorded over a
   completion. External calls (Auth) run outside transactions; they are
   idempotent, so a superseded worker repeating one is harmless.

   Completion is ONE transaction: the user_removed audit event (create-if-absent),
   the op's `phase: "done"` and the profile's `removalState: "done"` — so a done op
   with an unfinished marker can't be produced, and one found from before this
   change (or a missing legacy profile) is repaired / tolerated by the next call.
   =================================================================== */
const crypto = require("crypto");
const { HttpsError } = require("firebase-functions/v2/https");
const { FieldValue } = require("./lib");
const { detachTasks, reassignTargetIssue } = require("./taskDetach");

const removalOpId = (uid) => `remove_${uid}`;

/* Pure authorization — all inputs are server-read; nothing trusts client claims.
   These two run in a deliberate order in removeUserCore: the CALLER checks always
   run, then an in-progress op is resumed regardless of tombstone state, and only
   a FRESH removal runs the TARGET checks. (Splitting them is what lets a crash-
   resumed op finish even though the target is already tombstoned.) */

// Returns an error tuple [httpsCode, message] or null.
function validateCaller({ caller, callerUid, targetUid }) {
  if (!caller || caller.role !== "admin" || caller.disabled === true)
    return ["permission-denied", "Only an active admin can remove a team member."];
  if (!targetUid) return ["invalid-argument", "No user was specified."];
  if (targetUid === callerUid) return ["failed-precondition", "You can't remove your own account."];
  return null;
}

// Returns { ok } | { alreadyRemoved } | { error: [httpsCode, message] }.
function validateTarget({ target, activeAdminCount }) {
  if (!target) return { error: ["not-found", "That team member no longer exists."] };
  if (target.status === "removed" || target.disabled === true) return { alreadyRemoved: true }; // idempotent
  if (target.role === "admin" && activeAdminCount <= 1)
    return { error: ["failed-precondition", "You can't remove the last active admin."] };
  return { ok: true };
}

// Tombstone patch: keep identity (name + uid), strip all access/operational
// fields, and delete the sensitive ones. Merged onto the existing profile.
function buildTombstonePatch(removedByUid) {
  return {
    status: "removed", disabled: true, removedBy: removedByUid || "",
    removedAt: FieldValue.serverTimestamp(), removalState: "in_progress",
    role: "member", skills: [], qa: false, captions: false, lead: false,
    available: false, deprioritize: false, limited: false, manualSchedule: false,
    email: FieldValue.delete(), notifPrefs: FieldValue.delete(),
  };
}

// Delete every fcmTokens doc for a user, in bounded batches (well under the 500-op
// limit). Re-running after a partial delete is safe — it just finishes the rest.
async function deleteAllTokens(db, uid) {
  const col = db.collection("users").doc(uid).collection("fcmTokens");
  for (;;) {
    const snap = await col.limit(400).get();
    if (snap.empty) break;
    const batch = db.batch();
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
}

// Immutable, server-authored audit event. create-if-absent → idempotent.
// Truthful lifecycle metadata: the Auth account is DISABLED (never deleted), but
// removal strips email/prefs/tokens and detaches work, and there is no product
// restore path — so this is NOT operationally reversible. We record exactly that,
// rather than a misleading `reversible: true`.
// Written only once every earlier phase has succeeded, so its claims are confirmed:
// the Auth account WAS disabled (`authAccountDisabled`, `authDisabledAt`), tokens
// cleared and tasks detached. `removedBy` is the deciding admin; `completedBy` is
// whoever ran this final step (differs only when another admin resumed it).
function removalAuditEvent(opId, { targetUid, targetName, removedBy, completedBy, reason, authDisabledAt, reassignment }) {
  return {
    ...(reassignment ? { reassignment } : {}),
    type: "user_removed", opId, targetUid, targetName: targetName || "",
    removedBy: removedBy || "",
    completedBy: completedBy || removedBy || "",
    reason: reason || "team_removal",
    authAccountDisabled: true,      // confirmed: this event follows a successful disable
    authDisabledAt: authDisabledAt || null,
    authAccountPreserved: true,     // Auth account disabled, not deleted
    restorationAvailable: false,    // no one-click restore exists; re-onboarding is manual
    at: FieldValue.serverTimestamp(),
  };
}
// What happened to a reassignment request, from the op: how many owner slots went
// to the chosen person and how many were left unassigned because they could no
// longer take the work (decided before the move, or part-way through it). null
// for an unassign removal.
function reassignmentSummary(op) {
  if (!op || !op.policy || op.policy.mode !== "reassign") return null;
  const c = op.detachCounts || {};
  const reassigned = c.reassigned || 0;
  const unassigned = c.unassigned || 0;
  const fallbackReason = op.reassignFallback || null;
  return {
    toUid: op.policy.reassignToUid || null, toName: op.resolvedTargetName || "",
    reassigned, unassigned,
    outcome: !fallbackReason ? "all" : reassigned > 0 ? "partial" : "none",
    fallbackReason,
  };
}
async function writeAuditEvent(db, opId, fields) {
  try { await db.collection("auditEvents").doc(opId).create(removalAuditEvent(opId, fields)); }
  catch (e) { if (e.code !== 6) throw e; } // ALREADY_EXISTS → already audited
}

// A short, non-sensitive error code for records (never the message: it may carry data).
function safeErrorCode(e) {
  const c = e && e.code;
  return (typeof c === "string" || typeof c === "number") ? String(c).slice(0, 60) : "error";
}

// How long a worker's claim lasts without progress. Longer than the callables'
// 120 s timeout, so a live worker never loses it; a worker that died frees the op
// for another admin after this.
const LEASE_MS = 3 * 60 * 1000;
const UNFINISHED = new Set(["in_progress", "failed"]);

// This worker no longer owns the op (another admin's worker has it, or finished it).
function supersededError() {
  return Object.assign(new HttpsError("failed-precondition",
    "Another admin is finishing this removal right now. Wait a minute, then refresh to see the result."), { removalSuperseded: true });
}
const owns = (op, worker) => !!op && !!op.lease && op.lease.owner === worker;

/* Claim the op for this worker (transaction). A done op is terminal: nothing runs,
   but an unfinished profile marker left from before is repaired here (no external
   effects). Returns { done } | { op }. */
async function claimOp({ db, opRef, userRef, worker, actor, now }) {
  return db.runTransaction(async (tx) => {
    const [os, ps] = await Promise.all([tx.get(opRef), tx.get(userRef)]);
    if (!os.exists) throw new HttpsError("not-found", "There's no removal to finish for this account.");
    const op = os.data();
    const p = ps.exists ? ps.data() : null;
    if (op.phase === "done") {
      if (p && UNFINISHED.has(p.removalState)) tx.update(userRef, { removalState: "done", removalFailedPhase: FieldValue.delete() });
      return { done: true, repaired: !!(p && UNFINISHED.has(p.removalState)) };
    }
    if (op.lease && op.lease.owner !== worker && op.lease.expiresAt > now()) throw supersededError();
    const original = op.requestedBy || actor;
    tx.update(opRef, {
      lease: { owner: worker, by: actor, expiresAt: now() + LEASE_MS },
      ...(op.lease && op.lease.owner !== worker ? { leaseTakeovers: FieldValue.increment(1) } : {}),
      attempts: FieldValue.increment(1), lastAttemptBy: actor, lastAttemptAt: FieldValue.serverTimestamp(),
      ...(actor && actor !== original ? { resumedBy: FieldValue.arrayUnion(actor) } : {}),
    });
    if (p && p.removalState !== "in_progress") tx.update(userRef, { removalState: "in_progress", removalFailedPhase: FieldValue.delete() });
    return { op };
  });
}

/* Move the op from `from` to `to` only if this worker still owns it and it is still
   on `from` (transaction). Renews the lease. */
async function advance({ db, opRef, worker, now }, from, to, extra = {}) {
  await db.runTransaction(async (tx) => {
    const op = (await tx.get(opRef)).data();
    if (!owns(op, worker) || op.phase !== from) throw supersededError();
    tx.update(opRef, { phase: to, ...extra, "lease.expiresAt": now() + LEASE_MS, updatedAt: FieldValue.serverTimestamp() });
  });
}

// Best effort, and only while this worker still owns an unfinished op: make the
// failure visible (op, profile, one audit event per phase) and release the claim so
// another admin can retry at once. A stale worker's failure changes nothing.
async function recordFailure({ db, opRef, userRef, targetUid, worker, actor, original, reason }, error) {
  try {
    await db.runTransaction(async (tx) => {
      const os = await tx.get(opRef);
      const op = os.exists ? os.data() : null;
      if (!op || op.phase === "done" || !owns(op, worker)) return;
      const auditRef = db.collection("auditEvents").doc(`${opRef.id}_incomplete_${op.phase}`);
      const [ps, as] = await Promise.all([tx.get(userRef), tx.get(auditRef)]);
      const code = safeErrorCode(error);
      tx.update(opRef, { lastError: { phase: op.phase, code, by: actor, at: FieldValue.serverTimestamp() },
        lease: FieldValue.delete(), updatedAt: FieldValue.serverTimestamp() });
      if (ps.exists) tx.update(userRef, { removalState: "failed", removalFailedPhase: op.phase });
      if (!as.exists) tx.create(auditRef, {
        type: "user_removal_incomplete", opId: opRef.id, targetUid, phase: op.phase, errorCode: code,
        requestedBy: original || "", attemptedBy: actor || "", reason: reason || "team_removal",
        at: FieldValue.serverTimestamp(),
      });
    });
  } catch (_) { /* never mask the original error */ }
}

/* Run the saga forward from whatever phase the op doc is on. Every step is
   idempotent; `disableAuthUser` is injected (defaults wired in removeUser.js) so
   the Firestore-only emulator tests can verify Auth-disable and simulate a crash.
   Test seams: `hooks.afterDisable`, `hooks.beforePhase(phase)`, `hooks.afterChunk`,
   `hooks.inCompletion` (runs inside the completion transaction), `now` (clock).
   `removedBy` is the admin running THIS call; the op's `requestedBy` stays the
   decision maker for every record. Returns the phase reached ("done"). */
async function runRemoval(args) {
  const { db, opRef, targetUid } = args;
  const now = args.now || (() => Date.now());
  const actor = args.removedBy || "";
  const worker = `${actor || "server"}:${crypto.randomUUID()}`;
  const userRef = db.doc(`users/${targetUid}`);
  const claim = await claimOp({ db, opRef, userRef, worker, actor, now });
  if (claim.done) return "done";
  const ctx = { ...args, op: claim.op, actor, original: claim.op.requestedBy || actor, worker, now, userRef, reason: claim.op.reason };
  try {
    return await runPhases(ctx);
  } catch (e) {
    if (!(e && e.removalSuperseded)) await recordFailure(ctx, e);
    throw e;
  }
}

async function runPhases(ctx) {
  const { db, opRef, targetUid, targetName, disableAuthUser, hooks = {}, op, actor, original, worker, now, userRef } = ctx;
  let phase = op.phase;
  const name = op.targetName || targetName;
  const before = async (p) => { if (hooks.beforePhase) await hooks.beforePhase(p); };

  if (phase === "validating") {
    await before("validating");
    // Tombstone FIRST (denies Firestore access instantly), then disable Auth. Ops
    // created by removeUser / rejectRegistration already tombstoned the profile in
    // the deciding transaction; it is only (re)applied if that didn't happen, and
    // always attributed to the decision maker.
    await db.runTransaction(async (tx) => {
      const [os, ps] = await Promise.all([tx.get(opRef), tx.get(userRef)]);
      if (!owns(os.data(), worker) || os.data().phase !== "validating") throw supersededError();
      const p = ps.exists ? ps.data() : null;
      if (!p || p.status !== "removed" || p.disabled !== true) tx.set(userRef, buildTombstonePatch(original), { merge: true });
    });
    await disableAuthUser(targetUid);                       // external: never inside a transaction
    if (hooks.afterDisable) await hooks.afterDisable();
    await advance(ctx, "validating", "disabled", { authDisabledAt: FieldValue.serverTimestamp(), authDisabledBy: actor });
    phase = "disabled";
  }
  if (phase === "disabled") {
    await before("disabled");
    await deleteAllTokens(db, targetUid);
    await advance(ctx, "disabled", "tokens_cleared");
    phase = "tokens_cleared";
  }
  if (phase === "tokens_cleared") {
    await before("tokens_cleared");
    // The reassignment target is re-checked NOW (the op may be resumed long after it
    // was requested; the person may since have been disabled, removed, made QA or
    // marked unavailable). The decision is made ONCE, in a transaction, and stored
    // on the op as the record of what was decided (never rewritten). An ineligible
    // target falls back to unassign (owner "Pending"), recorded as reassignFallback.
    // A "reassign" decision is not a licence to keep assigning: every chunk re-checks
    // the target in its own transaction (detachTasks) and, once the person can no
    // longer take the work, the rest is left unassigned (reassignStopped).
    const decision = await db.runTransaction(async (tx) => {
      const cur = (await tx.get(opRef)).data();
      if (!owns(cur, worker) || cur.phase !== "tokens_cleared") throw supersededError();
      if (cur.detachDecision) return cur.detachDecision;
      const mode = (cur.policy && cur.policy.mode) || "unassign";
      const toUid = (cur.policy && cur.policy.reassignToUid) || null;
      let d = { mode: "unassign", targetUid: null, targetName: null };
      if (mode === "reassign" && toUid) {
        const t = await tx.get(db.doc(`users/${toUid}`));
        const issue = reassignTargetIssue(t.exists ? t.data() : null);
        if (issue) d.fallback = issue[1];
        else d = { mode: "reassign", targetUid: toUid, targetName: (t.data().name) || cur.resolvedTargetName || "" };
      }
      tx.update(opRef, { detachDecision: d, ...(d.fallback ? { reassignFallback: d.fallback } : {}), "lease.expiresAt": now() + LEASE_MS, updatedAt: FieldValue.serverTimestamp() });
      return d;
    });
    // Chunked, resumable detach from ACTIVE tasks (posted history preserved). Each
    // chunk commits only while this worker owns the op and the cursor is where it
    // left it, so a stale worker can't move it backwards.
    await detachTasks({
      db, opRef, userName: name,
      mode: decision.mode,
      resolvedTargetName: decision.targetName,
      // Stable identity: match the removed user by uid (rename-safe) and stamp the
      // reassignment target's uid so assigneeUids stays correct after removal.
      removedUid: targetUid,
      resolvedTargetUid: decision.targetUid,
      hooks: { afterChunk: hooks.afterChunk, inChunk: hooks.inChunk },
      ...(ctx.detachPage ? { page: ctx.detachPage } : {}),          // test seam: small chunks
      verifyOp: (cur, expectedCursor) => {
        if (!owns(cur, worker) || cur.phase !== "tokens_cleared" || (cur.taskCursor || null) !== (expectedCursor || null)) throw supersededError();
        return { "lease.expiresAt": now() + LEASE_MS };
      },
    });
    await advance(ctx, "tokens_cleared", "tasks_detached");
    phase = "tasks_detached";
  }
  if (phase === "tasks_detached" || phase === "audited") {
    await before("tasks_detached");
    // Completion, atomically: the user_removed audit event (if not already written —
    // an op from before this change may be at "audited"), the op done, the profile
    // marker done. A failure here commits none of it.
    await db.runTransaction(async (tx) => {
      const auditRef = db.collection("auditEvents").doc(opRef.id);
      const [os, as, ps] = await Promise.all([tx.get(opRef), tx.get(auditRef), tx.get(userRef)]);
      const cur = os.data();
      if (!owns(cur, worker) || (cur.phase !== "tasks_detached" && cur.phase !== "audited")) throw supersededError();
      if (hooks.inCompletion) await hooks.inCompletion();
      if (!as.exists) tx.create(auditRef, removalAuditEvent(opRef.id, {
        targetUid, targetName: name, removedBy: original, completedBy: actor, reason: cur.reason, authDisabledAt: cur.authDisabledAt || null,
        reassignment: reassignmentSummary(cur),
      }));
      tx.update(opRef, { phase: "done", completedAt: FieldValue.serverTimestamp(), completedBy: actor, lease: FieldValue.delete(), updatedAt: FieldValue.serverTimestamp() });
      if (ps.exists) tx.update(userRef, { removalState: "done", removalFailedPhase: FieldValue.delete() });
    });
    phase = "done";
  }
  return phase;
}

module.exports = {
  removalOpId, validateCaller, validateTarget, buildTombstonePatch, deleteAllTokens, writeAuditEvent, runRemoval,
  removalAuditEvent, reassignmentSummary, LEASE_MS,
};
