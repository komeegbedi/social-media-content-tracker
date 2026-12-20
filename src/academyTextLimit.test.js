/* The client mirrors the server's 20,000-character limit on formatted text, so an over-long
   course description or lesson text is named in the publish checklist instead of failing as
   "permission denied". */
import { test } from "node:test";
import assert from "node:assert/strict";
import { publishIssues, TEXT_LIMIT } from "./academyProgress.js";

const course = (over = {}) => ({ title: "C", category: "photography", level: "beginner", cover: { path: "academy/covers/c/v.jpg" }, about: "", modules: [{ id: "m1", title: "", lessonIds: ["l1"] }], ...over });
const lesson = (over = {}) => ({ id: "l1", title: "L", moduleId: "m1", kind: "written", video: null, description: "", quiz: { mode: "none", questions: [] }, ...over });

test("limit matches the rules", () => assert.equal(TEXT_LIMIT, 20000));
test("course ‘about’ and lesson text at the limit publish; one character over is a named issue", () => {
  const keys = (c, ls) => publishIssues(c, ls, ["photography"]).map((i) => i.key);
  assert.deepEqual(keys(course({ about: "a".repeat(20000) }), [lesson({ description: "d".repeat(20000) })]), []);
  assert.deepEqual(keys(course({ about: "a".repeat(20001) }), [lesson()]), ["about-long"]);
  assert.deepEqual(keys(course(), [lesson({ description: "d".repeat(20001) })]), ["ld:l1"]);
  const i = publishIssues(course(), [lesson({ title: "Exposure", description: "d".repeat(20001) })], ["photography"])[0];
  assert.match(i.label, /“Exposure” description/);
  assert.match(i.message, /Shorten this text to 20,000 characters or fewer/);
});

import { TEXT_LIMIT as SHARED_LIMIT, textLength, isTextTooLong, textUsage, fitText } from "./academyTextLimit.js";
test("one shared definition: publish checks and the save path use the same limit and counting", () => {
  assert.equal(SHARED_LIMIT, TEXT_LIMIT);
  assert.equal(textLength("😀"), 2);                         // UTF-16 code units, as firestore.rules size() counts
  assert.equal(textLength(null), 0);
  assert.equal(isTextTooLong("x".repeat(20000)), false);
  assert.equal(isTextTooLong("x".repeat(20001)), true);
});
test("usage: nothing until near the limit, then what's left, then how far over", () => {
  assert.equal(textUsage("x".repeat(17999)), null);
  assert.equal(textUsage("x".repeat(18000)).level, "near");
  assert.match(textUsage("x".repeat(20000)).message, /20,000 \/ 20,000 characters — 0 left/);
  const over = textUsage("x".repeat(20001));
  assert.equal(over.level, "over"); assert.match(over.message, /1 over the limit/);
});
test("the save path keeps text as is or refuses — never a shortened copy", () => {
  assert.equal(fitText(undefined), "");
  const s = "é😀".repeat(5000);                                 // 15,000 code units
  assert.equal(fitText(s), s);
  assert.throws(() => fitText("x".repeat(20001)), (e) => e.code === "too-long" && /20,000 characters/.test(e.message));
});
