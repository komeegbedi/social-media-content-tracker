/* The REAL createCategoryDraft (behaviour behind the source guard in
   test/category-index.test.js): the new hidden category and its entry in the hidden
   index are ONE batch, and the index gets only this id (arrayUnion, merged) — never a
   list rebuilt from a client copy. Synthetic; the Firestore SDK is stubbed.
   Run: npm run test:ui */
import { test, expect, vi } from "vitest";

const ops = vi.hoisted(() => ({ batches: [] }));
vi.mock("firebase/firestore", async (orig) => ({
  ...(await orig()),
  doc: (_db, ...p) => ({ path: p.join("/") }),
  serverTimestamp: () => "TS",
  arrayUnion: (...v) => ({ arrayUnion: v }),
  writeBatch: () => { const b = { sets: [], commit: vi.fn(async () => {}) }; b.set = (ref, data, opts) => b.sets.push({ path: ref.path, data, opts }); ops.batches.push(b); return b; },
}));
vi.mock("./firebase", () => ({ db: {}, callFunction: vi.fn(), getStorageInstance: async () => ({}) }));
vi.mock("./logging", () => ({ logIssue: vi.fn(), reportIssue: vi.fn() }));
import { createCategoryDraft } from "./academyData.js";

test("one batch: the hidden category and ONLY its own id merged into the hidden index", async () => {
  await createCategoryDraft({ id: "admin1" }, "lighting-ab12", { name: "  Lighting  ", order: 3 });
  expect(ops.batches).toHaveLength(1);
  const [b] = ops.batches;
  expect(b.commit).toHaveBeenCalledTimes(1);
  const cat = b.sets.find((x) => x.path === "academyCategories/lighting-ab12");
  expect(cat.data).toMatchObject({ name: "Lighting", hidden: true, order: 3, cover: null, courseOrder: [] });
  const idx = b.sets.find((x) => x.path === "academySettings/categoryIndex");
  expect(idx.data.hidden).toEqual({ arrayUnion: ["lighting-ab12"] });
  expect(idx.opts).toEqual({ merge: true });
});
