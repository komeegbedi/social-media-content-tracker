/* Hidden-category index under concurrent writes (finding 4.1), against the REAL rules.
   The index (academySettings/categoryIndex.hidden) is what rules, learner-media markers
   and the quiz/completion callables enforce. The writers below are the client's exact
   write shapes (src/academyData.js createCategoryDraft / applyCategoryHidden); a source
   guard at the end pins the real code to them.

     npm run test:emulator   /   npm run test:academy */
import { assertThrowawayProject } from "./emulatorGuard.js";
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc, serverTimestamp, writeBatch, runTransaction, arrayUnion } from "firebase/firestore";

const PROJECT_ID = assertThrowawayProject("demo-category-index");
let env;
const emu = (v, port) => { const [h, p] = String(process.env[v] || "").split(":"); return { host: h || "127.0.0.1", port: Number(p) || port }; };
const seed = (path, id, data) => env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), path, id), data));
const dbs = {};
const as = (uid) => (dbs[uid] ||= env.authenticatedContext(uid).firestore());
const readIndex = async () => { let h; await env.withSecurityRulesDisabled(async (ctx) => { const s = await getDoc(doc(ctx.firestore(), "academySettings", "categoryIndex")); h = s.exists() ? s.data().hidden : null; }); return h; };
const LEGACY = { videography: "filmmaking", "social-media": "social-media-storytelling" };
const idsFor = (id) => [id, ...Object.entries(LEGACY).filter(([, to]) => to === id).map(([from]) => from)];

const USERS = {
  admin: { name: "Ada Admin", role: "admin", status: "approved" },
  admin2: { name: "Abe Admin", role: "admin", status: "approved" },
  member: { name: "Mel Member", role: "member", status: "approved" },
};
const course = (category) => ({ title: "T", category, level: "beginner", status: "published", about: "", outcomes: [], requirements: [], modules: [], cover: null,
  lessonCount: 0, requiredLessonCount: 0, requiredQuizLessonIds: [], bonusLessonIds: [], durationMinutes: 0,
  createdAt: new Date(1), createdBy: "admin", updatedAt: new Date(1), updatedBy: "admin" });

// createCategoryDraft (fixed): the record + ONLY this id merged into the index.
const createCategory = (uid, id) => {
  const db = as(uid); const b = writeBatch(db);
  b.set(doc(db, "academyCategories", id), { name: id, short: "", description: "", order: 9, hidden: true, cover: null, courseOrder: [], createdAt: serverTimestamp(), createdBy: uid, updatedAt: serverTimestamp(), updatedBy: uid });
  b.set(doc(db, "academySettings", "categoryIndex"), { hidden: arrayUnion(id), updatedAt: serverTimestamp(), updatedBy: uid }, { merge: true });
  return b.commit();
};
// The OLD createCategoryDraft: the whole list rebuilt from a client copy.
const createCategoryOld = (uid, id, currentHidden) => {
  const db = as(uid); const b = writeBatch(db);
  b.set(doc(db, "academyCategories", id), { name: id, short: "", description: "", order: 9, hidden: true, cover: null, courseOrder: [], createdAt: serverTimestamp(), createdBy: uid, updatedAt: serverTimestamp(), updatedBy: uid });
  b.set(doc(db, "academySettings", "categoryIndex"), { hidden: [...new Set([...currentHidden, id])], updatedAt: serverTimestamp(), updatedBy: uid });
  return b.commit();
};
// setCategoryHidden / applyCategoryHidden: a transaction reading the index fresh.
const setHidden = (uid, id, hidden) => { const db = as(uid); return runTransaction(db, async (tx) => {
  const ref = doc(db, "academySettings", "categoryIndex"); const s = await tx.get(ref);
  const cur = s.exists() ? (s.data().hidden || []) : []; const ids = idsFor(id);
  tx.update(doc(db, "academyCategories", id), { hidden: !!hidden, updatedAt: serverTimestamp(), updatedBy: uid });
  tx.set(ref, { hidden: hidden ? [...new Set([...cur, ...ids])] : cur.filter((x) => !ids.includes(x)), updatedAt: serverTimestamp(), updatedBy: uid });
}); };

before(async () => {
  env = await initializeTestEnvironment({ projectId: PROJECT_ID, firestore: { rules: readFileSync("firestore.rules", "utf8"), ...emu("FIRESTORE_EMULATOR_HOST", 8080) } });
});
after(async () => { if (env) await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  for (const [k, u] of Object.entries(USERS)) await seed("users", k, u);
  for (const [i, id] of ["photography", "filmmaking", "graphic-design", "old-x"].entries())
    await seed("academyCategories", id, { name: id, description: "", order: i, hidden: id === "old-x", cover: null, createdAt: new Date(1), createdBy: "admin", updatedAt: new Date(1), updatedBy: "admin" });
  await seed("academySettings", "categoryIndex", { hidden: ["old-x"], updatedAt: new Date(1), updatedBy: "admin" });
  await seed("courses", "inPhoto", course("photography"));
  await seed("courses", "inOld", course("old-x"));
});

test("two admins create categories at the same time: both new ids AND the existing one stay hidden", async () => {
  await Promise.all([assertSucceeds(createCategory("admin", "a-1111")), assertSucceeds(createCategory("admin2", "b-2222"))]);
  assert.deepEqual((await readIndex()).sort(), ["a-1111", "b-2222", "old-x"]);
});

test("a hide made after the creating screen loaded is kept: the hidden course stays unreadable to learners", async () => {
  await assertSucceeds(setHidden("admin2", "photography", true));                // B hides photography
  await assertSucceeds(createCategory("admin", "z-3333"));                       // A's create (snapshot predates the hide)
  assert.ok((await readIndex()).includes("photography"));
  await assertFails(getDoc(doc(as("member"), "courses", "inPhoto")));
});

test("an unhide made after the creating screen loaded is kept: the course stays readable", async () => {
  await assertSucceeds(setHidden("admin2", "old-x", false));
  await assertSucceeds(createCategory("admin", "z-4444"));
  assert.ok(!(await readIndex()).includes("old-x"));
  await assertSucceeds(getDoc(doc(as("member"), "courses", "inOld")));
});

test("no index doc yet: creation makes it with just the new id; legacy alias entries are kept", async () => {
  await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), "academySettings", "categoryIndex"), { hidden: ["videography"], updatedAt: new Date(1), updatedBy: "admin" }); });
  await assertSucceeds(createCategory("admin", "z-5555"));
  assert.deepEqual((await readIndex()).sort(), ["videography", "z-5555"]);
  await env.clearFirestore(); for (const [k, u] of Object.entries(USERS)) await seed("users", k, u);
  await assertSucceeds(createCategory("admin", "z-6666"));
  assert.deepEqual(await readIndex(), ["z-6666"]);
});

test("rules: a list rebuilt from an empty/stale client copy can't wipe other categories' entries", async () => {
  await seed("academySettings", "categoryIndex", { hidden: ["old-x", "photography", "graphic-design"], updatedAt: new Date(1), updatedBy: "admin" });
  // the old writer with an unloaded (empty) index drops three ids at once → refused
  await assertFails(createCategoryOld("admin", "z-7777", []));
  assert.deepEqual((await readIndex()).sort(), ["graphic-design", "old-x", "photography"]);
  await assertFails(setDoc(doc(as("admin"), "academySettings", "categoryIndex"), { hidden: ["old-x", "photography", "graphic-design", "a", "b", "c"], updatedAt: serverTimestamp(), updatedBy: "admin" }), "adding 3+ ids at once");
});

test("rules: every legitimate single-category change still passes (incl. a legacy alias pair)", async () => {
  await assertSucceeds(setHidden("admin", "filmmaking", true));                  // adds filmmaking + videography
  assert.deepEqual((await readIndex()).sort(), ["filmmaking", "old-x", "videography"]);
  await assertSucceeds(setHidden("admin", "filmmaking", false));                 // removes both
  assert.deepEqual(await readIndex(), ["old-x"]);
  await assertFails(setDoc(doc(as("member"), "academySettings", "categoryIndex"), { hidden: [], updatedAt: serverTimestamp(), updatedBy: "member" }), "learners still can't write it");
});

test("source guard: the real createCategoryDraft merges only its own id (no client list)", () => {
  const src = readFileSync("src/academyData.js", "utf8");
  const fn = src.slice(src.indexOf("export async function createCategoryDraft("), src.indexOf("export const setCategoryCourseOrder"));
  assert.match(fn, /export async function createCategoryDraft\(me, id, \{ name, description = "", short = "", order = 0 \}\) \{/);
  assert.match(fn, /\{ hidden: arrayUnion\(id\), updatedAt: serverTimestamp\(\), updatedBy: me\.id \}, \{ merge: true \}/);
  assert.doesNotMatch(fn, /currentHidden/);
  const ws = readFileSync("src/AcademyWorkspace.jsx", "utf8");
  assert.match(ws, /if \(idRef\.current\) return idRef\.current;/, "creation is keyed on the ref, so a stale timer can't create twice");
  assert.match(ws, /timer\.current = setTimeout\(\(\) => \{ timer\.current = 0; persistRef\.current\(\); \}, 700\)/);
});
