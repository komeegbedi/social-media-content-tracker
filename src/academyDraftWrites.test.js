/* Draft lesson write planning and the monotonic head (findings 1.3 and 1.9).
   Run: node --test src/academyDraftWrites.test.js */
import { test } from "node:test";
import assert from "node:assert/strict";
import { planDraftLessonWrites, mergeHead } from "./academyDrafts.js";

const L = { title: "L" };
test("present → upsert, absent → delete", () => {
  assert.deepEqual(planDraftLessonWrites({ L }, ["L"]), { upserts: ["L"], deletes: [] });
  assert.deepEqual(planDraftLessonWrites({}, ["L"]), { upserts: [], deletes: ["L"] });
});

test("an id listed as both changed and deleted is written when the model has it (Undo)", () => {
  assert.deepEqual(planDraftLessonWrites({ L }, ["L", "L"]), { upserts: ["L"], deletes: [] });
});

test("upserts and deletes are always disjoint", () => {
  const ids = ["a", "b", "c"];
  for (let mask = 0; mask < 8; mask++) {
    const lessons = Object.fromEntries(ids.filter((_, i) => mask & (1 << i)).map((id) => [id, { title: id }]));
    for (const writeAll of [false, true]) {
      const { upserts, deletes } = planDraftLessonWrites(lessons, [...ids, ...ids], { writeAll });
      assert.equal(upserts.filter((x) => deletes.includes(x)).length, 0);
    }
  }
});

test("writeAll writes every present lesson and deletes only touched absent ones", () => {
  assert.deepEqual(planDraftLessonWrites({ L, M: { title: "M" } }, ["X"], { writeAll: true }), { upserts: ["L", "M"], deletes: ["X"] });
  assert.deepEqual(planDraftLessonWrites(null, null), { upserts: [], deletes: [] });
});

test("mergeHead never moves rev or publishedRev back", () => {
  assert.deepEqual(mergeHead({ rev: 7, publishedRev: 5 }, { rev: 5, publishedRev: 5 }), { rev: 7, publishedRev: 5 });
  assert.deepEqual(mergeHead({ rev: 5, publishedRev: 5 }, { rev: 8, publishedRev: 8 }), { rev: 8, publishedRev: 8 });
  assert.deepEqual(mergeHead(undefined, { rev: 2 }), { rev: 2, publishedRev: 0 });
});
