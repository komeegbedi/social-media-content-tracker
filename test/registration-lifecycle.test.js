/* Registration lifecycle — Firestore-bound (emulator), synthetic accounts only.
   pending → rejected (sign-in kept) → review again after the cooldown → pending;
   reject and block (removal saga); admin reconsideration; stale and concurrent
   decisions; idempotent retries with exactly one audit event per decision; the
   reapplication notification (distinct, idempotent); removeUser's stale check.

     npm run test:emulator                         (throwaway emulator) */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.GCLOUD_PROJECT = "demo-registration-test";
process.env.FIRESTORE_EMULATOR_HOST ||= "127.0.0.1:8080";
process.env.FUNCTIONS_EMULATOR = "true";
delete process.env.REGISTRATION_REAPPLY_COOLDOWN_DAYS;

const { assertThrowawayProject } = await import("./emulatorGuard.js");
assertThrowawayProject(process.env.GCLOUD_PROJECT);
const { db } = await import("../functions/lib.js");
const reg = await import("../functions/registration.js");
const { removeUserCore } = await import("../functions/removeUser.js");
const { handleUserWrite } = await import("../functions/onUserWrite.js");
const lib = await import("../functions/lib.js");

const DAY = 24 * 60 * 60 * 1000;
const user = (id) => db.collection("users").doc(id);
const get = (path) => db.doc(path).get().then((s) => (s.exists ? s.data() : null));
const auditsFor = async (uid) => (await db.collection("auditEvents").where("targetUid", "==", uid).get()).docs.map((d) => ({ id: d.id, ...d.data() }));
const code = (e) => e && e.code;
const authOf = () => { const calls = []; return { fn: async (uid) => { calls.push(uid); }, calls }; };

async function clearCol(path) {
  const snap = await db.collection(path).get();
  await Promise.all(snap.docs.map((d) => d.ref.delete()));
}
beforeEach(async () => {
  for (const c of ["users", "adminOps", "auditEvents", "notifications"]) await clearCol(c);
  await user("admin1").set({ role: "admin", status: "approved", name: "Ada Admin" });
  await user("admin2").set({ role: "admin", status: "approved", name: "Al Admin" });
  await user("m1").set({ role: "member", status: "approved", name: "Mel Member" });
  await user("p1").set({ role: "member", status: "pending", name: "Pat Pending", email: "pat@example.test", skills: [], location: [] });
});

/* An admin's approval, as the client does it (src/userEdit.js planUserSave): a
   transaction that only approves a profile that is still pending. */
async function approve(uid) {
  return db.runTransaction(async (tx) => {
    const s = await tx.get(user(uid));
    if (!s.exists || s.data().status !== "pending" || s.data().disabled === true) return "not-pending";
    tx.update(user(uid), { status: "approved" });
    return "approved";
  });
}

test("reject: the profile becomes rejected (sign-in kept), privileges reset, one audit event with the private note", async () => {
  const before = Date.now();
  const r = await reg.rejectRegistrationCore({ database: db, callerUid: "admin1",
    data: { targetUid: "p1", mode: "reject", applicantMessage: "Please talk to your lead.", privateNote: "Not on the list." } });
  assert.equal(r.ok, true);
  const p = await get("users/p1");
  assert.equal(p.status, "rejected");
  assert.notEqual(p.disabled, true);                                  // Authentication stays enabled
  assert.equal(p.rejectedBy, "admin1");
  assert.ok(p.rejectedAt && typeof p.rejectedAt.toMillis === "function"); // server timestamp
  const after = p.reapplyAfter.toMillis();
  assert.ok(after >= before + 7 * DAY - 5000 && after <= Date.now() + 7 * DAY + 5000);
  assert.equal(p.rejectionMessage, "Please talk to your lead.");      // applicant-visible
  assert.equal(p.privateNote, undefined);                             // private note never on the profile
  assert.equal(p.role, "member");
  assert.equal(p.qa, false); assert.equal(p.lead, false); assert.equal(p.academyEditor, false);
  const audits = await auditsFor("p1");
  assert.equal(audits.length, 1);
  assert.equal(audits[0].id, "registration_rejected_p1_1");
  assert.equal(audits[0].type, "registration_rejected");
  assert.equal(audits[0].privateNote, "Not on the list.");
  assert.equal(audits[0].decidedBy, "admin1");
  assert.equal(audits[0].blocked, false);
  assert.equal(await get("adminOps/remove_p1"), null);                // no removal, no task detach
});

test("reject: a retry (or a second admin) is an idempotent success with no second audit event", async () => {
  await reg.rejectRegistrationCore({ database: db, callerUid: "admin1", data: { targetUid: "p1" } });
  const again = await reg.rejectRegistrationCore({ database: db, callerUid: "admin2", data: { targetUid: "p1" } });
  assert.equal(again.alreadyRejected, true);
  assert.equal((await auditsFor("p1")).length, 1);
  assert.equal((await get("users/p1")).rejectedBy, "admin1");
});

test("stale decisions are refused: a registration another admin already approved is never rejected or blocked", async () => {
  assert.equal(await approve("p1"), "approved");
  for (const mode of ["reject", "block"]) {
    await assert.rejects(reg.rejectRegistrationCore({ database: db, callerUid: "admin1", data: { targetUid: "p1", mode }, deps: { disableAuthUser: async () => { throw new Error("must not disable"); } } }),
      (e) => code(e) === "failed-precondition" && /already approved/.test(e.message));
  }
  const p = await get("users/p1");
  assert.equal(p.status, "approved");
  assert.notEqual(p.disabled, true);
  assert.equal((await auditsFor("p1")).length, 0);
  assert.equal(await get("adminOps/remove_p1"), null);
});

test("concurrent approve and reject: exactly one decision wins and the other is refused", async () => {
  for (let i = 0; i < 5; i++) {
    await user("p1").set({ role: "member", status: "pending", name: "Pat Pending" });
    await clearCol("auditEvents");
    const [a, r] = await Promise.allSettled([approve("p1"),
      reg.rejectRegistrationCore({ database: db, callerUid: "admin2", data: { targetUid: "p1" } })]);
    const p = await get("users/p1");
    const audits = await auditsFor("p1");
    if (p.status === "approved") {
      assert.equal(a.value, "approved");
      assert.equal(r.status, "rejected");
      assert.equal(audits.length, 0);
    } else {
      assert.equal(p.status, "rejected");
      assert.equal(r.status, "fulfilled");
      assert.equal(a.value, "not-pending");
      assert.equal(audits.length, 1);
    }
  }
});

test("only an active admin may decide; not on themselves; not on an admin account", async () => {
  await assert.rejects(reg.rejectRegistrationCore({ database: db, callerUid: "m1", data: { targetUid: "p1" } }), (e) => code(e) === "permission-denied");
  await user("admin2").update({ disabled: true });
  await assert.rejects(reg.rejectRegistrationCore({ database: db, callerUid: "admin2", data: { targetUid: "p1" } }), (e) => code(e) === "permission-denied");
  await assert.rejects(reg.rejectRegistrationCore({ database: db, callerUid: "admin1", data: { targetUid: "admin1" } }), (e) => code(e) === "failed-precondition");
  await user("x1").set({ role: "admin", status: "pending", name: "Odd Admin" });
  await assert.rejects(reg.rejectRegistrationCore({ database: db, callerUid: "admin1", data: { targetUid: "x1" } }), (e) => code(e) === "failed-precondition");
  await assert.rejects(reg.rejectRegistrationCore({ database: db, callerUid: "admin1", data: { targetUid: "p1", applicantMessage: "x".repeat(501) } }), (e) => code(e) === "invalid-argument");
  await assert.rejects(reg.rejectRegistrationCore({ database: db, callerUid: "admin1", data: { targetUid: "p1", mode: "delete" } }), (e) => code(e) === "invalid-argument");
  assert.equal((await get("users/p1")).status, "pending");
});

test("reject and block: still-pending check, tombstone, Auth disabled, removal + decision audits; a retry adds nothing", async () => {
  const auth = authOf();
  const r = await reg.rejectRegistrationCore({ database: db, callerUid: "admin1", data: { targetUid: "p1", mode: "block", privateNote: "Spam account." }, deps: { disableAuthUser: auth.fn } });
  assert.equal(r.blocked, true);
  assert.equal(r.phase, "done");
  assert.deepEqual(auth.calls, ["p1"]);
  const p = await get("users/p1");
  assert.equal(p.status, "removed");
  assert.equal(p.disabled, true);
  assert.equal(p.email, undefined);
  const ids = (await auditsFor("p1")).map((a) => a.id).sort();
  assert.deepEqual(ids, ["registration_blocked_p1_1", "remove_p1"]);
  const blockAudit = await get("auditEvents/registration_blocked_p1_1");
  assert.equal(blockAudit.privateNote, "Spam account.");
  // The decision record states only what its transaction committed: the decision and
  // the restricted profile. It never claims sign-in was disabled (that happens later).
  assert.equal(blockAudit.decision, "reject_and_block");
  assert.equal(blockAudit.profileRestricted, true);
  assert.equal(blockAudit.removalStatus, "started");
  assert.equal(blockAudit.authAccountDisabled, undefined);
  assert.equal(blockAudit.authAccountPreserved, undefined);
  // The completion record, written after the disable succeeded, confirms it.
  const done = await get("auditEvents/remove_p1");
  assert.equal(done.authAccountDisabled, true);
  assert.ok(done.authDisabledAt);
  assert.equal(done.reason, "registration_blocked");
  assert.equal(done.removedBy, "admin1");
  assert.equal(p.removalState, "done");
  const again = await reg.rejectRegistrationCore({ database: db, callerUid: "admin1", data: { targetUid: "p1", mode: "block" }, deps: { disableAuthUser: auth.fn } });
  assert.equal(again.ok, true);
  assert.equal((await auditsFor("p1")).length, 2);
  // A blocked account can't reapply, and isn't reconsidered.
  await assert.rejects(reg.requestRegistrationReviewCore({ database: db, uid: "p1" }), (e) => code(e) === "permission-denied");
  await assert.rejects(reg.reconsiderRegistrationCore({ database: db, callerUid: "admin1", data: { targetUid: "p1" } }), (e) => code(e) === "failed-precondition");
});

test("reject and block: a crash after the decision resumes on retry and finishes the removal", async () => {
  const auth = authOf();
  let crashed = false;
  const hooks = { saga: { afterDisable: async () => { if (!crashed) { crashed = true; throw new Error("boom after auth disable"); } } } };
  await assert.rejects(reg.rejectRegistrationCore({ database: db, callerUid: "admin1", data: { targetUid: "p1", mode: "block" }, deps: { disableAuthUser: auth.fn, hooks } }), /boom/);
  assert.equal((await get("users/p1")).status, "removed");            // the decision committed
  const r = await reg.rejectRegistrationCore({ database: db, callerUid: "admin1", data: { targetUid: "p1", mode: "block" }, deps: { disableAuthUser: auth.fn, hooks } });
  assert.equal(r.resumed, true);
  assert.equal(r.phase, "done");
  assert.equal((await get("adminOps/remove_p1")).phase, "done");
  // decision + completion, and ONE record of the interrupted step (the crash came
  // after the disable, before the phase was saved, so the step is "validating").
  const ids = (await auditsFor("p1")).map((a) => a.id).sort();
  assert.deepEqual(ids, ["registration_blocked_p1_1", "remove_p1", "remove_p1_incomplete_validating"]);
});

test("review again: refused before the cooldown, then back to pending with no privileges; history kept; duplicates ignored", async () => {
  const t0 = Date.now();
  await reg.rejectRegistrationCore({ database: db, callerUid: "admin1", data: { targetUid: "p1", applicantMessage: "Talk to your lead." } });
  await assert.rejects(reg.requestRegistrationReviewCore({ database: db, uid: "p1", now: () => t0 + 6 * DAY }),
    (e) => code(e) === "failed-precondition" && Number.isFinite(e.details && e.details.reapplyAfter));
  assert.equal((await get("users/p1")).status, "rejected");
  const r = await reg.requestRegistrationReviewCore({ database: db, uid: "p1", now: () => t0 + 7 * DAY + 60000 });
  assert.equal(r.round, 2);
  const p = await get("users/p1");
  assert.equal(p.status, "pending");
  assert.equal(p.pendingSource, "reapplication");
  assert.equal(p.applicationRound, 2);
  assert.equal(p.role, "member"); assert.equal(p.qa, false); assert.equal(p.captions, false);
  assert.equal(p.rejectionMessage, undefined);
  assert.equal(p.reapplyAfter, undefined);
  assert.ok(p.previouslyRejectedAt);
  const dup = await reg.requestRegistrationReviewCore({ database: db, uid: "p1", now: () => t0 + 8 * DAY });
  assert.equal(dup.alreadyPending, true);
  const ids = (await auditsFor("p1")).map((a) => a.id).sort();
  assert.deepEqual(ids, ["registration_reapplied_p1_2", "registration_rejected_p1_1"]);   // rejection history kept
  // A second rejection of the new application is its own audit event.
  await reg.rejectRegistrationCore({ database: db, callerUid: "admin1", data: { targetUid: "p1" } });
  assert.ok(await get("auditEvents/registration_rejected_p1_2"));
});

test("review again is only for a rejected applicant's own account", async () => {
  await assert.rejects(reg.requestRegistrationReviewCore({ database: db, uid: "m1" }), (e) => code(e) === "failed-precondition");      // approved
  assert.equal((await reg.requestRegistrationReviewCore({ database: db, uid: "p1" })).alreadyPending, true);                       // still pending
  await assert.rejects(reg.requestRegistrationReviewCore({ database: db, uid: "nobody" }), (e) => code(e) === "not-found");
});

test("concurrent duplicate review requests create one pending application and one audit event", async () => {
  const t0 = Date.now();
  await reg.rejectRegistrationCore({ database: db, callerUid: "admin1", data: { targetUid: "p1" } });
  const rs = await Promise.allSettled([1, 2, 3].map(() => reg.requestRegistrationReviewCore({ database: db, uid: "p1", now: () => t0 + 8 * DAY })));
  assert.ok(rs.every((x) => x.status === "fulfilled"));
  assert.equal(rs.filter((x) => x.value.round === 2).length, 1);
  assert.equal((await get("users/p1")).applicationRound, 2);
  assert.equal((await auditsFor("p1")).filter((a) => a.type === "registration_reapplied").length, 1);
});

test("an admin can return a rejected application to the queue before the cooldown", async () => {
  await reg.rejectRegistrationCore({ database: db, callerUid: "admin1", data: { targetUid: "p1" } });
  await assert.rejects(reg.reconsiderRegistrationCore({ database: db, callerUid: "m1", data: { targetUid: "p1" } }), (e) => code(e) === "permission-denied");
  const r = await reg.reconsiderRegistrationCore({ database: db, callerUid: "admin2", data: { targetUid: "p1" } });
  assert.equal(r.round, 2);
  const p = await get("users/p1");
  assert.equal(p.status, "pending");
  assert.equal(p.pendingSource, "reconsidered");
  assert.equal(p.reconsideredBy, "admin2");
  assert.ok(await get("auditEvents/registration_reconsidered_p1_2"));
  assert.equal((await reg.reconsiderRegistrationCore({ database: db, callerUid: "admin2", data: { targetUid: "p1" } })).alreadyPending, true);
});

test("the reapplication notifies admins once, under its own key, distinct from the first sign-up's", async () => {
  const before = { role: "member", status: "rejected", name: "Pat Pending", applicationRound: 1 };
  const after = { role: "member", status: "pending", name: "Pat Pending", applicationRound: 2, pendingSource: "reapplication" };
  await handleUserWrite({ uid: "p1", before: null, after: { role: "member", status: "pending", name: "Pat Pending" }, deps: { loadUsers: lib.loadUsers, notifyUsers: lib.notifyUsers } });
  await handleUserWrite({ uid: "p1", before, after, deps: { loadUsers: lib.loadUsers, notifyUsers: lib.notifyUsers } });
  await handleUserWrite({ uid: "p1", before, after, deps: { loadUsers: lib.loadUsers, notifyUsers: lib.notifyUsers } });   // redelivery
  const ids = (await db.collection("notifications").get()).docs.map((d) => d.id).sort();
  assert.deepEqual(ids, ["pending_p1_admin1", "pending_p1_admin2", "pending_p1_round2_admin1", "pending_p1_round2_admin2"]);
  const n = await get("notifications/pending_p1_round2_admin1");
  assert.equal(n.type, "account_pending");
  assert.equal(n.uid, "admin1");
});

test("removeUser refuses a stale request: a pending person approved meanwhile is not removed", async () => {
  assert.equal(await approve("p1"), "approved");
  const auth = authOf();
  await assert.rejects(removeUserCore({ database: db, callerUid: "admin1", targetUid: "p1", expectedStatus: "pending", deps: { disableAuthUser: auth.fn } }),
    (e) => code(e) === "failed-precondition" && /already approved/.test(e.message));
  assert.equal((await get("users/p1")).status, "approved");
  assert.deepEqual(auth.calls, []);
  assert.equal(await get("adminOps/remove_p1"), null);
  // The intended removal of the approved member still works.
  const r = await removeUserCore({ database: db, callerUid: "admin1", targetUid: "p1", expectedStatus: "approved", deps: { disableAuthUser: auth.fn } });
  assert.equal(r.phase, "done");
  assert.equal((await get("users/p1")).status, "removed");
});

test("a decision made from a page opened before the person asked for another review is refused", async () => {
  await reg.rejectRegistrationCore({ database: db, callerUid: "admin1", data: { targetUid: "p1", expectedRound: 1 } });
  await reg.requestRegistrationReviewCore({ database: db, uid: "p1", now: () => Date.now() + 8 * DAY });
  assert.equal((await get("users/p1")).applicationRound, 2);
  for (const mode of ["reject", "block"]) {
    await assert.rejects(
      reg.rejectRegistrationCore({ database: db, callerUid: "admin2", data: { targetUid: "p1", mode, expectedRound: 1 }, deps: { disableAuthUser: authOf().fn } }),
      (e) => code(e) === "failed-precondition" && /another review/.test(e.message));
  }
  const p = await get("users/p1");
  assert.equal(p.status, "pending");
  assert.notEqual(p.disabled, true);
  assert.equal(await get("adminOps/remove_p1"), null);
  await assert.rejects(reg.rejectRegistrationCore({ database: db, callerUid: "admin2", data: { targetUid: "p1", expectedRound: 0 } }), (e) => code(e) === "invalid-argument");
  // Deciding on the current round works, and records round 2.
  await reg.rejectRegistrationCore({ database: db, callerUid: "admin2", data: { targetUid: "p1", expectedRound: 2 } });
  assert.equal((await get("users/p1")).status, "rejected");
  assert.ok(await get("auditEvents/registration_rejected_p1_2"));
});
