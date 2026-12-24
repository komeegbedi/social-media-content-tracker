/* Category editor save planning (AC-02: concurrent category edits). Pure — no Firebase.
   Run: node --test src/academyCategoryEdit.test.js */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  planCategoryEdit, changedCategoryFields, storedCategoryText, categoryTextOf,
  baselineAfterSave, baselineAfterSubmittedSave, reconcileCategoryForm, resolveCategoryConflict,
} from "./academyCategoryEdit.js";

const REC = { name: "Lighting", description: "All about light", short: "Light", hidden: false, order: 2, cover: { path: "academy/catCovers/a.png" }, courseOrder: ["c1"] };
const base = categoryTextOf(REC);

test("only the changed field is planned; untouched fields are never written", () => {
  const p = planCategoryEdit(REC, base, { ...base, description: "New text" });
  assert.deepEqual(p, { ok: true, update: { description: "New text" }, current: base });
});

test("two editors changing different fields: both changes are kept", () => {
  // editor B renamed the category after editor A opened it
  const server = { ...REC, name: "Lighting basics" };
  const p = planCategoryEdit(server, base, { ...base, description: "From A" });
  assert.equal(p.ok, true);
  assert.deepEqual(p.update, { description: "From A" }, "A's save carries only A's field, B's rename survives");
});

test("two editors changing the same field: a conflict, nothing written, both values reported", () => {
  const server = { ...REC, name: "Lighting by B" };
  const p = planCategoryEdit(server, base, { ...base, name: "Lighting by A", description: "also A" });
  assert.equal(p.ok, false);
  assert.equal(p.reason, "conflict");
  assert.deepEqual(p.conflicts, [{ key: "name", mine: "Lighting by A", theirs: "Lighting by B" }]);
  assert.equal(p.update, undefined, "no partial write alongside a conflict");
});

test("the server already holds the admin's value: no conflict and no write", () => {
  const server = { ...REC, name: "Same" };
  assert.deepEqual(planCategoryEdit(server, base, { ...base, name: " Same " }), { ok: true, noop: true, current: { ...base, name: "Same" } });
});

test("artwork, visibility, ordering or the deletion lock changing meanwhile is neither a conflict nor written", () => {
  const server = { ...REC, cover: { path: "academy/catCovers/b.png" }, hidden: true, order: 5, courseOrder: ["c2", "c1"], deleting: { by: "x" } };
  const p = planCategoryEdit(server, base, { ...base, name: "Renamed" });
  assert.deepEqual(p.update, { name: "Renamed" });
});

test("a deleted category is reported, never re-created", () => {
  assert.deepEqual(planCategoryEdit(null, base, { ...base, name: "x" }), { ok: false, reason: "gone" });
});

test("legacy records without description or short read as empty and compare as stored", () => {
  const legacy = { name: "Photography" };
  const b = categoryTextOf(legacy);
  assert.deepEqual(b, { name: "Photography", description: "", short: "" });
  assert.deepEqual(changedCategoryFields(b, b), []);
  assert.deepEqual(planCategoryEdit(legacy, b, { ...b, short: " Photo " }).update, { short: "Photo" });
});

test("stored normalisation: trimmed name, empty name → 'Untitled category', limits", () => {
  assert.equal(storedCategoryText("name", "  "), "Untitled category");
  assert.equal(storedCategoryText("name", "x".repeat(70)).length, 60);
  assert.equal(storedCategoryText("short", "  ab  "), "ab");
  assert.equal(storedCategoryText("description", " keep spaces "), " keep spaces ");
  // clearing the name is an edit to "Untitled category", not a no-op
  assert.deepEqual(planCategoryEdit(REC, base, { ...base, name: "" }).update, { name: "Untitled category" });
  // and once stored, the cleared form is not dirty any more
  assert.deepEqual(changedCategoryFields({ ...base, name: "Untitled category" }, { ...base, name: "" }), []);
});

test("after a save, the baseline holds what was sent; remote changes are adopted only for clean fields", () => {
  const sent = { ...base, description: "New" };
  const nb = baselineAfterSave(base, sent);
  assert.deepEqual(nb, { ...base, description: "New" });
  // another admin then renames, while this admin is typing a new short name
  const form = { ...sent, short: "Lt" };
  const r = reconcileCategoryForm(nb, form, { ...REC, name: "Renamed by B", description: "New" });
  assert.deepEqual(r.form, { ...form, name: "Renamed by B" });
  assert.deepEqual(r.base, { ...nb, name: "Renamed by B" });
  // a dirty field is never overwritten by the remote value
  const r2 = reconcileCategoryForm(nb, { ...sent, name: "Mine" }, { ...REC, name: "Theirs", description: "New" });
  assert.equal(r2, null);
  assert.equal(reconcileCategoryForm(nb, sent, { ...REC, description: "New" }), null, "nothing new");
});

test("a save that ran while another admin's description was reconciled: only the submitted field advances", () => {
  const base0 = { ...base };
  const sent = { ...base0, name: "Lighting 101" };
  // during the save the listener adopted B's description into the baseline (and the form)
  const during = { ...base0, description: "Light and shadow" };
  const nb = baselineAfterSubmittedSave(during, base0, sent);
  assert.deepEqual(nb, { ...base0, name: "Lighting 101", description: "Light and shadow" });
  // the previous helper, given the moved baseline, would put the obsolete description back
  assert.equal(baselineAfterSave(during, sent).description, base0.description, "the reported defect, for the record");
  // so a SECOND remote description update is still adopted into the untouched field
  const form = { ...sent, description: "Light and shadow" };
  const r = reconcileCategoryForm(nb, form, { ...REC, name: "Lighting 101", description: "v2" });
  assert.equal(r.form.description, "v2");
  // and the next name save plans no description conflict
  const p = planCategoryEdit({ ...REC, name: "Lighting 101", description: "v2" }, r.base, { ...r.form, name: "Lighting 102" });
  assert.deepEqual(p.update, { name: "Lighting 102" });
  // baselineAfterSave is the no-concurrency case of the same rule
  assert.deepEqual(baselineAfterSave(base0, sent), baselineAfterSubmittedSave(base0, base0, sent));
});

test("while a save runs its submitted fields can be left out of reconciliation; afterwards the pre-save value is not 'newer'", () => {
  // A reverted the name during the save; the record already shows the save's own value
  const form = { ...base };
  const rec = { ...REC, name: "Lighting 101", description: "B's text" };
  const r = reconcileCategoryForm(base, form, rec, { fields: ["description", "short"] });
  assert.equal(r.form.name, "Lighting", "the revert is not overwritten by the save's own snapshot");
  assert.equal(r.form.description, "B's text", "other fields still follow");
  // after success: base holds the saved name; the record not caught up yet still shows the old one
  const after = { ...base, name: "Lighting 101" };
  const clean = { ...after };
  assert.equal(reconcileCategoryForm(after, clean, REC, { fields: ["name"], stale: { name: "Lighting" } }), null);
  // …but a genuinely newer name someone wrote after the commit is adopted
  const r2 = reconcileCategoryForm(after, clean, { ...REC, name: "Lighting by Al" }, { fields: ["name"], stale: { name: "Lighting" } });
  assert.equal(r2.form.name, "Lighting by Al");
  assert.equal(r2.base.name, "Lighting by Al");
  // a field still being typed is never overwritten
  assert.equal(reconcileCategoryForm(after, { ...after, name: "Lighting 102" }, { ...REC, name: "Lighting by Al" }, { fields: ["name"], stale: { name: "Lighting" } }), null);
});

test("resolving a conflict: 'theirs' adopts their value; 'mine' re-bases so the next plan writes mine", () => {
  const form = { ...base, name: "Mine" };
  const conflicts = [{ key: "name", mine: "Mine", theirs: "Theirs" }];
  const t = resolveCategoryConflict(base, form, conflicts, "theirs");
  assert.equal(t.form.name, "Theirs"); assert.equal(t.base.name, "Theirs");
  assert.deepEqual(changedCategoryFields(t.base, t.form), []);
  const m = resolveCategoryConflict(base, form, conflicts, "mine");
  assert.equal(m.form.name, "Mine"); assert.equal(m.base.name, "Theirs");
  assert.deepEqual(planCategoryEdit({ ...REC, name: "Theirs" }, m.base, m.form).update, { name: "Mine" });
  // …but if they changed it AGAIN meanwhile, that is a new conflict, never a silent overwrite
  assert.equal(planCategoryEdit({ ...REC, name: "Theirs v2" }, m.base, m.form).reason, "conflict");
});

/* SOURCE GUARD: the editor (CategoryWorkspace, which imports Firebase) is wired to the
   planner — its decisions are tested above, against the rules in
   test/academy-category-edit.test.js and rendered in academyCategoryConcurrency.ui.test.jsx. */
test("the category editor saves through the transactional planner, never a whole-form write", async () => {
  const { readFileSync } = await import("node:fs");
  const ws = readFileSync(new URL("./AcademyWorkspace.jsx", import.meta.url), "utf8");
  const data = readFileSync(new URL("./academyData.js", import.meta.url), "utf8");
  const editor = ws.slice(ws.indexOf("export function CategoryWorkspace("), ws.indexOf("function CatSaveStatus("));
  assert.match(editor, /const base0 = \{ \.\.\.baseRef\.current \}, sent = \{ \.\.\.fRef\.current \};/, "the save's baseline and values are snapshots taken before awaiting");
  assert.match(editor, /await saveCategoryText\(me, cid, \{ base: base0, values: sent \}\)/);
  assert.match(editor, /baselineAfterSubmittedSave\(baseRef\.current, base0, sent\)/, "only the submitted fields advance");
  assert.doesNotMatch(editor, /updateCategory\(me, cid, \{ name:/, "no whole-form text write");
  assert.match(editor, /const run = saving\.current\.then\(\(\) => persistOnce\(\)\);/, "saves run one at a time");
  const save = data.slice(data.indexOf("export const saveCategoryText"), data.indexOf("export async function createCategoryDraft"));
  assert.match(save, /runTransaction\(db, async \(tx\) => \{/);
  assert.match(save, /planCategoryEdit\(snap\.exists\(\) \? snap\.data\(\) : null, base, values\)/);
  assert.match(save, /tx\.update\(ref, \{ \.\.\.plan\.update, \.\.\.stamp\(me\) \}\)/);
});
