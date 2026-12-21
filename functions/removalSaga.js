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
   =================================================================== */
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
async function writeAuditEvent(db, opId, { targetUid, targetName, removedBy, completedBy, reason, authDisabledAt }) {
  try {
    await db.collection("auditEvents").doc(opId).create({
      type: "user_removed", opId, targetUid, targetName: targetName || "",
      removedBy: removedBy || "",
      completedBy: completedBy || removedBy || "",
      reason: reason || "team_removal",
      authAccountDisabled: true,      // confirmed: this event follows a successful disable
      authDisabledAt: authDisabledAt || null,
      authAccountPreserved: true,     // Auth account disabled, not deleted
      restorationAvailable: false,    // no one-click restore exists; re-onboarding is manual
      at: FieldValue.serverTimestamp(),
    });
  } catch (e) { if (e.code !== 6) throw e; } // ALREADY_EXISTS → already audited
}

// A short, non-sensitive error code for records (never the message: it may carry data).
function safeErrorCode(e) {
  const c = e && e.code;
  return (typeof c === "string" || typeof c === "number") ? String(c).slice(0, 60) : "error";
}

// Best effort: make a failed phase visible (op, profile, one audit event per phase).
// Never masks the original error.
async function recordFailure(db, opRef, { targetUid, phase, error, requestedBy, actor, reason }) {
  const code = safeErrorCode(error);
  const tries = [
    opRef.update({ lastError: { phase, code, by: actor, at: FieldValue.serverTimestamp() }, updatedAt: FieldValue.serverTimestamp() }),
    db.doc(`users/${targetUid}`).update({ removalState: "failed", removalFailedPhase: phase }),
    db.collection("auditEvents").doc(`${opRef.id}_incomplete_${phase}`).create({
      type: "user_removal_incomplete", opId: opRef.id, targetUid, phase, errorCode: code,
      requestedBy: requestedBy || "", attemptedBy: actor || "", reason: reason || "team_removal",
      at: FieldValue.serverTimestamp(),
    }),
  ];
  await Promise.allSettled(tries);
}

/* Run the saga forward from whatever phase the op doc is on. Every step is
   idempotent; `disableAuthUser` is injected (defaults wired in removeUser.js) so
   the Firestore-only emulator tests can verify Auth-disable and simulate a crash.
   `hooks.afterDisable` is a test seam for the crash-after-Auth-disable case;
   `hooks.beforePhase(phase)` lets tests make a given phase fail.
   `removedBy` is the admin running THIS call; the op's `requestedBy` stays the
   decision maker for every record. */
async function runRemoval(args) {
  const { db, opRef, targetUid } = args;
  const op = (await opRef.get()).data();
  const actor = args.removedBy || "";
  const original = op.requestedBy || actor;
  let phase = op.phase;
  if (phase === "done") return phase;
  try {
    return await runPhases({ ...args, op, actor, original });
  } catch (e) {
    const now = (await opRef.get()).data() || {};
    await recordFailure(db, opRef, { targetUid, phase: now.phase || phase, error: e, requestedBy: original, actor, reason: op.reason });
    throw e;
  }
}

async function runPhases({ db, opRef, targetUid, targetName, disableAuthUser, hooks = {}, op, actor, original }) {
  let phase = op.phase;
  const name = op.targetName || targetName;
  const userRef = db.doc(`users/${targetUid}`);
  const before = async (p) => { if (hooks.beforePhase) await hooks.beforePhase(p); };

  // This attempt: who ran it (a resume by another admin is recorded, never replaces
  // the decision maker), and the profile shows the removal as under way again.
  await opRef.update({
    attempts: FieldValue.increment(1), lastAttemptBy: actor, lastAttemptAt: FieldValue.serverTimestamp(),
    ...(actor && actor !== original ? { resumedBy: FieldValue.arrayUnion(actor) } : {}),
  });
  await userRef.update({ removalState: "in_progress", removalFailedPhase: FieldValue.delete() }).catch((e) => { if (e.code !== 5) throw e; });

  if (phase === "validating") {
    await before("validating");
    // Tombstone FIRST (denies Firestore access instantly), then disable Auth. Ops
    // created by removeUser / rejectRegistration already tombstoned the profile in
    // the deciding transaction; it is only (re)applied if that didn't happen, and
    // always attributed to the decision maker.
    const ps = await userRef.get();
    const p = ps.exists ? ps.data() : null;
    if (!p || p.status !== "removed" || p.disabled !== true) await userRef.set(buildTombstonePatch(original), { merge: true });
    await disableAuthUser(targetUid);
    if (hooks.afterDisable) await hooks.afterDisable();
    await opRef.update({ phase: "disabled", authDisabledAt: FieldValue.serverTimestamp(), authDisabledBy: actor, updatedAt: FieldValue.serverTimestamp() });
    phase = "disabled";
  }
  if (phase === "disabled") {
    await before("disabled");
    await deleteAllTokens(db, targetUid);
    await opRef.update({ phase: "tokens_cleared", updatedAt: FieldValue.serverTimestamp() });
    phase = "tokens_cleared";
  }
  if (phase === "tokens_cleared") {
    await before("tokens_cleared");
    // The reassignment target is re-checked NOW (the op may be resumed long after it
    // was requested; the person may since have been disabled, removed, made QA or
    // marked unavailable). Decided ONCE and stored on the op, so every chunk —
    // including after a crash — applies the same decision. An ineligible target
    // falls back to unassign (owner "Pending"), recorded as reassignFallback.
    let decision = op.detachDecision;
    if (!decision) {
      const mode = (op.policy && op.policy.mode) || "unassign";
      const toUid = (op.policy && op.policy.reassignToUid) || null;
      decision = { mode: "unassign", targetUid: null, targetName: null };
      if (mode === "reassign" && toUid) {
        const t = await db.doc(`users/${toUid}`).get();
        const issue = reassignTargetIssue(t.exists ? t.data() : null);
        if (issue) decision.fallback = issue[1];
        else decision = { mode: "reassign", targetUid: toUid, targetName: (t.data().name) || op.resolvedTargetName || "" };
      }
      await opRef.update({ detachDecision: decision, ...(decision.fallback ? { reassignFallback: decision.fallback } : {}), updatedAt: FieldValue.serverTimestamp() });
    }
    // Chunked, resumable detach from ACTIVE tasks (posted history preserved).
    // A crash mid-detach keeps the phase here and resumes from the cursor.
    await detachTasks({
      db, opRef, userName: name,
      mode: decision.mode,
      resolvedTargetName: decision.targetName,
      // Stable identity: match the removed user by uid (rename-safe) and stamp the
      // reassignment target's uid so assigneeUids stays correct after removal.
      removedUid: targetUid,
      resolvedTargetUid: decision.targetUid,
      hooks: { afterChunk: hooks.afterChunk },
    });
    await opRef.update({ phase: "tasks_detached", updatedAt: FieldValue.serverTimestamp() });
    phase = "tasks_detached";
  }
  if (phase === "tasks_detached") {
    await before("tasks_detached");
    const fresh = (await opRef.get()).data() || {};
    await writeAuditEvent(db, opRef.id, { targetUid, targetName: name, removedBy: original, completedBy: actor,
      reason: op.reason, authDisabledAt: fresh.authDisabledAt || null });
    await opRef.update({ phase: "audited", updatedAt: FieldValue.serverTimestamp() });
    phase = "audited";
  }
  if (phase === "audited") {
    await opRef.update({ phase: "done", completedAt: FieldValue.serverTimestamp(), completedBy: actor });
    await userRef.update({ removalState: "done", removalFailedPhase: FieldValue.delete() }).catch((e) => { if (e.code !== 5) throw e; });
    phase = "done";
  }
  return phase;
}

module.exports = {
  removalOpId, validateCaller, validateTarget, buildTombstonePatch, deleteAllTokens, writeAuditEvent, runRemoval,
};
