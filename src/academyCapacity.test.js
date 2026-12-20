/* Outline capacity (academyCapacity.js), applied to every outline operation the
   workspace offers (academyOrder.js). Run: npm test */
import { test } from "node:test";
import assert from "node:assert/strict";
import { SECTION_LESSON_MAX, SECTION_MAX, capacityRefusal, outlineCapacityIssues, sectionRoom } from "./academyCapacity.js";
import { insertLesson, moveLessonToGroup, moveLessonInOutline, removeSectionTo, addSection, renameSection, removeLesson, NO_SECTION } from "./academyOrder.js";
import { planBulkVideos, leftoverLines } from "./academyBulkVideos.js";
import { publishIssues } from "./academyProgress.js";

const ids = (n, p) => Array.from({ length: n }, (_, i) => `${p}${i}`);
const outline = () => [{ id: "full", title: "Full", lessonIds: ids(SECTION_LESSON_MAX, "f") }, { id: "room", title: "Room", lessonIds: ids(3, "r") }];
let k = 0; const newId = () => `gen${++k}`;

test("individual add: refused into a full section, allowed where there is room", () => {
  const before = outline();
  assert.match(capacityRefusal(before, insertLesson(before, "x", { moduleId: "full" })).message, /“Full” can hold up to 200 lessons/);
  assert.equal(capacityRefusal(before, insertLesson(before, "x", { moduleId: "room" })), null);
  assert.ok(capacityRefusal(before, insertLesson(before, "x", { afterId: "f10" })), "below a lesson in a full section too");
});

test("move between sections and drag and drop: refused into a full section; reordering inside it is fine", () => {
  const before = outline();
  assert.ok(capacityRefusal(before, moveLessonToGroup(before, "r0", "full", 0, newId)));
  assert.ok(capacityRefusal(before, moveLessonInOutline(before, "r0", 5, newId)), "dropped among the full section's rows");
  assert.equal(capacityRefusal(before, moveLessonToGroup(before, "f0", "full", 50, newId)), null, "reorder within");
  assert.equal(capacityRefusal(before, moveLessonToGroup(before, "f0", "room", 0, newId)), null, "moving out is always fine");
});

test("removing a section moves its lessons only where they fit", () => {
  const before = [{ id: "a", title: "A", lessonIds: ids(150, "a") }, { id: "b", title: "B", lessonIds: ids(60, "b") }, { id: "c", title: "C", lessonIds: ids(10, "c") }];
  assert.ok(capacityRefusal(before, removeSectionTo(before, "b", "a", newId)), "150 + 60 > 200");
  assert.equal(capacityRefusal(before, removeSectionTo(before, "b", "c", newId)), null);
  const nosec = removeSectionTo(before, "a", NO_SECTION, newId);
  assert.equal(capacityRefusal(before, nosec), null, "150 into a new No section group fits");
  const all = [{ id: "a", title: "A", lessonIds: ids(201, "z") }];
  assert.ok(capacityRefusal(all, removeSectionTo(all, "a", NO_SECTION, newId)), "an over-limit section can't be poured into a new group in one go: split it first");
});

test("section creation: refused past the section limit", () => {
  const many = Array.from({ length: SECTION_MAX }, (_, i) => ({ id: `s${i}`, title: `S${i}`, lessonIds: [] }));
  assert.match(capacityRefusal(many, addSection(many, "new", "New")).message, /up to 50 sections/);
  assert.equal(capacityRefusal(many.slice(1), addSection(many.slice(1), "new", "New")), null);
});

test("older courses over a limit: kept as they are, may shrink, never grow", () => {
  const big = [{ id: "big", title: "Big", lessonIds: ids(230, "b") }, { id: "x", title: "X", lessonIds: ["x0"] }];
  assert.equal(capacityRefusal(big, renameSection(big, "x", "Y")), null, "unrelated changes are fine");
  assert.equal(capacityRefusal(big, removeLesson(big, "b0")), null, "it can shrink");
  assert.equal(capacityRefusal(big, moveLessonToGroup(big, "b5", "big", 0, newId)), null, "reordering inside is fine");
  assert.ok(capacityRefusal(big, moveLessonToGroup(big, "x0", "big", 0, newId)), "but it can't grow");
  assert.equal(sectionRoom(big, "big"), 0);
  assert.equal(sectionRoom(outline(), "room"), SECTION_LESSON_MAX - 3);
});

test("bulk add: the plan only takes what the target section has room for; the rest stay listed", () => {
  const text = ids(8, "https://youtu.be/vid0000000").map((u) => u.slice(0, 28)).join("\n");
  const p = planBulkVideos(text, { room: 5 });
  assert.equal(p.counts.valid, 5);
  assert.equal(p.counts.rest, 3);
  // rows that couldn't be added after all (the section filled up) go back too, in pasted order
  const valid = p.rows.filter((r) => r.status === "valid");
  assert.deepEqual(leftoverLines(p, valid.slice(3)), [...valid.slice(3).map((r) => r.line), ...p.rest]);
});

test("publishing: a section over the limit, or too many sections, is a publish issue (nothing is cut off)", () => {
  const lessons = ids(201, "p").map((id) => ({ id, title: id, kind: "text" }));
  const course = { title: "T", category: "photography", level: "beginner", cover: { path: "x" }, modules: [{ id: "s", title: "Long", lessonIds: lessons.map((l) => l.id) }] };
  const issues = publishIssues(course, lessons, ["photography"]);
  const cap = issues.find((i) => i.key === "cap:s");
  assert.ok(cap);
  assert.equal(cap.message, "“Long” has 201 lessons. A section can hold up to 200: move some lessons to another section, then publish.");
  assert.equal(cap.field, "outline");
  assert.equal(outlineCapacityIssues([{ id: "a", lessonIds: ids(200, "q") }]).length, 0, "exactly 200 is fine");
  assert.equal(outlineCapacityIssues(Array.from({ length: 51 }, (_, i) => ({ id: `m${i}`, lessonIds: [] })))[0].kind, "sections");
});

test("one-step write size: estimated before sending, refused over the limit with an actionable message", async () => {
  const { approxWriteBytes, writeSizeRefusal, ONE_STEP_WRITE_BYTES } = await import("./academyCapacity.js");
  // UTF-8 bytes, not characters: two-byte text counts double.
  assert.ok(approxWriteBytes([{ t: "é".repeat(1000) }]) > approxWriteBytes([{ t: "e".repeat(1000) }]) + 900);
  assert.ok(ONE_STEP_WRITE_BYTES < 4 * 1024 * 1024, "below the emulator's 4 MiB request limit (and production's 10 MiB)");
  assert.equal(writeSizeRefusal([{ t: "x".repeat(1000) }], "save"), null);
  const big = Array.from({ length: 40 }, () => ({ t: "x".repeat(100000) }));
  const save = writeSizeRefusal(big, "save");
  assert.equal(save.code, "too-large");
  assert.match(save.message, /Nothing was saved and your changes are still here/);
  const pub = writeSizeRefusal(big, "publish");
  assert.match(pub.message, /Nothing was published/);
  assert.equal(writeSizeRefusal(big, "save", 10 * 1024 * 1024), null, "the limit is explicit and can be checked against another bound");
});
