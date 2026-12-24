/* Admin-only callable: remove a team member via the durable removal saga.
   Nothing is permanently deleted (the Auth account is disabled, the profile is
   tombstoned), but there is no restore feature: bringing someone back is a manual
   re-onboarding, and the audit event records restorationAvailable: false.
   Idempotent and resumable after a crash. All authorization is re-verified
   server-side; nothing from the client is trusted except the target uid and the
   task-reassignment policy (re-checked when the tasks are detached). */
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { logger } = require("firebase-functions/v2");
const { getAuth } = require("firebase-admin/auth");
const { db, FieldValue } = require("./lib");
const { removalOpId, validateCaller, validateTarget, runRemoval, buildTombstonePatch, reassignmentSummary } = require("./removalSaga");
const { validatePolicy } = require("./taskDetach");

// Disable the Auth account (never delete it). A missing Auth account is
// treated as already-disabled so a Firestore-only profile can still be removed.
async function disableAuthUser(uid) {
  try { await getAuth().updateUser(uid, { disabled: true }); }
  catch (e) { if (e && e.code === "auth/user-not-found") return; throw e; }
}

// Count admins whose account is still active (disabled != true).
async function activeAdminCount(database) {
  const snap = await database.collection("users").where("role", "==", "admin").get();
  return snap.docs.filter((d) => d.data().disabled !== true).length;
}

/* Testable core: read authoritative state, authorize, then create-or-resume the
   saga. `deps` lets tests inject the Auth op + crash hooks. Throws HttpsError on
   a denied request; returns { ok, opId, phase | alreadyRemoved }. */
/* `expectedStatus` (optional, "approved" or "pending"): the status the admin saw.
   If the account has moved on since (e.g. a pending registration another admin
   approved), the request is refused as stale instead of removing a different
   kind of account than the one confirmed. */
/* `resumeOnly`: finish an unfinished removal (Admin → People → "Finish removal",
   for a removal or a registration block that stopped part-way); never starts a new
   one. The decision maker recorded on the op is kept; the caller is recorded as the
   admin who resumed it (functions/removalSaga.js). */
async function removeUserCore({ database, callerUid, targetUid, policy, expectedStatus = null, resumeOnly = false, deps = {} }) {
  const disable = deps.disableAuthUser || disableAuthUser;
  const [callerSnap, targetSnap, admins] = await Promise.all([
    database.doc(`users/${callerUid}`).get(),
    targetUid ? database.doc(`users/${targetUid}`).get() : Promise.resolve(null),
    activeAdminCount(database),
  ]);
  const caller = callerSnap.exists ? callerSnap.data() : null;
  const target = targetSnap && targetSnap.exists ? targetSnap.data() : null;

  // 1. Caller authorization ALWAYS runs (a denied retry stays denied).
  const cErr = validateCaller({ caller, callerUid, targetUid });
  if (cErr) throw new HttpsError(cErr[0], cErr[1]);

  const opRef = database.collection("adminOps").doc(removalOpId(targetUid));
  const existing = await opRef.get();

  // 2. Resume an in-progress op REGARDLESS of tombstone state — a crash mid-saga
  //    leaves the target already tombstoned, so this must not fall into the
  //    "already removed" shortcut below; it has to finish the remaining phases.
  const run = () => runRemoval({
    db: database, opRef, targetUid, targetName: target ? target.name : (existing.exists ? existing.data().targetName : ""),
    removedBy: callerUid, disableAuthUser: disable, hooks: deps.hooks || {}, now: deps.now, detachPage: deps.detachPage,
  });
  if (existing.exists) {
    // A completed removal is terminal: running it again does no external work, but
    // repairs a profile marker left unfinished (the saga's claim step).
    if (existing.data().phase === "done") { await run(); return { ok: true, opId: opRef.id, phase: "done", alreadyDone: true, ...(await fallbackOf(opRef)) }; }
    const phase = await run();
    return { ok: true, opId: opRef.id, phase, ...(await fallbackOf(opRef)) };
  }
  if (resumeOnly) throw new HttpsError("failed-precondition", "There's no unfinished removal for this account. Refresh to see its current state.");

  // 3. Fresh removal → target checks + reassignment policy validation, then create
  //    the op and run. The policy is validated (and its target resolved to a name)
  //    BEFORE any phase begins.
  if (expectedStatus != null && !["approved", "pending"].includes(expectedStatus))
    throw new HttpsError("invalid-argument", "Unknown account status.");
  const tv = validateTarget({ target, activeAdminCount: admins });
  if (tv.error) throw new HttpsError(tv.error[0], tv.error[1]);
  if (tv.alreadyRemoved) return { ok: true, opId: opRef.id, alreadyRemoved: true };
  const stale = staleIssue(target, expectedStatus);
  if (stale) throw new HttpsError("failed-precondition", stale);

  const pol = policy || { mode: "unassign" };
  const byUid = {};
  if (pol.mode === "reassign" && pol.reassignToUid) {
    const s = await database.doc(`users/${pol.reassignToUid}`).get();
    if (s.exists) byUid[pol.reassignToUid] = s.data();
  }
  const pv = validatePolicy(pol, byUid, targetUid);
  if (pv.error) throw new HttpsError(pv.error[0], pv.error[1], pv.error[2]);      // details: the structured reason, when there is one

  // The op is created and the profile tombstoned in ONE transaction that re-reads
  // the target, so the account can't change state (approved, removed, made the
  // last admin) between the checks above and the removal taking effect. The saga's
  // first phase re-applies the same tombstone (idempotent) and disables Auth.
  await database.runTransaction(async (tx) => {
    const targetRef = database.doc(`users/${targetUid}`);
    const [ts, os] = await Promise.all([tx.get(targetRef), tx.get(opRef)]);
    if (os.exists) return;                                    // a concurrent request created it: resume below
    const now = ts.exists ? ts.data() : null;
    const again = validateTarget({ target: now, activeAdminCount: admins });
    if (again.error) throw new HttpsError(again.error[0], again.error[1]);
    if (again.alreadyRemoved) throw new HttpsError("failed-precondition", "This account has already been removed.");
    const changed = staleIssue(now, expectedStatus) || (now.status !== target.status || now.role !== target.role
      ? "This account changed while you were deciding. Refresh and try again." : null);
    if (changed) throw new HttpsError("failed-precondition", changed);
    tx.set(targetRef, buildTombstonePatch(callerUid), { merge: true });
    tx.create(opRef, {
      type: "user_removal", targetUid, targetName: now.name || "", requestedBy: callerUid,
      policy: pol, resolvedTargetName: pv.resolvedTargetName, phase: "validating",
      createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
    });
  });
  const phase = await run();
  return { ok: true, opId: opRef.id, phase, ...(await fallbackOf(opRef)) };
}
// The refusal text when the account is no longer in the state the admin confirmed.
function staleIssue(target, expectedStatus) {
  if (expectedStatus == null || !target || target.status === expectedStatus) return null;
  if (target.status === "approved") return "Another admin has already approved this person. Refresh to see their account.";
  return "This account changed while you were deciding. Refresh and try again.";
}
// When the reassignment target could no longer take the work (before the move, or
// part-way through it), the rest was left unassigned — reported, with how many
// tasks went where, so the admin knows whether only part was reassigned.
async function fallbackOf(opRef) {
  const op = (await opRef.get()).data() || {};
  const summary = reassignmentSummary(op);
  return {
    ...(op.reassignFallback ? { reassignFallback: op.reassignFallback } : {}),
    ...(summary ? { reassignment: summary } : {}),
  };
}

exports.removeUser = onCall({ memory: "256MiB", timeoutSeconds: 120 }, async (req) => {
  if (!req.auth) throw new HttpsError("unauthenticated", "Please sign in and try again.");
  const targetUid = String((req.data && req.data.targetUid) || "");
  const policy = (req.data && req.data.policy) || null;
  const expectedStatus = (req.data && req.data.expectedStatus) || null;
  const resumeOnly = !!(req.data && req.data.resumeOnly === true);
  try {
    return await removeUserCore({ database: db, callerUid: req.auth.uid, targetUid, policy, expectedStatus, resumeOnly });
  } catch (e) {
    if (e instanceof HttpsError) throw e;
    logger.error("removeUser failed", { targetUid, message: String((e && e.message) || e).slice(0, 300) });
    throw new HttpsError("internal", "Couldn't remove the user. The error has been logged.");
  }
});

exports.removeUserCore = removeUserCore; // for tests
exports.disableAuthUser = disableAuthUser;
