/* Category editor save planning — pure, framework-free (Node-tested in
   academyCategoryEdit.test.js; driven against the real rules in
   test/academy-category-edit.test.js).

   The category editor (CategoryWorkspace) edits three text fields. Other admins can
   change the same category meanwhile (its text, cover, visibility, ordering) and the
   server can lock it for deletion. Saving must not write the editor's whole form back:
   a field the admin didn't touch would silently undo someone else's newer value.

   So a save is planned against the CURRENT document, inside a transaction
   (saveCategoryText in academyData.js):
     • only the text fields the admin changed (form vs baseline) are written;
     • a changed field that someone else ALSO changed since the baseline is a conflict,
       reported back (Use theirs / Keep mine and save), and nothing is written;
     • a field the server already holds with the admin's value needs no write;
     • the cover, visibility, ordering and deletion lock are never written here;
     • a deleted category is reported ("gone"), never re-created.
   Values compare as they are STORED (name trimmed, empty → "Untitled category"; short
   name trimmed; description as typed), so display differences never count as edits,
   and legacy records without description/short read as empty. */

export const CATEGORY_TEXT_FIELDS = ["name", "description", "short"];
export const CATEGORY_FIELD_LABELS = { name: "name", description: "short description", short: "short name" };

// The value the category record stores for a form value (mirrors validCategoryRecord's limits).
export function storedCategoryText(key, v) {
  const s = String(v ?? "");
  if (key === "name") return s.trim().slice(0, 60) || "Untitled category";
  if (key === "short") return s.trim().slice(0, 30);
  return s.slice(0, 300);
}
export const sameCategoryText = (key, a, b) => storedCategoryText(key, a) === storedCategoryText(key, b);

// The editable text of a record (or of a new category's form): strings, never undefined.
export function categoryTextOf(rec) {
  const r = rec || {};
  return { name: String(r.name ?? ""), description: String(r.description ?? ""), short: String(r.short ?? "") };
}

// The text fields the admin changed (form vs the baseline it was edited from).
export function changedCategoryFields(base, form) {
  return CATEGORY_TEXT_FIELDS.filter((k) => !sameCategoryText(k, form?.[k], base?.[k]));
}

/* Plan a save.
     current  the category document as read now (inside the transaction), or null
     base     categoryTextOf(the record) the editor's form was last reconciled with
     form     the editor's values
   Returns one of:
     { ok:false, reason:"gone" }
     { ok:false, reason:"conflict", conflicts:[{ key, mine, theirs }], current }
     { ok:true, noop:true, current }
     { ok:true, update, current }   — update holds ONLY the stored values to write */
export function planCategoryEdit(current, base, form) {
  if (!current) return { ok: false, reason: "gone" };
  const cur = categoryTextOf(current);
  const conflicts = [];
  const update = {};
  for (const k of changedCategoryFields(base, form)) {
    if (sameCategoryText(k, cur[k], form[k])) continue;                 // already holds the admin's value
    if (!sameCategoryText(k, cur[k], base[k])) { conflicts.push({ key: k, mine: form[k], theirs: cur[k] }); continue; }
    update[k] = storedCategoryText(k, form[k]);
  }
  if (conflicts.length) return { ok: false, reason: "conflict", conflicts, current: cur };
  if (!Object.keys(update).length) return { ok: true, noop: true, current: cur };
  return { ok: true, update, current: cur };
}

/* After a successful save: the new baseline. Every field the admin had changed now holds
   their stored value on the server; the others keep their baseline (remote changes to
   them are adopted separately, by reconcileCategoryForm). */
export function baselineAfterSave(base, sentForm) {
  return baselineAfterSubmittedSave(base, base, sentForm);
}

/* The same, for a save that ran while the editor kept going. A save takes snapshots of the
   baseline it was planned from (base0) and of what it submitted (sent) BEFORE it is
   awaited; meanwhile the baseline can move (another admin's change to a field this save
   didn't submit is reconciled into it). On success only the fields this save submitted
   advance, to the value now stored; every other field keeps the current baseline, so a
   remote value reconciled during the save is never put back to its obsolete one. */
export function baselineAfterSubmittedSave(currentBase, base0, sent) {
  const next = { ...currentBase };
  for (const k of changedCategoryFields(base0, sent)) next[k] = storedCategoryText(k, sent[k]);
  return next;
}

/* A newer record arrived from the server while the editor is open. Fields the admin
   hasn't changed follow the server (form and baseline); fields they have changed keep
   their text and baseline, so a later save detects a real conflict instead of hiding it.
   Returns null when nothing needs to change.
   Options, for a save in flight (CategoryWorkspace):
     fields  only these fields are considered (default: all). While a save runs, the
             fields it submitted are left out: the record may already show that save's
             own value, which must not overwrite text the admin typed (or reverted) since.
     stale   { field: value } a record value to ignore for that field. Once the save
             returns, its submitted fields are reconsidered; the record can still show
             the value from before the save (the listener hasn't caught up), which is
             not a newer change. */
export function reconcileCategoryForm(base, form, rec, { fields = CATEGORY_TEXT_FIELDS, stale = null } = {}) {
  const cur = categoryTextOf(rec);
  let nextBase = null, nextForm = null;
  for (const k of fields) {
    const dirty = !sameCategoryText(k, form[k], base[k]);
    if (dirty || sameCategoryText(k, cur[k], base[k])) continue;
    if (stale && k in stale && sameCategoryText(k, cur[k], stale[k])) continue;
    nextBase = nextBase || { ...base }; nextForm = nextForm || { ...form };
    nextBase[k] = cur[k]; nextForm[k] = cur[k];
  }
  return nextBase ? { base: nextBase, form: nextForm } : null;
}

/* Resolving a conflict.
     theirs  — the conflicting fields take the server's value (form and baseline);
     mine    — the baseline moves to the server's value, so the next save writes the
               admin's text; if the server changes again first, that is a new conflict. */
export function resolveCategoryConflict(base, form, conflicts, choice) {
  const nextBase = { ...base }, nextForm = { ...form };
  for (const c of conflicts || []) {
    nextBase[c.key] = String(c.theirs ?? "");
    if (choice === "theirs") nextForm[c.key] = String(c.theirs ?? "");
  }
  return { base: nextBase, form: nextForm };
}
