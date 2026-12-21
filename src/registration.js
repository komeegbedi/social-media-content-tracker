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
};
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

/* The admin's registration actions. Each calls its server callable and, on failure,
   THROWS an Error whose message is already in words (registrationErrorText) — so the
   confirmation dialog stays open, shows why and offers a retry (the server side is
   idempotent). `call(name, payload)` is the callable invoker; `flash(msg)` reports
   success. Nothing is swallowed. */
export function makeRegistrationActions({ call, flash = () => {} }) {
  const decide = async (user, mode, { applicantMessage = "", privateNote = "" } = {}) => {
    const expectedRound = Number.isInteger(user.applicationRound) && user.applicationRound >= 1 ? user.applicationRound : 1;
    try { await call("rejectRegistration", { targetUid: user.id, mode, expectedRound, applicantMessage, privateNote }); }
    catch (e) { throw new Error(registrationErrorText(e, mode)); }
    flash(mode === "block" ? "Application rejected and account blocked" : "Application rejected");
  };
  return {
    reject: (user, opts) => decide(user, "reject", opts),
    block: (user, opts) => decide(user, "block", opts),
    reconsider: async (user) => {
      try { await call("reconsiderRegistration", { targetUid: user.id }); }
      catch (e) { throw new Error(registrationErrorText(e, "reconsider")); }
      flash("Returned to the review queue");
    },
  };
}
