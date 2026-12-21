/* Concurrent Academy category edits against the REAL rules (AC-02).
   Drives the category editor's save exactly as saveCategoryText (src/academyData.js)
   runs it — planCategoryEdit inside a transaction — through the Web SDK as signed-in
   admins, alongside the other category writers (cover, hide/restore, ordering) and the
   server's deletion lock.

     npm run test:emulator   (throwaway emulator) */
import { assertThrowawayProject } from "./emulatorGuard.js";
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertSucceeds } from "@firebase/rules-unit-testing";
import { doc, setDoc, getDoc, updateDoc, deleteDoc, serverTimestamp, runTransaction, Timestamp } from "firebase/firestore";
import { planCategoryEdit, categoryTextOf, baselineAfterSave, resolveCategoryConflict } from "../src/academyCategoryEdit.js";

const PROJECT_ID = assertThrowawayProject("demo-category-edit");
let env;
const emu = (v, port) => { const [h, p] = String(process.env[v] || "").split(":"); return { host: h || "127.0.0.1", port: Number(p) || port }; };
const seed = (path, id, data) => env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), path, id), data));
const server = (fn) => env.withSecurityRulesDisabled((ctx) => fn(ctx.firestore()));
const as = (uid) => env.authenticatedContext(uid).firestore();
const read = async (id) => { let d = null; await server(async (db) => { const s = await getDoc(doc(db, "academyCategories", id)); d = s.exists() ? s.data() : null; }); return d; };
const stamp = (uid) => ({ updatedAt: serverTimestamp(), updatedBy: uid });
const T0 = Timestamp.fromMillis(1_700_000_000_000);

const USERS = { ada: { name: "Ada Admin", role: "admin", status: "approved" }, al: { name: "Al Admin", role: "admin", status: "approved" } };
const COVER_A = { path: "academy/catCovers/lighting-a.png", version: 1, contentType: "image/png", w: 300, h: 400 };
const COVER_B = { path: "academy/catCovers/lighting-b.png", version: 2, contentType: "image/png", w: 300, h: 400 };
const category = (over = {}) => ({
  name: "Lighting", short: "Light", description: "All about light", order: 1, hidden: false, cover: COVER_A, courseOrder: ["c1", "c2"],
  createdAt: T0, createdBy: "ada", updatedAt: T0, updatedBy: "ada", ...over,
});

// The editor's save, exactly as saveCategoryText runs it. `between` runs once, inside the
// first attempt after the read, to land another admin's write mid-transaction.
async function editorSave(db, uid, id, base, values, { between } = {}) {
  let attempts = 0;
  const plan = await runTransaction(db, async (tx) => {
    attempts++;
    const ref = doc(db, "academyCategories", id);
    const snap = await tx.get(ref);
    if (attempts === 1 && between) await between();
    const p = planCategoryEdit(snap.exists() ? snap.data() : null, base, values);
    if (p.ok && !p.noop) tx.update(ref, { ...p.update, ...stamp(uid) });
    return p;
  });
  return { plan, attempts };
}

before(async () => {
  env = await initializeTestEnvironment({ projectId: PROJECT_ID, firestore: { rules: readFileSync("firestore.rules", "utf8"), ...emu("FIRESTORE_EMULATOR_HOST", 8080) } });
});
after(async () => { if (env) await env.cleanup(); });
beforeEach(async () => { await env.clearFirestore(); for (const [k, u] of Object.entries(USERS)) await seed("users", k, u); });

test("two editors changing different fields: both changes are kept", async () => {
  await seed("academyCategories", "lighting", category());
  const opened = categoryTextOf(await read("lighting"));                      // both admins open the editor
  const al = await editorSave(as("al"), "al", "lighting", opened, { ...opened, name: "Lighting basics" });
  assert.deepEqual(al.plan.update, { name: "Lighting basics" });
  const ada = await editorSave(as("ada"), "ada", "lighting", opened, { ...opened, description: "Light, shadow and colour" });
  assert.deepEqual(ada.plan.update, { description: "Light, shadow and colour" });
  const c = await read("lighting");
  assert.equal(c.name, "Lighting basics", "Al's rename survives Ada's later save");
  assert.equal(c.description, "Light, shadow and colour");
  assert.equal(c.short, "Light");
  assert.equal(c.updatedBy, "ada");
});

test("two editors changing the same field: the later save is a conflict and writes nothing; Keep mine then saves", async () => {
  await seed("academyCategories", "lighting", category());
  const opened = categoryTextOf(await read("lighting"));
  await editorSave(as("al"), "al", "lighting", opened, { ...opened, name: "Lighting by Al" });
  const form = { ...opened, name: "Lighting by Ada", short: "Lt" };
  const r = await editorSave(as("ada"), "ada", "lighting", opened, form);
  assert.equal(r.plan.reason, "conflict");
  assert.deepEqual(r.plan.conflicts, [{ key: "name", mine: "Lighting by Ada", theirs: "Lighting by Al" }]);
  let c = await read("lighting");
  assert.equal(c.name, "Lighting by Al", "the newer value is never silently overwritten");
  assert.equal(c.short, "Light", "no partial write alongside a conflict");
  const mine = resolveCategoryConflict(opened, form, r.plan.conflicts, "mine");
  const again = await editorSave(as("ada"), "ada", "lighting", mine.base, mine.form);
  assert.deepEqual(again.plan.update, { name: "Lighting by Ada", short: "Lt" });
  c = await read("lighting");
  assert.equal(c.name, "Lighting by Ada"); assert.equal(c.short, "Lt");
});

test("the cover changing during a text edit is kept, and the text save never touches it", async () => {
  await seed("academyCategories", "lighting", category());
  const opened = categoryTextOf(await read("lighting"));
  await assertSucceeds(updateDoc(doc(as("al"), "academyCategories", "lighting"), { cover: COVER_B, ...stamp("al") }));   // as the ImagePicker writes it
  await editorSave(as("ada"), "ada", "lighting", opened, { ...opened, description: "New" });
  const c = await read("lighting");
  assert.deepEqual(c.cover, COVER_B);
  assert.equal(c.description, "New");
});

test("visibility and ordering changing during an edit are kept", async () => {
  await seed("academyCategories", "lighting", category());
  await seed("academySettings", "categoryIndex", { hidden: [], updatedAt: T0, updatedBy: "ada" });
  const opened = categoryTextOf(await read("lighting"));
  // Al hides it (category flag + hidden index, as setCategoryHidden writes them) and reorders
  const al = as("al");
  await assertSucceeds(runTransaction(al, async (tx) => {
    const idx = doc(al, "academySettings", "categoryIndex");
    await tx.get(idx);
    tx.update(doc(al, "academyCategories", "lighting"), { hidden: true, ...stamp("al") });
    tx.set(idx, { hidden: ["lighting"], ...stamp("al") });
  }));
  await assertSucceeds(updateDoc(doc(as("al"), "academyCategories", "lighting"), { order: 4, courseOrder: ["c2", "c1"], ...stamp("al") }));
  await editorSave(as("ada"), "ada", "lighting", opened, { ...opened, name: "Lighting 101" });
  const c = await read("lighting");
  assert.equal(c.hidden, true); assert.equal(c.order, 4); assert.deepEqual(c.courseOrder, ["c2", "c1"]);
  assert.equal(c.name, "Lighting 101");
});

test("deletion during editing: the lock is preserved; after the delete, a save is refused and nothing is re-created", async () => {
  await seed("academyCategories", "lighting", category());
  const opened = categoryTextOf(await read("lighting"));
  const lock = { by: "al", at: T0, plan: { courses: "move", to: "photography" } };
  await server((db) => updateDoc(doc(db, "academyCategories", "lighting"), { deleting: lock }));     // lockCategoryForDeletion (server)
  await editorSave(as("ada"), "ada", "lighting", opened, { ...opened, description: "Edited while locked" });
  let c = await read("lighting");
  assert.deepEqual(c.deleting, lock, "the editor never writes the deletion lock");
  assert.equal(c.description, "Edited while locked");
  await server((db) => deleteDoc(doc(db, "academyCategories", "lighting")));                         // finalizeCategoryDeletion (server)
  const r = await editorSave(as("ada"), "ada", "lighting", opened, { ...opened, name: "Too late" });
  assert.deepEqual(r.plan, { ok: false, reason: "gone" });
  c = await read("lighting");
  assert.equal(c, null, "the deleted category is not re-created");
});

test("a write landing during the transaction: Firestore retries and the plan is re-made on fresh data", async () => {
  await seed("academyCategories", "lighting", category());
  const opened = categoryTextOf(await read("lighting"));
  // different field: the retry keeps both
  const r = await editorSave(as("ada"), "ada", "lighting", opened, { ...opened, description: "Ada's" }, {
    between: () => updateDoc(doc(as("al"), "academyCategories", "lighting"), { name: "Al's name", ...stamp("al") }),
  });
  assert.ok(r.attempts >= 2, `retried (${r.attempts} attempts)`);
  assert.deepEqual(r.plan.update, { description: "Ada's" });
  let c = await read("lighting");
  assert.equal(c.name, "Al's name"); assert.equal(c.description, "Ada's");
  // same field: the retry turns into a conflict instead of overwriting
  const base2 = categoryTextOf(c);
  const r2 = await editorSave(as("ada"), "ada", "lighting", base2, { ...base2, short: "Ada" }, {
    between: () => updateDoc(doc(as("al"), "academyCategories", "lighting"), { short: "Al", ...stamp("al") }),
  });
  assert.ok(r2.attempts >= 2);
  assert.equal(r2.plan.reason, "conflict");
  c = await read("lighting");
  assert.equal(c.short, "Al");
});

test("a refused save writes nothing and the same plan succeeds on retry once allowed", async () => {
  await seed("academyCategories", "lighting", category());
  await seed("users", "ada", { ...USERS.ada, disabled: true });
  const opened = categoryTextOf(await read("lighting"));
  await assert.rejects(editorSave(as("ada"), "ada", "lighting", opened, { ...opened, name: "Refused" }), /PERMISSION_DENIED|permission/i);
  assert.equal((await read("lighting")).name, "Lighting");
  await seed("users", "ada", USERS.ada);
  const r = await editorSave(as("ada"), "ada", "lighting", opened, { ...opened, name: "Allowed" });
  assert.equal(r.plan.ok, true);
  assert.equal((await read("lighting")).name, "Allowed");
});

test("legacy records without short, description, cover or ordering lists save only what changed", async () => {
  await seed("academyCategories", "photography", { name: "Photography", order: 0, hidden: false, createdAt: T0, createdBy: "seed", updatedAt: T0, updatedBy: "seed" });
  const opened = categoryTextOf(await read("photography"));
  assert.deepEqual(opened, { name: "Photography", description: "", short: "" });
  const r = await editorSave(as("ada"), "ada", "photography", opened, { ...opened, short: "Photo" });
  assert.deepEqual(r.plan.update, { short: "Photo" });
  const c = await read("photography");
  assert.equal(c.short, "Photo");
  assert.equal("description" in c, false, "no field is added that the admin didn't edit");
  assert.equal("cover" in c, false);
  // and the baseline after the save matches the stored record
  assert.deepEqual(baselineAfterSave(opened, { ...opened, short: "Photo" }), categoryTextOf(c));
});
