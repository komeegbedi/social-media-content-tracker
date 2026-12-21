/* Registration lifecycle on the client (pure; mirrors functions/registration.js).

   Account states: pending → approved | rejected | removed. A rejected applicant
   keeps their sign-in, sees the rejected-application screen and may ask for
   another review once `reapplyAfter` (set by the server) has passed; removed or
   disabled accounts have no access and can't apply again. Every decision is made
   by a callable; these helpers only decide what to SHOW. */
import { formatDateTime } from "./dateFormat.js";

/* The waiting period the UI describes before a rejection is made. The server's
   REGISTRATION_REAPPLY_COOLDOWN_DAYS is authoritative; keep this in step with it.
   After a rejection the screen always shows the server's stored date. */
export const REAPPLY_COOLDOWN_DAYS = 7;

/* The application round a profile is on (functions/registration.js roundOf). A profile
   from before rounds existed has none: it is round 1. A decision screen captures this
   when it opens and sends it with the decision, so a decision meant for round N is
   refused if the person has since been rejected and applied again (round N+1). */
export function applicationRoundOf(profile) {
  const r = profile && profile.applicationRound;
  return Number.isInteger(r) && r >= 1 ? r : 1;
}

const millis = (v) => (v && typeof v.toMillis === "function" ? v.toMillis()
  : v && typeof v.seconds === "number" ? v.seconds * 1000
  : v instanceof Date ? v.getTime() : Number.isFinite(v) ? v : null);

/* Which top-level screen a signed-in profile gets. */
export function accessScreenFor(profile) {
  if (!profile) return "loading";
  if (profile.disabled === true || profile.status === "removed") return "no-access";
  if (profile.role === "admin" || profile.status === "approved") return "board";
  if (profile.status === "rejected") return "rejected";
  return "pending";
}

/* When a rejected applicant may ask again, from the server's stored date. */
export function reapplyState(profile, now = Date.now()) {
  const after = millis(profile && profile.reapplyAfter);
  if (after == null) return { canRequest: false, after: null, dateText: "" };   // not known yet (pending server write)
  return { canRequest: now >= after, after, dateText: formatDateTime(after) };
}

const SERVER_WORDED = ["functions/failed-precondition", "functions/invalid-argument", "functions/permission-denied", "functions/not-found"];
const FALLBACK = {
  reject: "Couldn't reject this application. Nothing was changed — try again.",
  block: "Couldn't finish blocking this account. Try again — it continues from where it stopped.",
  reconsider: "Couldn't return this application to the review queue. Try again.",
  reapply: "Couldn't send your request. Please try again.",
  finish: "Couldn't finish this removal. Try again — it continues from where it stopped.",
};

/* A removal (or a registration block) that stopped part-way, from the marker the
   removal saga keeps on the tombstoned profile (functions/removalSaga.js). Admins
   see every profile, so this needs no access to the server's operation records.
   → null | { failed, step } — `step` says what was left to do, in words. */
const REMOVAL_STEPS = {
  validating: "turning off their sign-in",
  disabled: "signing their devices out of notifications",
  tokens_cleared: "releasing their open tasks",
  tasks_detached: "writing the removal record",
  audited: "finishing up",
};
export function unfinishedRemovalOf(profile) {
  if (!profile || profile.status !== "removed") return null;
  if (profile.removalState !== "in_progress" && profile.removalState !== "failed") return null;
  const failed = profile.removalState === "failed";
  return { failed, step: failed ? REMOVAL_STEPS[profile.removalFailedPhase] || "" : "" };
}
/* A failed registration action in words: the server's own message when it refused
   the request on purpose (those are written for people), else a safe generic line
   for the action. Never raw error text. */
export function registrationErrorText(e, action = "reject") {
  const code = String((e && e.code) || "");
  if (SERVER_WORDED.includes(code) && e.message) return String(e.message).slice(0, 300);
  if ((typeof navigator !== "undefined" && navigator.onLine === false) || /unavailable|deadline-exceeded|network/i.test(code))
    return "You're offline or the connection dropped. Check your connection, then try again.";
  return FALLBACK[action] || FALLBACK.reject;
}

/* What a finished removal did with the person's work, for the admin's banner.
   `data` is the removeUser result: `reassignFallback` (why the chosen person could
   no longer take the work) and `reassignment` ({ reassigned, unassigned, toName }).
   Returns { text, warn }: warn when any work was left unassigned instead of
   reassigned, so the admin knows to follow up. */
export function removalOutcomeText(data, done = "Removed from team") {
  const fallback = data && data.reassignFallback;
  if (!fallback) return { text: done, warn: false };
  const r = (data && data.reassignment) || {};
  const why = String(fallback).replace(/\.$/, "");
  const n = r.reassigned || 0;
  if (n > 0) {
    const m = r.unassigned || 0;
    const tasks = (k) => `${k} task${k === 1 ? "" : "s"}`;
    const left = m > 0 ? `${tasks(m)} ${m === 1 ? "was" : "were"} left unassigned` : "the rest were left unassigned";
    return { text: `${done}. Only part of their work was reassigned: ${tasks(n)} went to ${r.toName || "the person you chose"}, and ${left}. ${why}.`, warn: true };
  }
  return { text: `${done}. Their tasks were left unassigned: ${why}.`, warn: true };
}

/* Sign-in failures in words (Login). `isNetwork` is the caller's connectivity check.
   REG-13: an account whose sign-in has been turned off (a blocked applicant or a
   removed member — Firebase answers "user-disabled") is told, in words, that it
   can't sign in and whom to contact, instead of "Something went wrong". Auth can
   answer "user-disabled" even when the password was wrong, so this is the SAME
   message as a wrong password or an unknown email: typing someone's address never
   reveals whether that account exists or has been blocked. It never says why
   (blocked, removed, rejected); the rules and callables keep refusing such an
   account whatever the client shows. */
export const SIGN_IN_REFUSED_TEXT = "Email or password isn't right, or this account can't sign in. Check your details and try again, or contact your creative team lead.";
export function signInErrorText(e, isNetwork = false) {
  const c = (e && e.code) || "";
  if (isNetwork) return "Unable to connect right now. Please check your internet connection and try again.";
  if (c.includes("invalid-credential") || c.includes("invalid-login-credentials") || c.includes("wrong-password") || c.includes("user-not-found") || c.includes("user-disabled"))
    return SIGN_IN_REFUSED_TEXT;
  if (c.includes("email-already-in-use")) return "That email already has an account. Try signing in.";
  if (c.includes("weak-password")) return "Password should be at least 6 characters.";
  if (c.includes("invalid-email")) return "That doesn't look like a valid email.";
  if (c.includes("too-many-requests")) return "Too many attempts. Please wait a moment and try again.";
  if (c.includes("popup-closed") || c.includes("cancelled-popup")) return "Google sign-in was cancelled.";
  if (c.includes("popup-blocked")) return "Your browser blocked the sign-in window. Allow pop-ups for this site, or use email sign-in.";
  // Safari/iOS storage-partitioning: the OAuth handoff lost its state. Retrying
  // in the same tab usually clears it; email sign-in always works.
  if (c.includes("missing-initial-state") || /missing initial state/i.test((e && e.message) || ""))
    return "Google sign-in couldn't complete on this browser. Please tap it again, or sign in with email.";
  return "Something went wrong. Please try again.";
}

/* Removing a team member, with the app-level feedback (RM-02). The dialog stays open on
   a failure and shows the reason in words next to the admin's choice, so a failure only
   clears the "Removing…" banner — it never adds a second, generic error. A success says
   "Removed from team", or warns when only part of the work could be reassigned. */
export async function removeWithFeedback({ call, payload, showPending, flash, clear }) {
  showPending("Removing from team…");
  let res;
  try { res = await call(payload); }
  catch (e) { clear(); throw e; }
  const out = removalOutcomeText(res && res.data);
  flash(out.text, out.warn ? "err" : "ok");
  return res;
}

/* The admin's registration actions. Each calls its server callable and, on failure,
   THROWS an Error whose message is already in words (registrationErrorText) — so the
   confirmation dialog stays open, shows why and offers a retry (the server side is
   idempotent). `call(name, payload)` is the callable invoker; `flash(msg, tone?)` reports
   success (tone "err" when part of the work needs follow-up). Nothing is swallowed. */
export function makeRegistrationActions({ call, flash = () => {} }) {
  // `expectedRound`: the round captured when the dialog opened (else the round on `user`).
  const decide = async (user, mode, { applicantMessage = "", privateNote = "", expectedRound = applicationRoundOf(user) } = {}) => {
    try { await call("rejectRegistration", { targetUid: user.id, mode, expectedRound, applicantMessage, privateNote }); }
    catch (e) { throw new Error(registrationErrorText(e, mode)); }
    flash(mode === "block" ? "Application rejected and account blocked" : "Application rejected");
  };
  return {
    reject: (user, opts) => decide(user, "reject", opts),
    block: (user, opts) => decide(user, "block", opts),
    reconsider: async (user, { expectedRound = applicationRoundOf(user) } = {}) => {
      try { await call("reconsiderRegistration", { targetUid: user.id, expectedRound }); }
      catch (e) { throw new Error(registrationErrorText(e, "reconsider")); }
      flash("Returned to the review queue");
    },
    // Finish a removal or block that stopped part-way. resumeOnly: the server never
    // starts a new removal from this.
    finishRemoval: async (user) => {
      let res;
      try { res = await call("removeUser", { targetUid: user.id, resumeOnly: true }); }
      catch (e) { throw new Error(registrationErrorText(e, "finish")); }
      // A team removal finished here may have left part of the work unassigned.
      const out = removalOutcomeText(res && res.data, "Removal finished");
      if (out.warn) flash(out.text, "err"); else flash(out.text);
    },
  };
}
