/* One-step write size — the REAL saveCourseDraft / publishCourseDraft against an
   in-memory Firestore whose transactions are atomic (writes are buffered and applied
   only when the callback returns). A first save or a publish that would be larger
   than one request may carry is refused with an actionable message BEFORE anything
   is committed: no draft, no lesson, no live document appears. Smaller courses, and
   later saves of a large draft (only the changed lessons are sent), still save.
   Synthetic data only. Run: npm run test:ui */
import { describe, test, expect, vi, beforeEach } from "vitest";

const fx = vi.hoisted(() => {
  const TS = { __op: "ts" };
  const store = new Map();
  const ctl = { commits: 0 };
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const strip = (v) => (v === TS ? Date.now() : Array.isArray(v) ? v.map(strip) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, strip(x)])) : v);
  const refOf = (path) => ({ path, id: path.split("/").pop() });
  const snapOf = (path) => ({ exists: () => store.has(path), id: refOf(path).id, ref: refOf(path), data: () => (store.has(path) ? clone(store.get(path)) : undefined) });
  const list = (coll) => {
    const docs = [...store.keys()].filter((p) => p.split("/").slice(0, -1).join("/") === coll).map(snapOf);
    return { docs, size: docs.length, empty: !docs.length };
  };
  return { TS, store, ctl, refOf, snapOf, list, strip, clone };
});

vi.mock("firebase/firestore", () => ({
  doc: (_db, ...path) => fx.refOf(path.join("/")),
  collection: (_db, ...path) => ({ coll: path.join("/") }),
  getDoc: async (ref) => fx.snapOf(ref.path),
  getDocs: async (q) => fx.list(q.coll),
  getDocFromServer: async (ref) => fx.snapOf(ref.path),
  getDocsFromServer: async (q) => fx.list(q.coll),
  runTransaction: async (_db, fn) => {
    const ops = [];
    const out = await fn({
      get: async (ref) => fx.snapOf(ref.path),
      set: (ref, data) => ops.push(() => fx.store.set(ref.path, fx.clone(fx.strip(data)))),
      update: (ref, data) => ops.push(() => fx.store.set(ref.path, { ...fx.store.get(ref.path), ...fx.clone(fx.strip(data)) })),
      delete: (ref) => ops.push(() => fx.store.delete(ref.path)),
    });
    ops.forEach((f) => f());            // the commit: all or nothing
    fx.ctl.commits++;
    return out;
  },
  serverTimestamp: () => fx.TS,
  query: (b) => b, where: () => ({}), collectionGroup: () => ({}), onSnapshot: () => () => {},
  setDoc: vi.fn(), updateDoc: vi.fn(), deleteDoc: vi.fn(), addDoc: vi.fn(), writeBatch: vi.fn(),
  deleteField: () => ({}), FieldPath: class {}, arrayUnion: (...v) => v,
}));
vi.mock("./firebase", () => ({ db: {}, callFunction: vi.fn(async () => ({ data: { ok: true, issues: [] } })), getStorageInstance: async () => ({}) }));
vi.mock("./logging", () => ({ logIssue: vi.fn(), reportIssue: vi.fn() }));
// The local publish checks are covered elsewhere; this file is about the write itself.
vi.mock("./academyProgress.js", async (orig) => ({ ...(await orig()), publishBlockers: () => [] }));

import { saveCourseDraft, publishCourseDraft, courseShape } from "./academyData.js";
import { ONE_STEP_WRITE_BYTES } from "./academyCapacity.js";

const ME = { id: "u-editor", role: "admin" };
// A lesson at the per-field limits: ~19,000 two-byte characters of text and a full quiz.
const bigLesson = (i, moduleId) => ({
  title: `Lesson ${i}`, moduleId, kind: "written", description: "é".repeat(19000), resources: [],
  quiz: { mode: "graded", passMark: 70, retryLimit: 0, questions: Array.from({ length: 30 }, (_, q) => ({
    id: `q${i}-${q}`, prompt: "Q".repeat(1000), multi: false,
    options: Array.from({ length: 8 }, (_, o) => ({ id: `o${i}-${q}-${o}`, text: "o".repeat(300) })) })) },
  quizKey: { answers: {}, explanations: {} }, createdAtMs: 1,
});
const courseOf = (n) => {
  const lessons = Object.fromEntries(Array.from({ length: n }, (_, i) => [`l${i}`, bigLesson(i, "m1")]));
  const course = { title: "Large course", category: "", level: "beginner", modules: [{ id: "m1", title: "Part one", lessonIds: Object.keys(lessons) }] };
  return { course, lessons };
};
const paths = (prefix) => [...fx.store.keys()].filter((p) => p.startsWith(prefix));

beforeEach(() => { fx.store.clear(); fx.ctl.commits = 0; });

describe("first save of a course draft", () => {
  test("a course too large for one request is refused with a clear message, and nothing is written", async () => {
    const { course, lessons } = courseOf(30);
    const err = await saveCourseDraft(ME, "c1", { course, lessons, baseRev: 0, writeAll: true }).catch((e) => e);
    expect(err?.code).toBe("too-large");
    expect(err.message).toMatch(/too large to save in one step/);
    expect(err.message).toMatch(/Nothing was saved and your changes are still here/);
    expect(err.bytes).toBeGreaterThan(ONE_STEP_WRITE_BYTES);
    expect(paths("courseDrafts/")).toEqual([]);                // no head, no lessons: never half saved
    expect(fx.ctl.commits).toBe(0);
  });

  test("a course within the limit saves every lesson at rev 1", async () => {
    const { course, lessons } = courseOf(10);
    expect(await saveCourseDraft(ME, "c1", { course, lessons, baseRev: 0, writeAll: true })).toBe(1);
    expect(paths("courseDrafts/c1/lessons/")).toHaveLength(10);
    expect(fx.store.get("courseDrafts/c1").rev).toBe(1);
  });

  test("a large draft that already exists still saves a change to one lesson", async () => {
    const { course, lessons } = courseOf(30);
    // Saved earlier in parts (synthetic setup): the head plus 30 lessons.
    fx.store.set("courseDrafts/c1", { ...course, rev: 4, publishedRev: 0 });
    for (const [id, l] of Object.entries(lessons)) fx.store.set(`courseDrafts/c1/lessons/${id}`, l);
    const next = { ...lessons, l3: { ...lessons.l3, title: "Renamed" } };
    expect(await saveCourseDraft(ME, "c1", { course, lessons: next, dirtyLessonIds: ["l3"], baseRev: 4 })).toBe(5);
    expect(fx.store.get("courseDrafts/c1/lessons/l3").title).toBe("Renamed");
  });
});

describe("publishing", () => {
  test("a draft too large to publish in one request is refused, and nothing goes live", async () => {
    const { course, lessons } = courseOf(30);
    fx.store.set("courseDrafts/c1", { ...course, rev: 4, publishedRev: 0 });
    for (const [id, l] of Object.entries(lessons)) fx.store.set(`courseDrafts/c1/lessons/${id}`, l);
    const err = await publishCourseDraft(ME, "c1", 4).catch((e) => e);
    expect(err?.code).toBe("too-large");
    expect(err.message).toMatch(/too large to publish in one step/);
    expect(err.message).toMatch(/Nothing was published/);
    expect(paths("courses/")).toEqual([]);
    expect(fx.store.get("courseDrafts/c1").rev).toBe(4);       // the draft is untouched
  });

  test("a draft within the limit publishes", async () => {
    const { course, lessons } = courseOf(5);
    fx.store.set("courseDrafts/c1", { ...course, rev: 2, publishedRev: 0 });
    for (const [id, l] of Object.entries(lessons)) fx.store.set(`courseDrafts/c1/lessons/${id}`, l);
    const res = await publishCourseDraft(ME, "c1", 2);
    expect(res.rev).toBe(3);
    expect(paths("courses/c1/lessons/")).toHaveLength(5);
  });
});

describe("course outline shape (no silent truncation)", () => {
  test("a legacy section with more than 200 lessons keeps every lesson id", () => {
    const ids = Array.from({ length: 230 }, (_, i) => `l${i}`);
    expect(courseShape({ title: "Legacy", modules: [{ id: "m1", title: "Big", lessonIds: ids }] }).modules[0].lessonIds).toEqual(ids);
  });
  test("more than 50 sections is refused rather than cut down", () => {
    const modules = Array.from({ length: 51 }, (_, i) => ({ id: `m${i}`, title: `S${i}`, lessonIds: [] }));
    expect(() => courseShape({ title: "Too many", modules })).toThrow(/up to 50 sections/);
    expect(courseShape({ title: "Fifty", modules: modules.slice(0, 50) }).modules).toHaveLength(50);
  });
});
