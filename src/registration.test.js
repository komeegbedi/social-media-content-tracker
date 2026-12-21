/* Registration lifecycle helpers (client): which screen each account state gets,
   when a rejected applicant may ask again, failures in words, and admin actions
   that THROW their failure (never swallow it) so the confirmation stays open.
   Run: npm test */
import { test } from "node:test";
import assert from "node:assert/strict";
import { accessScreenFor, reapplyState, registrationErrorText, makeRegistrationActions, removalOutcomeText, REAPPLY_COOLDOWN_DAYS } from "./registration.js";

test("each account state gets its own screen; removed and disabled never reach the board", () => {
  assert.equal(accessScreenFor({ status: "pending", role: "member" }), "pending");
  assert.equal(accessScreenFor({ status: "approved", role: "member" }), "board");
  assert.equal(accessScreenFor({ status: "pending", role: "admin" }), "board");          // admins as before
  assert.equal(accessScreenFor({ status: "rejected", role: "member" }), "rejected");     // never back in the queue on sign-in
  assert.equal(accessScreenFor({ status: "removed", role: "member", disabled: true }), "no-access");
  assert.equal(accessScreenFor({ status: "approved", role: "member", disabled: true }), "no-access");
  assert.equal(accessScreenFor({ status: "rejected", role: "member", disabled: true }), "no-access");
  assert.equal(accessScreenFor(null), "loading");
});

test("reapplication opens at the server's stored date, never before", () => {
  const at = Date.UTC(2026, 11, 27, 15, 0);
  const p = { status: "rejected", reapplyAfter: { toMillis: () => at } };
  assert.equal(reapplyState(p, at - 1).canRequest, false);
  assert.equal(reapplyState(p, at).canRequest, true);
  assert.ok(reapplyState(p, at - 1).dateText.length > 0);
  assert.equal(reapplyState({ status: "rejected", reapplyAfter: { seconds: at / 1000 } }, at).canRequest, true);
  assert.equal(reapplyState({ status: "rejected" }, at).canRequest, false);            // date not written yet
  assert.equal(REAPPLY_COOLDOWN_DAYS, 7);
});

test("failures are shown in words: the server's reason when it refused on purpose, never raw internals", () => {
  const stale = Object.assign(new Error("Another admin has already approved this person. Refresh to see their account."), { code: "functions/failed-precondition" });
  assert.match(registrationErrorText(stale, "reject"), /already approved/);
  const internal = Object.assign(new Error("FirebaseError: 13 INTERNAL at /srv/functions/registration.js:42"), { code: "functions/internal" });
  assert.equal(registrationErrorText(internal, "reject"), "Couldn't reject this application. Nothing was changed — try again.");
  assert.doesNotMatch(registrationErrorText(internal, "block"), /INTERNAL|srv|\.js/);
  const net = Object.assign(new Error("fetch failed"), { code: "functions/unavailable" });
  assert.match(registrationErrorText(net, "reapply"), /offline or the connection dropped/);
});

test("an admin action that fails THROWS its message in words (the dialog stays open); success reports once", async () => {
  const flashes = [];
  const calls = [];
  let fail = Object.assign(new Error("Another admin has already approved this person. Refresh to see their account."), { code: "functions/failed-precondition" });
  const call = async (name, payload) => { calls.push([name, payload]); if (fail) throw fail; return { data: { ok: true } }; };
  const a = makeRegistrationActions({ call, flash: (m) => flashes.push(m) });
  const user = { id: "p1", name: "Pat" };
  await assert.rejects(a.reject(user, { applicantMessage: "Hi", privateNote: "n" }), /already approved/);
  assert.deepEqual(flashes, []);
  assert.deepEqual(calls[0], ["rejectRegistration", { targetUid: "p1", mode: "reject", expectedRound: 1, applicantMessage: "Hi", privateNote: "n" }]);
  fail = Object.assign(new Error("boom stack"), { code: "functions/internal" });
  await assert.rejects(a.block(user), (e) => e.message === "Couldn't finish blocking this account. Try again — it continues from where it stopped.");
  fail = null;
  await a.reject(user);                                   // a retry succeeds
  await a.block(user);
  await a.reconsider(user);
  assert.deepEqual(flashes, ["Application rejected", "Application rejected and account blocked", "Returned to the review queue"]);
  assert.deepEqual(calls.at(-1), ["reconsiderRegistration", { targetUid: "p1", expectedRound: 1 }]);
  // The round the admin is looking at goes with the decision, so a newer application isn't decided on.
  await a.reject({ id: "p2", applicationRound: 3 });
  assert.equal(calls.at(-1)[1].expectedRound, 3);
});

test("a removal's outcome says when only part of the work was reassigned", () => {
  const qa = "QA reviewers can't take production work. Choose a production team member.";
  assert.deepEqual(removalOutcomeText({ ok: true, phase: "done" }), { text: "Removed from team", warn: false });
  assert.deepEqual(removalOutcomeText({ reassignment: { reassigned: 3, unassigned: 0, outcome: "all", toName: "Rae" } }), { text: "Removed from team", warn: false });
  const partial = removalOutcomeText({ reassignFallback: qa, reassignment: { reassigned: 2, unassigned: 1, outcome: "partial", toName: "Rae Receiver" } });
  assert.equal(partial.warn, true);
  assert.equal(partial.text, `Removed from team. Only part of their work was reassigned: 2 tasks went to Rae Receiver, and 1 task was left unassigned. ${qa}`);
  const none = removalOutcomeText({ reassignFallback: qa, reassignment: { reassigned: 0, unassigned: 2, outcome: "none" } });
  assert.equal(none.text, `Removed from team. Their tasks were left unassigned: ${qa}`);
  assert.equal(none.warn, true);
  // older server: a fallback with no counts reads as before
  assert.equal(removalOutcomeText({ reassignFallback: qa }).text, `Removed from team. Their tasks were left unassigned: ${qa}`);
  assert.match(removalOutcomeText({ reassignFallback: qa, reassignment: { reassigned: 1, unassigned: 3, toName: "Rae" } }, "Removal finished").text,
    /^Removal finished\. Only part of their work was reassigned: 1 task went to Rae, and 3 tasks were left unassigned\./);
});

test("Finish removal reports a partial reassignment as needing follow-up", async () => {
  const flashes = [];
  const qa = "QA reviewers can't take production work. Choose a production team member.";
  const call = async () => ({ data: { ok: true, phase: "done", reassignFallback: qa, reassignment: { reassigned: 1, unassigned: 1, toName: "Rae" } } });
  await makeRegistrationActions({ call, flash: (...a) => flashes.push(a) }).finishRemoval({ id: "u1" });
  assert.equal(flashes.length, 1);
  assert.equal(flashes[0][1], "err");
  assert.match(flashes[0][0], /^Removal finished\. Only part of their work was reassigned/);
  const ok = [];
  await makeRegistrationActions({ call: async () => ({ data: { ok: true, phase: "done" } }), flash: (...a) => ok.push(a) }).finishRemoval({ id: "u1" });
  assert.deepEqual(ok, [["Removal finished"]]);
});

/* RM-02: team removal feedback. The dialog shows a failure's reason itself, so the app
   must not add a second, generic error banner — it only clears "Removing…". */
test("removeWithFeedback: a failure clears the pending banner, adds no generic error and rethrows", async () => {
  const { removeWithFeedback } = await import("./registration.js");
  const log = [];
  const err = Object.assign(new Error("QA reviewers can't take production work."), { code: "functions/failed-precondition" });
  await assert.rejects(removeWithFeedback({
    call: async () => { throw err; }, payload: { targetUid: "u1" },
    showPending: (m) => log.push(["pending", m]), flash: (m, k) => log.push(["flash", m, k]), clear: () => log.push(["clear"]),
  }), (e) => e === err);
  assert.deepEqual(log, [["pending", "Removing from team…"], ["clear"]]);
});

test("removeWithFeedback: success says so once; a partial reassignment is a warning", async () => {
  const { removeWithFeedback } = await import("./registration.js");
  const run = async (data) => {
    const log = [];
    const calls = [];
    await removeWithFeedback({
      call: async (p) => { calls.push(p); return { data }; }, payload: { targetUid: "u1", policy: { mode: "reassign", reassignToUid: "u2" } },
      showPending: (m) => log.push(["pending", m]), flash: (m, k) => log.push(["flash", m, k]), clear: () => log.push(["clear"]),
    });
    return { log, calls };
  };
  const ok = await run({ done: true });
  assert.deepEqual(ok.log, [["pending", "Removing from team…"], ["flash", "Removed from team", "ok"]]);
  assert.deepEqual(ok.calls, [{ targetUid: "u1", policy: { mode: "reassign", reassignToUid: "u2" } }]);
  const partial = await run({ reassignFallback: "QA reviewers can't take production work.", reassignment: { reassigned: 2, unassigned: 1, toName: "Rae" } });
  assert.equal(partial.log.length, 2);
  assert.equal(partial.log[1][2], "err");
  assert.match(partial.log[1][1], /^Removed from team\. Only part of their work was reassigned: 2 tasks went to Rae, and 1 task was left unassigned\./);
});

/* REG-13: a blocked or removed account (Auth "user-disabled") gets an understandable
   message that gives nothing away — the same words as a wrong password or an unknown
   email, because Auth can answer "user-disabled" even for a wrong password. */
test("signInErrorText: a disabled account can't be told apart from wrong details, and the words say what to do", async () => {
  const { signInErrorText, SIGN_IN_REFUSED_TEXT } = await import("./registration.js");
  const t = signInErrorText({ code: "auth/user-disabled", message: "Firebase: Error (auth/user-disabled)." });
  assert.equal(t, "Email or password isn't right, or this account can't sign in. Check your details and try again, or contact your creative team lead.");
  assert.equal(t, SIGN_IN_REFUSED_TEXT);
  for (const code of ["auth/invalid-credential", "auth/invalid-login-credentials", "auth/wrong-password", "auth/user-not-found"])
    assert.equal(signInErrorText({ code }), t, code);
  assert.doesNotMatch(t, /block|remov|reject|disabl|Firebase|auth\//i);
  assert.notEqual(t, signInErrorText({ code: "auth/internal-error" }));
});

test("signInErrorText: the other sign-in messages are unchanged", async () => {
  const { signInErrorText } = await import("./registration.js");
  const cases = {
    "auth/email-already-in-use": "That email already has an account. Try signing in.",
    "auth/weak-password": "Password should be at least 6 characters.",
    "auth/invalid-email": "That doesn't look like a valid email.",
    "auth/too-many-requests": "Too many attempts. Please wait a moment and try again.",
    "auth/popup-closed-by-user": "Google sign-in was cancelled.",
    "auth/popup-blocked": "Your browser blocked the sign-in window. Allow pop-ups for this site, or use email sign-in.",
    "auth/missing-initial-state": "Google sign-in couldn't complete on this browser. Please tap it again, or sign in with email.",
    "auth/internal-error": "Something went wrong. Please try again.",
  };
  for (const [code, text] of Object.entries(cases)) assert.equal(signInErrorText({ code }), text, code);
  assert.equal(signInErrorText({ code: "auth/user-disabled" }, true), "Unable to connect right now. Please check your internet connection and try again.", "offline wins");
  assert.equal(signInErrorText(null), "Something went wrong. Please try again.");
});
