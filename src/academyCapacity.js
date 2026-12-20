/* Course outline capacity — one definition for every way lessons and sections
   change (add, bulk add, move, drag and drop, removing a section with its lessons,
   adding a section), for draft saves and for publishing. Pure; Node-tested.

   Limits: a section holds at most SECTION_LESSON_MAX lessons; a course has at most
   SECTION_MAX sections (firestore.rules refuses more). The server's publish check
   applies the same limits with the same wording (outlineCapacityIssues in
   functions/academyProgression.js — keep the two in step).

   Nothing is ever cut off to fit. An action that would go over a limit is refused
   with a message and the outline stays as it was. A course that is ALREADY over a
   limit (made before these checks) keeps every lesson: its sections can shrink but
   not grow, its draft still saves in full, and publishing asks the author to split
   the section first. */
export const SECTION_LESSON_MAX = 200;
export const SECTION_MAX = 50;

const sectionName = (m) => (String((m && m.title) || "").trim() ? `“${String(m.title).trim()}”` : "The lessons without a section");
const countOf = (m) => (Array.isArray(m && m.lessonIds) ? m.lessonIds.length : 0);

/* Problems that block PUBLISHING: [{ kind: "sections" | "section", moduleId?, count, message }]. */
export function outlineCapacityIssues(modules) {
  const mods = Array.isArray(modules) ? modules : [];
  const out = [];
  if (mods.length > SECTION_MAX) out.push({ kind: "sections", count: mods.length,
    message: `This course has ${mods.length} sections. A course can have up to ${SECTION_MAX}: remove or merge sections, then publish.` });
  for (const m of mods) {
    const n = countOf(m);
    if (n > SECTION_LESSON_MAX) out.push({ kind: "section", moduleId: m.id, count: n,
      message: `${sectionName(m)} has ${n} lessons. A section can hold up to ${SECTION_LESSON_MAX}: move some lessons to another section, then publish.` });
  }
  return out;
}

/* Whether an outline change (before → after) may go ahead: null, or { kind, moduleId?, message }.
   A section may not end up over the limit with more lessons than it had; the course may
   not end up over the section limit with more sections than it had. */
export function capacityRefusal(before, after) {
  const prev = new Map((Array.isArray(before) ? before : []).map((m) => [m.id, countOf(m)]));
  const next = Array.isArray(after) ? after : [];
  if (next.length > SECTION_MAX && next.length > (Array.isArray(before) ? before.length : 0))
    return { kind: "sections", message: `A course can have up to ${SECTION_MAX} sections, so a new one wasn't added. Remove or merge a section first.` };
  for (const m of next) {
    const n = countOf(m);
    if (n > SECTION_LESSON_MAX && n > (prev.get(m.id) ?? 0))
      return { kind: "section", moduleId: m.id,
        message: `${sectionName(m)} can hold up to ${SECTION_LESSON_MAX} lessons, so nothing was changed. Put the lessons in another section, or move some out first.` };
  }
  return null;
}

/* How many more lessons a section can take (0 when it is full or already over). */
export function sectionRoom(modules, moduleId) {
  const m = (Array.isArray(modules) ? modules : []).find((x) => x.id === moduleId);
  return Math.max(0, SECTION_LESSON_MAX - countOf(m));
}

/* One-step writes. A course draft's first save (and "Keep mine") writes the draft and
   EVERY lesson in one transaction, and publishing copies them all to the live course in
   one transaction, so the course is never half saved or half published. What limits such
   a write is its total size, not the number of documents: Firestore refuses a request
   over 10 MiB (the local emulator over 4 MiB). ONE_STEP_WRITE_BYTES sits below both, and
   writeSizeRefusal estimates the size BEFORE anything is sent (JSON length plus a
   per-document allowance for paths and field tags), so an over-size course is refused
   with a clear message, nothing is written, and the editor keeps every change. */
export const ONE_STEP_WRITE_BYTES = Math.floor(3.5 * 1024 * 1024);
const DOC_ALLOWANCE = 512;
const utf8Length = (s) => new TextEncoder().encode(s).length;
export function approxWriteBytes(docs) {
  let n = 0;
  for (const d of docs || []) n += DOC_ALLOWANCE + utf8Length(JSON.stringify(d === undefined ? null : d));
  return n;
}
const mb = (bytes) => (bytes / (1024 * 1024)).toFixed(1);
/* null, or an Error with code "too-large" for `action` "save" | "publish". */
export function writeSizeRefusal(docs, action = "save", limit = ONE_STEP_WRITE_BYTES) {
  const bytes = approxWriteBytes(docs);
  if (bytes <= limit) return null;
  const message = action === "publish"
    ? `This course is too large to publish in one step (about ${mb(bytes)} MB; the most that can be published at once is ${mb(limit)} MB). Nothing was published. Shorten long lesson text or quizzes, or move some lessons into another course, then publish again.`
    : `This course is too large to save in one step (about ${mb(bytes)} MB; the most that can be saved at once is ${mb(limit)} MB). Nothing was saved and your changes are still here. Shorten long lesson text or quizzes, or move some lessons into another course, then try again.`;
  return Object.assign(new Error(message), { code: "too-large", bytes, limit });
}
