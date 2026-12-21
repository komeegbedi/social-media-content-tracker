/* Team-member editor (edit + approve) save planning — pure, framework-free (Node-tested
   in userEdit.test.js). Same approach as taskEdit.js.

   The editor works on a snapshot of the profile taken when it opens. Saving must not
   write that whole snapshot back: the person changes their own notification settings and
   appearance, and another admin may approve, edit or remove them meanwhile.

   So a save is planned against the CURRENT profile, inside a transaction
   (App.saveUserProfile → runTransaction):
     • only the form fields the admin actually changed are written;
     • a changed field that someone else ALSO changed since the editor opened is a
       conflict: nothing is written and the admin is told to reopen;
     • a removed or disabled account is never edited; Approve only acts on a profile that
       is still waiting for approval;
     • the result must keep the role rules: a QA reviewer carries no production attributes
       (also enforced by firestore.rules qaInvariantOk), and the last active admin can't
       lose admin access. */
import { userDepartments, QA_DEPARTMENT } from "./data.js";
import { deepEqual } from "./taskEdit.js";
import { applicationRoundOf } from "./registration.js";

export const USER_FORM_FIELDS = ["name", "role", "qa", "lead", "captions", "academyEditor", "skills", "location",
  "departments", "available", "deprioritize", "limited", "manualSchedule"];
const QA_CLEARED = { skills: [], location: [], departments: [QA_DEPARTMENT], available: false, captions: false,
  deprioritize: false, limited: false, manualSchedule: false };

// The editor's view of a profile (also how the current server profile is compared).
export function userForm(user) {
  const u = user || {};
  return {
    skills: u.skills || [], location: u.location || [], role: u.role || "member",
    deprioritize: !!u.deprioritize, limited: !!u.limited, manualSchedule: !!u.manualSchedule,
    qa: !!u.qa, captions: !!u.captions, name: u.name || "",
    departments: userDepartments(u), lead: !!u.lead,
    academyEditor: !!u.academyEditor,
    available: u.available !== false,
  };
}

// What the editor would save: the form, with the QA rule applied on the way out.
export function userPayload(form) {
  return form.qa ? { ...form, ...QA_CLEARED } : { ...form };
}

// Only the fields that differ from the form as it was opened.
export function changedUserFields(baseline, payload) {
  const patch = {};
  for (const k of USER_FORM_FIELDS) if (!deepEqual(baseline[k], payload[k])) patch[k] = payload[k];
  return patch;
}

const isActiveAdmin = (u) => u && u.role === "admin" && u.disabled !== true && u.status === "approved";

/* → { ok:true, patch } (patch may be {} = nothing to write) | { ok:false, code, message, fields? }
   `approve`: this save approves a pending profile. `activeAdmins`: active admins right now.
   `expectedRound`: the application round when the editor opened (null = not checked). An
   approval meant for that round is refused if the person has since been rejected and
   applied again, even though they are pending once more. */
export function planUserSave({ current, baseline, payload, approve = false, activeAdmins = Infinity, expectedRound = null }) {
  if (!current) return { ok: false, code: "not-found", message: "This person's account no longer exists." };
  if (current.status === "removed" || current.disabled === true)
    return { ok: false, code: "removed", message: "This person has been removed from the team, so their details can't be changed." };
  if (approve && current.status !== "pending")
    return current.status === "approved"
      ? { ok: false, code: "already", message: "Someone else has already approved this person. Reopen their details to see the current settings." }
      : { ok: false, code: "not-pending", message: "This person is no longer waiting for approval." };
  if (approve && expectedRound != null && applicationRoundOf(current) !== expectedRound)
    return { ok: false, code: "stale-round",
      message: "This application changed while you had it open: it was turned down and the person has asked for another review. Nothing was saved. Close and reopen their details to review the current application." };
  const patch = changedUserFields(baseline, payload);
  const now = userForm(current);
  const clashes = Object.keys(patch).filter((k) => !deepEqual(now[k], baseline[k]));
  if (clashes.length)
    return { ok: false, code: "conflict", fields: clashes,
      message: "Someone else changed this person's details while you were editing. Nothing was saved. Close and reopen their details to see the latest, then make your change again." };
  const merged = { ...now, ...patch };
  if (merged.qa && !deepEqual(userPayload(merged), merged))
    return { ok: false, code: "conflict", fields: ["qa"],
      message: "This person is now a QA reviewer, who can't have production skills or settings. Nothing was saved. Close and reopen their details, then try again." };
  if (isActiveAdmin(current) && merged.role !== "admin" && activeAdmins <= 1)
    return { ok: false, code: "last-admin", message: "This is the only active admin. Make someone else an admin first, then change this person's access." };
  return { ok: true, patch };
}

// A save failure in words for the editor (never a raw error).
export function userSaveErrorText(e) {
  const code = String((e && e.code) || "");
  if (["not-found", "removed", "already", "not-pending", "stale-round", "conflict", "last-admin"].includes(code) && e.message) return e.message;
  if (code.includes("permission-denied")) return "You don't have permission to change this person's details. Your changes are still here.";
  if (code.includes("unavailable") || code.includes("deadline-exceeded"))
    return "Couldn't reach the server, so nothing was saved. Your changes are still here: check your connection and try again.";
  return "Couldn't save. Your changes are still here: try again.";
}
