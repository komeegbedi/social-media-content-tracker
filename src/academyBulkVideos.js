/* "Add multiple videos": what a pasted list turns into, before anything is
   added. Pure, so every rule below is tested without a browser.

   Every non-blank line is accounted for, in the order it was pasted:
     valid      — added in this batch;
     invalid    — not a supported link (shown with the reason, kept for fixing);
     duplicate  — already in the course, or earlier in the list;
     rest       — a valid link past this batch's limit: NOT dropped — kept so it
                  can be added in the next batch.
   A batch holds at most BULK_VIDEO_MAX videos, and never more than the target
   section has room for (SECTION_LESSON_MAX). Blank lines are ignored. */
import { parseVideoLink } from "./academyVideo.js";

export const BULK_VIDEO_MAX = 50;
// The most lessons one section holds — the saved outline keeps at most this many per section.
// The section limit is defined once, with the other outline limits (academyCapacity.js).
import { SECTION_LESSON_MAX } from "./academyCapacity.js";
export { SECTION_LESSON_MAX };

export const bulkVideoKey = (v) => (v && v.provider && v.id ? `${v.provider}:${v.id}` : null);

export function planBulkVideos(text, { existing = [], room = SECTION_LESSON_MAX } = {}) {
  const cap = Math.max(0, Math.min(BULK_VIDEO_MAX, Number.isFinite(room) ? room : BULK_VIDEO_MAX));
  const seen = new Set(existing.filter(Boolean));
  const rows = [], restRows = [];
  let blank = 0, valid = 0, invalid = 0, duplicate = 0;
  String(text || "").split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line) { blank++; return; }
    const key = "l" + i;
    const p = parseVideoLink(line);
    if (!p.ok) { invalid++; rows.push({ key, at: i, line, status: "invalid", reason: p.reason }); return; }
    const k = bulkVideoKey(p);
    if (seen.has(k)) { duplicate++; rows.push({ key, at: i, line, status: "duplicate", reason: "Already in this course or listed above." }); return; }
    seen.add(k);
    if (valid >= cap) { restRows.push({ at: i, line }); return; }
    valid++;
    rows.push({ key, at: i, line, status: "valid", parsed: p });
  });
  return { rows, restRows, rest: restRows.map((r) => r.line), cap, counts: { valid, invalid, duplicate, rest: restRows.length, blank } };
}

/* After a batch is added: the lines still to deal with — the ones that need
   fixing, the ones past the limit, and any valid rows that couldn't be added
   (`notAdded`, e.g. the section filled up meanwhile) — in the order they were pasted. */
export function leftoverLines(plan, notAdded = []) {
  return [
    ...plan.rows.filter((r) => r.status === "invalid").map((r) => ({ at: r.at, line: r.line })),
    ...plan.restRows,
    ...notAdded.map((r) => ({ at: r.at, line: r.line })),
  ].sort((a, b) => a.at - b.at).map((r) => r.line);
}

/* One line for the review screen. */
export function bulkSummary({ counts, cap }) {
  const parts = [`${counts.valid} ready to add`];
  if (counts.invalid) parts.push(`${counts.invalid} not a supported link`);
  if (counts.duplicate) parts.push(`${counts.duplicate} already in the course or listed twice`);
  let tail = "";
  const more = `${counts.rest} more link${counts.rest === 1 ? "" : "s"}`;
  if (counts.rest) tail = cap < BULK_VIDEO_MAX
    ? ` ${more} won't fit: this section has room for ${cap} more lesson${cap === 1 ? "" : "s"} (a section holds up to ${SECTION_LESSON_MAX}). They're kept in the list so you can add them to another section.`
    : ` ${more} past the limit of ${BULK_VIDEO_MAX} at a time — kept for the next batch.`;
  return parts.join(" · ") + "." + tail;
}
