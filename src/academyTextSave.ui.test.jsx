/* Finding 3.2 — the REAL draft save functions never cut formatted text short:
   up to the limit it's written exactly; over it the save is refused with a
   message (nothing written), so the author's text stays in the editor. Counted
   as firestore.rules counts it (UTF-16 code units: an emoji is 2).
   Run: npm run test:ui */
import { describe, test, expect, vi, beforeEach } from "vitest";

const fx = vi.hoisted(() => ({ writes: [], docs: new Map() }));
vi.mock("./firebase", () => ({ db: {}, callFunction: vi.fn(), getStorageInstance: vi.fn() }));
vi.mock("./logging", () => ({ logIssue: vi.fn() }));
vi.mock("./appUpdate.js", () => ({ guardedImport: (_n, f) => f(), registerUnsaved: () => () => {} }));
vi.mock("firebase/firestore", () => {
  const stub = () => ({});
  // like Firestore: a transaction's writes are committed only if its callback succeeds
  const makeTx = (buf) => ({
    get: async (ref) => ({ exists: () => fx.docs.has(ref.path), data: () => fx.docs.get(ref.path) }),
    set: (ref, data) => buf.push({ op: "set", path: ref.path, data }),
    update: (ref, data) => buf.push({ op: "update", path: ref.path, data }),
    delete: (ref) => buf.push({ op: "delete", path: ref.path }),
  });
  return {
    collection: (_db, ...p) => ({ path: p.join("/") }), collectionGroup: stub,
    doc: (_db, ...p) => ({ path: p.join("/"), id: p[p.length - 1] }),
    query: stub, where: stub, onSnapshot: () => () => {}, getDoc: vi.fn(), getDocs: vi.fn(), getDocsFromServer: vi.fn(), getDocFromServer: vi.fn(),
    setDoc: vi.fn(), updateDoc: vi.fn(), deleteDoc: vi.fn(), addDoc: vi.fn(), writeBatch: stub,
    serverTimestamp: () => "ts", deleteField: () => "del", FieldPath: function FieldPath() {}, arrayUnion: (...a) => a,
    runTransaction: async (_db, fn) => { const buf = []; const out = await fn(makeTx(buf)); fx.writes.push(...buf); return out; },
  };
});
vi.mock("firebase/storage", () => ({ ref: vi.fn(), uploadBytesResumable: vi.fn(), getDownloadURL: vi.fn(), deleteObject: vi.fn() }));

const { saveGuideDraft, saveCourseDraft } = await import("./academyData.js");
const { TEXT_LIMIT } = await import("./academyTextLimit.js");

const me = { id: "u1" };
const guide = (body) => ({ title: "G", category: "cat1", body, video: null, resources: [] });
const course = (about) => ({ title: "C", category: "cat1", level: "beginner", about, modules: [{ id: "m1", title: "", lessonIds: ["l1"] }] });
const lessons = (description) => ({ l1: { title: "L", moduleId: "m1", kind: "written", description, quiz: { mode: "none", questions: [] } } });

beforeEach(() => { fx.writes.length = 0; fx.docs.clear(); });

describe("draft saves never truncate formatted text", () => {
  test.each([
    ["one below the limit", TEXT_LIMIT - 1],
    ["exactly at the limit", TEXT_LIMIT],
  ])("resource text %s is written in full", async (_n, len) => {
    const body = "x".repeat(len);
    await expect(saveGuideDraft(me, "g1", guide(body), 0)).resolves.toBe(1);
    expect(fx.writes[0].data.body).toBe(body);
  });

  test("one over the limit: the save is refused with a message and nothing is written", async () => {
    await expect(saveGuideDraft(me, "g1", guide("x".repeat(TEXT_LIMIT + 1)), 0)).rejects.toMatchObject({ code: "too-long", message: expect.stringMatching(/longer than 20,000 characters/) });
    expect(fx.writes).toEqual([]);
  });

  test("a large paste is refused, not cut short", async () => {
    await expect(saveGuideDraft(me, "g1", guide("p".repeat(250000)), 0)).rejects.toMatchObject({ code: "too-long" });
    expect(fx.writes).toEqual([]);
  });

  test("emoji count as two (as the rules count them)", async () => {
    const atLimit = "😀".repeat(TEXT_LIMIT / 2);                   // 20,000 code units
    await expect(saveGuideDraft(me, "g1", guide(atLimit), 0)).resolves.toBe(1);
    expect(fx.writes[0].data.body).toBe(atLimit);
    fx.writes.length = 0;
    await expect(saveGuideDraft(me, "g1", guide(atLimit + "a"), 0)).rejects.toMatchObject({ code: "too-long" });
  });

  test("course description and lesson text: over the limit refuses the whole save; corrected, it saves in full", async () => {
    await expect(saveCourseDraft(me, "c1", { course: course("a".repeat(TEXT_LIMIT + 1)), lessons: lessons(""), baseRev: 0, writeAll: true })).rejects.toMatchObject({ code: "too-long" });
    await expect(saveCourseDraft(me, "c1", { course: course(""), lessons: lessons("d".repeat(TEXT_LIMIT + 1)), baseRev: 0, writeAll: true })).rejects.toMatchObject({ code: "too-long" });
    expect(fx.writes).toEqual([]);
    const about = "a".repeat(TEXT_LIMIT), description = "d".repeat(TEXT_LIMIT);
    await expect(saveCourseDraft(me, "c1", { course: course(about), lessons: lessons(description), baseRev: 0, writeAll: true })).resolves.toBe(1);
    expect(fx.writes.find((w) => w.path === "courseDrafts/c1").data.about).toBe(about);
    expect(fx.writes.find((w) => w.path === "courseDrafts/c1/lessons/l1").data.description).toBe(description);
  });
});
