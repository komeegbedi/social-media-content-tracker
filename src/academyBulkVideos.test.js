/* Finding 3.3 — bulk video import accounts for every pasted line.
   Run: node --test src/academyBulkVideos.test.js */
import { test } from "node:test";
import assert from "node:assert/strict";
import { planBulkVideos, leftoverLines, bulkSummary, bulkVideoKey, BULK_VIDEO_MAX, SECTION_LESSON_MAX } from "./academyBulkVideos.js";

const vimeo = (n) => `https://vimeo.com/${100000000 + n}`;
const lines = (n, f = vimeo) => Array.from({ length: n }, (_, i) => f(i)).join("\n");

test("no entries", () => {
  const p = planBulkVideos("  \n\n ");
  assert.deepEqual(p.rows, []); assert.deepEqual(p.rest, []);
  assert.equal(p.counts.blank, 3); assert.equal(p.counts.valid, 0);
});

test("one entry", () => {
  const p = planBulkVideos(vimeo(1));
  assert.equal(p.counts.valid, 1); assert.equal(p.rows[0].parsed.id, "100000001");
  assert.deepEqual(leftoverLines(p), []);
});

test("exactly the batch limit: all added, nothing left over", () => {
  const p = planBulkVideos(lines(BULK_VIDEO_MAX));
  assert.equal(BULK_VIDEO_MAX, 50);
  assert.equal(p.counts.valid, 50); assert.equal(p.counts.rest, 0);
  assert.doesNotMatch(bulkSummary(p), /past the limit/);
});

test("more than the limit: the extra links are kept, in order, for the next batch — never dropped", () => {
  const p = planBulkVideos(lines(57));
  assert.equal(p.counts.valid, 50); assert.equal(p.counts.rest, 7);
  assert.deepEqual(p.rest, Array.from({ length: 7 }, (_, i) => vimeo(50 + i)));
  assert.deepEqual(leftoverLines(p), p.rest);
  assert.match(bulkSummary(p), /50 ready to add\. 7 more links past the limit of 50 at a time — kept for the next batch\./);
  // the next batch: those 7, with the first 50 now in the course
  const next = planBulkVideos(leftoverLines(p).join("\n"), { existing: p.rows.map((r) => bulkVideoKey(r.parsed)) });
  assert.equal(next.counts.valid, 7); assert.equal(next.counts.duplicate, 0);
});

test("blank lines are ignored; duplicates (in the course or listed twice) are named, not added", () => {
  const p = planBulkVideos(`\n${vimeo(1)}\n\n${vimeo(2)}\nhttps://player.vimeo.com/video/100000001\n${vimeo(3)}\n`, { existing: ["vimeo:100000003"] });
  assert.deepEqual(p.rows.map((r) => r.status), ["valid", "valid", "duplicate", "duplicate"]);
  assert.equal(p.counts.blank, 3);
  assert.match(bulkSummary(p), /2 ready to add · 2 already in the course or listed twice\./);
});

test("the same id on another provider isn't a duplicate", () => {
  const p = planBulkVideos("https://youtu.be/dQw4w9WgXcQ", { existing: ["vimeo:dQw4w9WgXcQ"] });
  assert.equal(p.counts.valid, 1);
});

test("mixed valid and invalid: order kept; invalid lines are left for fixing after the batch is added", () => {
  const p = planBulkVideos(["https://example.com/x.mp4", vimeo(1), "not a link", vimeo(2)].join("\n"));
  assert.deepEqual(p.rows.map((r) => r.status), ["invalid", "valid", "invalid", "valid"]);
  assert.deepEqual(p.rows.filter((r) => r.status === "valid").map((r) => r.line), [vimeo(1), vimeo(2)]);
  assert.deepEqual(leftoverLines(p), ["https://example.com/x.mp4", "not a link"]);
  assert.match(bulkSummary(p), /2 ready to add · 2 not a supported link\./);
});

test("invalid and over-limit leftovers keep their pasted order", () => {
  const text = [...Array.from({ length: 50 }, (_, i) => vimeo(i)), "bad one", vimeo(60), "bad two", vimeo(61)].join("\n");
  assert.deepEqual(leftoverLines(planBulkVideos(text)), ["bad one", vimeo(60), "bad two", vimeo(61)]);
});

test("a section close to its lesson limit takes only what fits; a full one takes none", () => {
  const near = planBulkVideos(lines(10), { room: 3 });
  assert.equal(near.counts.valid, 3); assert.equal(near.counts.rest, 7);
  assert.match(bulkSummary(near), /7 more links won't fit: this section has room for 3 more lessons \(a section holds up to 200\)/);
  const full = planBulkVideos(lines(2), { room: 0 });
  assert.equal(full.counts.valid, 0); assert.equal(full.counts.rest, 2);
  assert.match(bulkSummary(full), /room for 0 more lessons/);
  assert.equal(SECTION_LESSON_MAX, 200);
});
