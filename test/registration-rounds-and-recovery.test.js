/* Registration decisions are tied to one application round; unfinished removals and
   blocks are visible and can be finished by any admin. Firestore-bound (emulator),
   synthetic accounts only.

   Rounds: an approval, reconsideration or rejection meant for round N is refused once
   the person has been rejected and applied again (round N+1); same-round decisions,
   legacy profiles (no round = 1), retries and concurrent decisions behave.

   Recovery: a block (or removal) that fails part-way — Auth disabling, token
   clean-up, task detachment or the completion record — leaves the profile marked
   (removalState) so Admin → People lists it, and "Finish removal" (removeUser with
   resumeOnly) completes it from where it stopped. The decision maker is kept; who
   resumed it is recorded separately; no audit event is duplicated or claims more
   than happened.

     npm run test:emulator                         (throwaway emulator) */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.GCLOUD_PROJECT = "demo-registration-recovery";
process.env.FIRESTORE_EMULATOR_HOST ||= "127.0.0.1:8080";
process.env.FUNCTIONS_EMULATOR = "true";
delete process.env.REGISTRATION_REAPPLY_COOLDOWN_DAYS;

const { assertThrowawayProject } = await import("./emulatorGuard.js");
assertThrowawayProject(process.env.GCLOUD_PROJECT);
const { db } = await import("../functions/lib.js");
const reg = await import("../functions/registration.js");
const { removeUserCore } = await import("../functions/removeUser.js");
// The client's own logic, used exactly as the app uses it.
const { planUserSave, userForm } = await import("../src/userEdit.js");
const { applicationRoundOf, unfinishedRemovalOf, makeRegistrationActions } = await import("../src/registration.js");

const DAY = 24 * 60 * 60 * 1000;
const user = (id) => db.collection("users").doc(id);
const get = (path) => db.doc(path).get().then((s) => (s.exists ? s.data() : null));
const auditIds = async (uid) => (await db.collection("auditEvents").where("targetUid", "==", uid).get()).docs.map((d) => d.id).sort();
const code = (e) => e && e.code;

async function clearCol(path) {
  const snap = await db.collection(path).get();
  await Promise.all(snap.docs.map((d) => d.ref.delete()));
}
beforeEach(async () => {
  for (const c of ["users", "adminOps", "auditEvents", "tasks"]) await clearCol(c);
  for (const id of ["p1", "t1"]) { const s = await user(id).collection("fcmTokens").get(); await Promise.all(s.docs.map((d) => d.ref.delete())); }
  await user("admin1").set({ role: "admin", status: "approved", name: "Ada Admin" });
  await user("admin2").set({ role: "admin", status: "approved", name: "Al Admin" });
  await user("m1").set({ role: "member", status: "approved", name: "Mel Member" });
  await user("p1").set({ role: "member", status: "pending", name: "Pat Pending", email: "pat@example.test", skills: [], location: [] });
});

/* ---------------------------------------------------------------- rounds ---- */

// The user editor as opened: its form baseline and the application round it captured.
async function openEditor(uid) {
  const p = await get(`users/${uid}`);
  return { baseline: userForm(p), round: applicationRoundOf(p) };
}
// App.saveUserProfile's approval transaction, with the real planner.
async function approveFrom(uid, opened) {
  return db.runTransaction(async (tx) => {
    const s = await tx.get(user(uid));
    const plan = planUserSave({ current: s.exists ? s.data() : null, baseline: opened.baseline, payload: { ...opened.baseline, skills: ["shoot"], location: ["479"] },
      approve: true, expectedRound: opened.round });
    if (!plan.ok) return plan;
    tx.update(user(uid), { ...plan.patch, status: "approved" });
    return { ok: true };
  });
}
const rejectAs = (callerUid, uid, expectedRound) => reg.rejectRegistrationCore({ database: db, callerUid, data: { targetUid: uid, expectedRound } });
const reconsiderAs = (callerUid, uid, expectedRound) => reg.reconsiderRegistrationCore({ database: db, callerUid, data: { targetUid: uid, expectedRound } });
const reapply = (uid) => reg.requestRegistrationReviewCore({ database: db, uid, now: () => Date.now() + 8 * DAY });

test("an approval opened in round 1 can't approve the person after they were rejected and applied again", async () => {
  const opened = await openEditor("p1");                     // admin 1 opens the editor (round 1)
  assert.equal(opened.round, 1);
  await rejectAs("admin2", "p1", 1);                         // meanwhile, in another session
  await reapply("p1");
  assert.equal((await get("users/p1")).applicationRound, 2);
  const stale = await approveFrom("p1", opened);
  assert.equal(stale.ok, false);
  assert.equal(stale.code, "stale-round");
  assert.match(stale.message, /asked for another review/);
  const p = await get("users/p1");
  assert.equal(p.status, "pending");                          // nothing was written
  assert.deepEqual(p.skills, []);
  // Reopening shows round 2, and approving that round works.
  const fresh = await openEditor("p1");
  assert.equal(fresh.round, 2);
  assert.deepEqual(await approveFrom("p1", fresh), { ok: true });
  assert.equal((await get("users/p1")).status, "approved");
});

test("same-round approval works, including for a profile from before rounds existed", async () => {
  assert.equal((await get("users/p1")).applicationRound, undefined);   // legacy: round 1
  assert.deepEqual(await approveFrom("p1", await openEditor("p1")), { ok: true });
  assert.equal((await get("users/p1")).status, "approved");
});

test("a stale reconsideration after a later rejection is refused", async () => {
  await rejectAs("admin1", "p1", 1);
  const seen = applicationRoundOf(await get("users/p1"));     // admin 1 opens "Return to queue" (round 1)
  await reconsiderAs("admin2", "p1", 1);                      // admin 2 returns it: round 2, pending
  await rejectAs("admin2", "p1", 2);                          // ...and rejects round 2
  await assert.rejects(reconsiderAs("admin1", "p1", seen),
    (e) => code(e) === "failed-precondition" && /rejected after you opened/.test(e.message));
  const p = await get("users/p1");
  assert.equal(p.status, "rejected");
  assert.equal(p.applicationRound, 2);
  assert.equal(await get("auditEvents/registration_reconsidered_p1_3"), null);
  // A reconsideration of what admin 1 now sees (round 2) works.
  assert.equal((await reconsiderAs("admin1", "p1", 2)).round, 3);
});

test("same-round reconsideration, its retries, legacy profiles and older clients", async () => {
  await rejectAs("admin1", "p1", 1);
  assert.equal((await reconsiderAs("admin2", "p1", 1)).round, 2);
  const retry = await reconsiderAs("admin2", "p1", 1);        // the same decision again
  assert.equal(retry.alreadyPending, true);
  assert.deepEqual((await auditIds("p1")).filter((id) => id.startsWith("registration_reconsidered")), ["registration_reconsidered_p1_2"]);
  // A pending application on another round is a different application.
  await rejectAs("admin1", "p1", 2);
  await reconsiderAs("admin1", "p1", 2);                      // round 3, pending
  await assert.rejects(reconsiderAs("admin2", "p1", 1), (e) => code(e) === "failed-precondition");
  // Legacy rejected profile (no round): round 1.
  await user("lg").set({ role: "member", status: "rejected", name: "Lee Legacy" });
  assert.equal((await reconsiderAs("admin1", "lg", 1)).round, 2);
  // An older client sends no round: still allowed (status re-checked in the transaction).
  await user("lg2").set({ role: "member", status: "rejected", name: "Lou Legacy" });
  assert.equal((await reconsiderAs("admin1", "lg2", undefined)).round, 2);
  await assert.rejects(reconsiderAs("admin1", "lg2", 0), (e) => code(e) === "invalid-argument");
});

test("concurrent decisions on one round: exactly one takes effect", async () => {
  // Two admins return the same rejected application at once: one write, one audit event.
  await rejectAs("admin1", "p1", 1);
  const both = await Promise.all([reconsiderAs("admin1", "p1", 1), reconsiderAs("admin2", "p1", 1)]);
  assert.equal(both.filter((r) => r.round === 2).length, 1);
  assert.equal(both.filter((r) => r.alreadyPending).length, 1);
  assert.deepEqual((await auditIds("p1")).filter((id) => id.startsWith("registration_reconsidered")), ["registration_reconsidered_p1_2"]);
  // Approve and reject the same round at once: exactly one wins.
  const opened = await openEditor("p1");
  const [a, r] = await Promise.allSettled([approveFrom("p1", opened), rejectAs("admin2", "p1", 2)]);
  const approved = a.status === "fulfilled" && a.value.ok === true;
  const rejected = r.status === "fulfilled";
  assert.equal(approved !== rejected, true, "exactly one decision applies");
  assert.equal((await get("users/p1")).status, approved ? "approved" : "rejected");
});

test("a retried rejection is idempotent for its round and refused for a later one", async () => {
  await rejectAs("admin1", "p1", 1);
  assert.equal((await rejectAs("admin1", "p1", 1)).alreadyRejected, true);
  await reapply("p1");
  await rejectAs("admin2", "p1", 2);
  await assert.rejects(rejectAs("admin1", "p1", 1), (e) => code(e) === "failed-precondition" && /another review/.test(e.message));
  assert.deepEqual((await auditIds("p1")).filter((id) => id.startsWith("registration_rejected")), ["registration_rejected_p1_1", "registration_rejected_p1_2"]);
});

/* -------------------------------------------------------------- recovery ---- */

// Auth disabling that fails the first `failures` times (an injected Admin SDK call).
function authFailing(failures = 0) {
  const calls = [];
  return { calls, fn: async (uid) => { calls.push(uid); if (calls.length <= failures) throw Object.assign(new Error("auth backend unavailable for pat@example.test"), { code: "auth/internal-error" }); } };
}
const failOnce = (phase) => { let done = false; return { beforePhase: async (p) => { if (p === phase && !done) { done = true; throw Object.assign(new Error(`injected failure in ${p}`), { code: "unavailable" }); } } }; };
const block = (callerUid, auth, saga = {}) => reg.rejectRegistrationCore({ database: db, callerUid, data: { targetUid: "p1", mode: "block", expectedRound: 1 }, deps: { disableAuthUser: auth.fn, hooks: { saga } } });
// The app's "Finish removal" action, wired to the callable core as the signed-in admin.
// Errors reach the client the way the Functions SDK delivers them: an HttpsError's
// code prefixed "functions/", anything else as "functions/internal".
const finishAs = (callerUid, auth, hooks = {}) => makeRegistrationActions({
  call: async (name, payload) => {
    assert.equal(name, "removeUser");
    try { return await removeUserCore({ database: db, callerUid, targetUid: payload.targetUid, resumeOnly: payload.resumeOnly, deps: { disableAuthUser: auth.fn, hooks } }); }
    catch (e) { throw Object.assign(new Error(e.httpErrorCode ? e.message : "INTERNAL"), { code: `functions/${e.httpErrorCode ? e.code : "internal"}` }); }
  },
}).finishRemoval;

test("Auth disabling fails: the block is recorded, the profile is restricted and shown as unfinished, nothing claims completion; another admin finishes it from Admin → People", async () => {
  const auth = authFailing(1);
  await assert.rejects(block("admin1", auth), /auth backend/);
  const p = await get("users/p1");
  assert.equal(p.status, "removed");                          // restricted at once (the decision committed)
  assert.equal(p.disabled, true);
  assert.equal(p.removalState, "failed");
  assert.equal(p.removalFailedPhase, "validating");
  assert.deepEqual(unfinishedRemovalOf(p), { failed: true, step: "turning off their sign-in" });
  assert.deepEqual(await auditIds("p1"), ["registration_blocked_p1_1", "remove_p1_incomplete_validating"]);
  const decision = await get("auditEvents/registration_blocked_p1_1");
  assert.equal(decision.authAccountDisabled, undefined);
  assert.equal(decision.profileRestricted, true);
  const incomplete = await get("auditEvents/remove_p1_incomplete_validating");
  assert.equal(incomplete.type, "user_removal_incomplete");
  assert.equal(incomplete.errorCode, "auth/internal-error");
  assert.equal(incomplete.requestedBy, "admin1");
  assert.equal(JSON.stringify(incomplete).includes("pat@example.test"), false);   // no error message (could carry data)
  const op = await get("adminOps/remove_p1");
  assert.equal(op.authDisabledAt, undefined);                 // never claimed

  // Later, after a reload, a different admin finishes it from the list.
  await finishAs("admin2", auth)({ id: "p1" });
  const after = await get("users/p1");
  assert.equal(after.removalState, "done");
  assert.equal(after.removedBy, "admin1");                    // the decision maker is kept
  assert.equal(unfinishedRemovalOf(after), null);
  const done = await get("auditEvents/remove_p1");
  assert.equal(done.removedBy, "admin1");
  assert.equal(done.completedBy, "admin2");
  assert.equal(done.authAccountDisabled, true);
  assert.equal(done.reason, "registration_blocked");
  const opDone = await get("adminOps/remove_p1");
  assert.equal(opDone.phase, "done");
  assert.equal(opDone.requestedBy, "admin1");
  assert.deepEqual(opDone.resumedBy, ["admin2"]);
  assert.ok(opDone.authDisabledAt);
  assert.deepEqual(await auditIds("p1"), ["registration_blocked_p1_1", "remove_p1", "remove_p1_incomplete_validating"]);

  // Finishing again, or retrying the block: nothing more happens.
  await finishAs("admin1", auth)({ id: "p1" });
  await block("admin1", auth);
  assert.equal(auth.calls.length, 2);                         // one failed attempt, one success
  assert.equal((await auditIds("p1")).length, 3);
});

test("token clean-up fails after Auth was disabled: resuming doesn't disable Auth again", async () => {
  await user("p1").collection("fcmTokens").doc("tokA").set({ ua: "chrome" });
  const auth = authFailing(0);
  await assert.rejects(block("admin1", auth, failOnce("disabled")), /injected failure in disabled/);
  const op = await get("adminOps/remove_p1");
  assert.equal(op.phase, "disabled");
  assert.ok(op.authDisabledAt);                               // confirmed only after it succeeded
  assert.equal((await get("users/p1")).removalFailedPhase, "disabled");
  assert.equal(await get("auditEvents/remove_p1"), null);
  await finishAs("admin1", auth)({ id: "p1" });
  assert.equal(auth.calls.length, 1);                         // completed work isn't repeated
  assert.equal((await user("p1").collection("fcmTokens").get()).size, 0);
  assert.equal((await get("users/p1")).removalState, "done");
  assert.deepEqual(await auditIds("p1"), ["registration_blocked_p1_1", "remove_p1", "remove_p1_incomplete_disabled"]);
});

test("task detachment fails during a team removal: finishing releases the open task and keeps Posted history", async () => {
  await user("t1").set({ role: "member", status: "approved", name: "Tom Target", skills: ["shoot"], location: ["479"] });
  await db.collection("tasks").doc("open").set({ title: "Open", status: "In Progress", owner: "Tom Target", ownerUid: "t1", assigneeUids: ["t1"], support: [] });
  await db.collection("tasks").doc("posted").set({ title: "Done", status: "Posted", owner: "Tom Target", ownerUid: "t1", assigneeUids: ["t1"], support: [] });
  const auth = authFailing(0);
  await assert.rejects(removeUserCore({ database: db, callerUid: "admin1", targetUid: "t1", expectedStatus: "approved", deps: { disableAuthUser: auth.fn, hooks: failOnce("tokens_cleared") } }), /injected/);
  assert.equal((await get("users/t1")).removalFailedPhase, "tokens_cleared");
  assert.deepEqual((await get("tasks/open")).assigneeUids, ["t1"]);       // not yet released
  await finishAs("admin2", auth)({ id: "t1" });
  assert.deepEqual((await get("tasks/open")).assigneeUids, []);
  assert.equal((await get("tasks/open")).owner, "Pending");
  assert.deepEqual((await get("tasks/posted")).assigneeUids, ["t1"]);     // history kept
  const done = await get("auditEvents/remove_t1");
  assert.equal(done.removedBy, "admin1");
  assert.equal(done.completedBy, "admin2");
  assert.equal(done.reason, "team_removal");
  assert.equal(auth.calls.length, 1);
});

test("the completion record fails to write: nothing claims completion until a retry writes it once", async () => {
  const auth = authFailing(0);
  await assert.rejects(block("admin1", auth, failOnce("tasks_detached")), /injected/);
  assert.equal(await get("auditEvents/remove_p1"), null);
  assert.equal((await get("adminOps/remove_p1")).phase, "tasks_detached");
  assert.equal(unfinishedRemovalOf(await get("users/p1")).step, "writing the removal record");
  // Two finish attempts at once (two admins, or a double click): one completion record.
  // The second either finds the removal done, or is told another admin is finishing
  // it (test/removal-concurrency.test.js covers each interleaving deterministically).
  const both = await Promise.allSettled([finishAs("admin1", auth)({ id: "p1" }), finishAs("admin2", auth)({ id: "p1" })]);
  assert.ok(both.some((r) => r.status === "fulfilled"));
  for (const r of both) if (r.status === "rejected") assert.match(r.reason.message, /Another admin is finishing this removal/);
  assert.deepEqual(await auditIds("p1"), ["registration_blocked_p1_1", "remove_p1", "remove_p1_incomplete_tasks_detached"]);
  assert.equal((await get("auditEvents/remove_p1")).removedBy, "admin1");
  assert.equal((await get("adminOps/remove_p1")).phase, "done");
});

test("a crash between steps (no failure recorded) still shows as unfinished and can be finished", async () => {
  const auth = authFailing(0);
  // The process dies after the decision committed but before the saga ran: simulate by
  // committing the decision with a saga that stops at once and leaves no failure record.
  await assert.rejects(block("admin1", auth, { beforePhase: async () => { throw Object.assign(new Error("worker stopped"), { code: "cancelled" }); } }), /worker stopped/);
  await user("p1").update({ removalState: "in_progress", removalFailedPhase: null });   // as if the failure write was lost
  assert.deepEqual(unfinishedRemovalOf(await get("users/p1")), { failed: false, step: "" });
  await finishAs("admin2", auth)({ id: "p1" });
  assert.equal((await get("users/p1")).removalState, "done");
  assert.equal((await get("auditEvents/remove_p1")).completedBy, "admin2");
});

test("Finish removal never starts a new removal, and only an active admin may use it", async () => {
  const auth = authFailing(0);
  await assert.rejects(finishAs("admin1", auth)({ id: "m1" }), /no unfinished removal/);
  assert.equal((await get("users/m1")).status, "approved");
  assert.equal(await get("adminOps/remove_m1"), null);
  assert.deepEqual(auth.calls, []);
  await assert.rejects(block("admin1", authFailing(1)), /auth backend/);
  await assert.rejects(removeUserCore({ database: db, callerUid: "m1", targetUid: "p1", resumeOnly: true, deps: { disableAuthUser: auth.fn } }),
    (e) => code(e) === "permission-denied");
  assert.equal((await get("adminOps/remove_p1")).phase, "validating");
});
