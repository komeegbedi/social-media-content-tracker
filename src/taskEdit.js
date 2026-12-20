/* Task editor save planning — pure, framework-free (Node-tested in taskEdit.test.js).

   The editor works on a snapshot of the task taken when it opens. Saving must not write
   that whole snapshot back: other people keep working on the task meanwhile (links,
   blockers, reactions, comments, status transitions, server-side assignment changes),
   and a blind write would silently revert their work.

   So a save is planned against the CURRENT server document, inside a transaction
   (App.saveTask → runTransaction):
     • only the fields the admin actually changed in the form are written;
     • a changed field that someone else ALSO changed since the editor opened is a
       conflict, reported back to the editor (Keep mine / Use theirs), never overwritten;
     • the editor never writes workflow, activity, links, blockers, reactions, comments,
       timestamps or trash markers;
     • assignment identity (ownerUid / support[].uid / assigneeUids) is re-derived only
       when the admin changed the assignment, from the CURRENT document, so a legacy task
       without assigneeUids (owner-name fallback) or a deliberate [] is left alone. */
import { withAssigneeUids, DEFAULT_REMINDERS } from "./data.js";

// Plain fields the editor edits.
export const EDITOR_FIELDS = ["title", "type", "location", "shootDate", "postDate", "priority", "brief", "relatedEvent", "link", "reminders"];
// Assignment is edited as two groups: the owner slot and the crew list.
export const OWNER_FIELDS = ["owner", "ownerUid", "ownerSuggested"];
export const EDITOR_KEYS = [...EDITOR_FIELDS, "owner", "support"];   // conflict/changed keys

// Structural equality, independent of map key order (Firestore maps are unordered).
// undefined, null and a missing key are treated as the same "no value".
export function deepEqual(a, b) {
  if (a === b) return true;
  if (a == null || b == null) return a == null && b == null;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((x, i) => deepEqual(x, b[i]));
  }
  if (typeof a === "object" && typeof b === "object") {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) if (!deepEqual(a[k], b[k])) return false;
    return true;
  }
  return false;
}

const reminderDefaults = (defaultReminders) =>
  (defaultReminders && defaultReminders.length) ? defaultReminders : DEFAULT_REMINDERS;

/* The form's starting values for an EXISTING task (the editor's initial state and the
   save baseline). Display normalisations — the raw stored title, legacy Notes merged
   into the brief, default reminders for a task without its own — are applied the same
   way to the baseline and to the current server document, so they never count as edits. */
export function editorSnapshot(task, { defaultReminders } = {}) {
  const { _rawTitle, ...editable } = task || {};
  const base = { ...editable, title: _rawTitle ?? (task || {}).title };
  // #11 — merge legacy "Creative brief" + "Notes" into one "Brief & Notes" field.
  if (task && task.notes && !String(base.brief || "").includes(task.notes))
    base.brief = [base.brief, task.notes].filter(Boolean).join("\n\n");
  base.notes = "";
  if (!base.reminders || !base.reminders.length) base.reminders = reminderDefaults(defaultReminders);
  return base;
}

const ownerOf = (t) => ({ owner: (t && t.owner) ?? "", ownerUid: (t && t.ownerUid) ?? "", ownerSuggested: (t && t.ownerSuggested) ?? "" });
const valueOf = (t, key) => key === "owner" ? ownerOf(t) : key === "support" ? ((t && t.support) || []) : (t ? t[key] : undefined);

// The editor keys whose form value differs from the baseline (what the admin changed).
export function changedTaskFields(baseline, form) {
  return EDITOR_KEYS.filter((k) => !deepEqual(valueOf(form, k), valueOf(baseline, k)));
}

/* Plan an editor save.
     current   the task document as read now (inside the transaction), or null
     baseline  editorSnapshot(task) taken when the editor opened
     form      the editor's values
     force     keys the admin chose to keep despite a conflict ("Keep mine")
   Returns one of:
     { ok:false, reason:"gone" | "trashed" }
     { ok:false, reason:"conflict", conflicts:[{ key, mine, theirs }] }
     { ok:true, noop:true }
     { ok:true, update, unresolved }   — update holds ONLY the keys to write (no updatedAt) */
export function planTaskEdit(current, baseline, form, users = [], { force = [], defaultReminders } = {}) {
  if (!current) return { ok: false, reason: "gone" };
  if (current.deletedAt) return { ok: false, reason: "trashed" };
  const cur = editorSnapshot(current, { defaultReminders });
  // A task without its own reminders shows defaults; a change to the GLOBAL defaults while
  // the editor was open is not someone editing this task.
  if (!current.reminders || !current.reminders.length) cur.reminders = baseline.reminders;
  const changed = changedTaskFields(baseline, form);

  const conflicts = [];
  for (const k of changed) {
    const theirs = valueOf(cur, k), mine = valueOf(form, k);
    const theyChanged = !deepEqual(theirs, valueOf(baseline, k));
    if (theyChanged && !deepEqual(theirs, mine) && !force.includes(k)) conflicts.push({ key: k, mine, theirs });
  }
  if (conflicts.length) return { ok: false, reason: "conflict", conflicts };

  const update = {};
  for (const k of changed) {
    if (k === "owner" || k === "support") continue;
    if (!deepEqual(valueOf(cur, k), valueOf(form, k))) update[k] = form[k] ?? "";
  }
  // The brief now carries the legacy Notes text, so clear Notes only when the brief is written.
  if ("brief" in update && current.notes) update.notes = "";

  let unresolved = [];
  const ownerChanged = changed.includes("owner") && !deepEqual(ownerOf(cur), ownerOf(form));
  const supportChanged = changed.includes("support") && !deepEqual(valueOf(cur, "support"), valueOf(form, "support"));
  if (ownerChanged || supportChanged) {
    // Re-derive identity from the CURRENT document plus only the group(s) the admin changed.
    const merged = { ...current,
      ...(ownerChanged ? { owner: form.owner ?? "", ownerUid: form.ownerUid ?? "" } : {}),
      ...(supportChanged ? { support: form.support || [] } : {}) };
    const stamped = withAssigneeUids(merged, users);
    unresolved = stamped.unresolved;
    const t = stamped.task;
    if (ownerChanged) {
      update.owner = t.owner; update.ownerUid = t.ownerUid;
      if (!deepEqual(form.ownerSuggested, current.ownerSuggested)) update.ownerSuggested = form.ownerSuggested ?? "";
    } else if (!deepEqual(t.owner, current.owner) || !deepEqual(t.ownerUid, current.ownerUid)) {
      update.owner = t.owner; update.ownerUid = t.ownerUid;
    }
    if (supportChanged || !deepEqual(t.support, current.support || [])) update.support = t.support;
    update.assigneeUids = t.assigneeUids;
  }

  if (!Object.keys(update).length) return { ok: true, noop: true };
  return { ok: true, update, unresolved };
}

// Labels for conflict messages.
export const EDITOR_FIELD_LABELS = {
  title: "Title", type: "Type", location: "Location", shootDate: "Shoot date", postDate: "Post date",
  priority: "Priority", brief: "Brief & notes", relatedEvent: "Related event", link: "Reference link",
  reminders: "Reminders", owner: "Owner", support: "Production crew",
};

/* Apply "Use theirs" for one conflict: the form AND the baseline take the server value,
   so that field no longer counts as an edit; everything else the admin typed is kept. */
export function acceptTheirs(form, baseline, conflict) {
  const patch = conflict.key === "owner" ? conflict.theirs : { [conflict.key]: conflict.theirs };
  return { form: { ...form, ...patch }, baseline: { ...baseline, ...patch } };
}
