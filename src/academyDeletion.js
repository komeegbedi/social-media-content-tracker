/* IFC Creative Academy — permanent course deletion, as an idempotent,
   retryable sequence (pure orchestration; Firebase operations are injected so
   the failure/retry behaviour is unit-tested).

     1. plan        what exists: the course, its content docs, app-owned images
     2. markPending ADD this run's images to the course's entry in
                    academySettings/pendingCleanup (never replacing what an
                    earlier run left there) BEFORE anything is deleted, so a
                    failure later is visible and retryable from the Academy
                    workspace page
     3. content     lessons, comments, quiz keys, then the course doc (last).
                    A failure here throws: the course still exists, nothing is
                    half-hidden, and running the delete again resumes.
     4. learner records   progress + quiz attempts for the course (rules allow
                    this only once the course doc is gone)
     5. images      app-owned uploads only. Each is checked (server reads only)
                    right before it's deleted, with three outcomes:
                      referenced elsewhere → kept, and done with
                      unreferenced         → deleted ("not found" = done)
                      unknown (the check failed, or answered from the cache)
                                           → NOT deleted, and stays pending
                    Provider-hosted thumbnails are never touched.
     6. settlePending     remove from the entry only the images this run
                    resolved; the entry itself goes ONLY when 4 and 5 fully
                    succeeded and nothing is left in it.

   Learning paths are deliberately NOT edited. A step pointing at the deleted
   course resolves as "unavailable", which BLOCKS path completion until an
   editor updates the path — removing the step silently could award a path
   completion the learner never earned. */

/* Where an image is used. UNKNOWN never allows a delete. */
export const REF = Object.freeze({ REFERENCED: "referenced", UNREFERENCED: "unreferenced", UNKNOWN: "unknown" });
const REF_QUERIES = ["courses", "courseDrafts", "lessons", "guides", "guideDrafts", "paths", "categories"];
/* Classify one image path from the results of the reference queries:
   results[k] = { ok, fromCache, docs: [{ id, ownerId? }] } for each key in
   REF_QUERIES (ownerId: a lesson's course id). Any query that failed, is
   missing, or was answered from the local cache → UNKNOWN (fail closed). The
   course or guide being deleted doesn't count as a reference to its own image. */
export function classifyImageRefs(results, { courseId = null, guideId = null } = {}) {
  if (!results || REF_QUERIES.some((k) => !results[k] || results[k].ok !== true || results[k].fromCache !== false || !Array.isArray(results[k].docs))) return REF.UNKNOWN;
  const other = (d, own) => own == null || d.id !== own;
  const hit = results.courses.docs.some((d) => other(d, courseId)) || results.courseDrafts.docs.some((d) => other(d, courseId))
    || results.lessons.docs.some((d) => (d.ownerId ?? d.id) !== courseId)
    || results.guides.docs.some((d) => other(d, guideId)) || results.guideDrafts.docs.some((d) => other(d, guideId))
    || results.paths.docs.length > 0 || results.categories.docs.length > 0;
  return hit ? REF.REFERENCED : REF.UNREFERENCED;
}

/* Most images one pending entry may hold; a course past it is refused BEFORE
   anything is deleted, never silently truncated. */
export const PENDING_IMAGES_MAX = 1000;

export async function runCourseDeletion(ops, courseId, pending = null) {
  const report = {
    contentDeleted: false, progressDeleted: 0, attemptsDeleted: 0,
    deletedImages: [], alreadyAbsent: [], keptShared: [], unverifiedImages: [],
    failedImages: [],      // every image NOT cleaned up (unverified ones included)
    errors: [], pendingCleared: false, pathsAffected: [],
  };
  const plan = await ops.plan(courseId);
  // only this course's own upload folders (never a shared/foreign reference)
  const own = (p) => !!p && (String(p).startsWith(`academy/covers/${courseId}/`) || String(p).startsWith(`academy/lessonThumbs/${courseId}/`));
  const candidates = [...new Set([...(plan.images || []), ...((pending && pending.images) || [])])].filter(own);
  if (candidates.length > PENDING_IMAGES_MAX) throw Object.assign(new Error("This course has too many images to delete in one go."), { code: "too-many-images" });
  report.pathsAffected = plan.pathsAffected || [];
  const title = plan.title || (pending && pending.title) || courseId;
  await ops.markPending(courseId, { title, images: candidates });
  if (plan.contentRefs && plan.contentRefs.length) await ops.deleteContent(plan.contentRefs);   // throws → retry later
  report.contentDeleted = true;
  try { report.progressDeleted = await ops.deleteProgress(courseId); } catch { report.errors.push("progress"); }
  try { report.attemptsDeleted = await ops.deleteAttempts(courseId); } catch { report.errors.push("attempts"); }
  const resolved = [];
  for (const p of candidates) {
    const status = await referenceStatusOf(ops, p, courseId);
    if (status === REF.REFERENCED) { report.keptShared.push(p); resolved.push(p); continue; }
    if (status !== REF.UNREFERENCED) { report.unverifiedImages.push(p); report.failedImages.push(p); continue; }
    try { await ops.deleteImage(p); report.deletedImages.push(p); resolved.push(p); }
    catch (e) {
      if (ops.isNotFound && ops.isNotFound(e)) { report.alreadyAbsent.push(p); resolved.push(p); }
      else report.failedImages.push(p);
    }
  }
  const complete = !report.errors.length && !report.failedImages.length;
  report.pendingCleared = await settle(ops, courseId, { title, resolved, unresolved: report.failedImages, complete });
  return report;
}

/* One path's status, checked right before its delete (so a reference added
   while the course's own docs were being deleted is still seen). Anything but
   a clear answer — a thrown error, a missing or unrecognised value — is UNKNOWN. */
async function referenceStatusOf(ops, p, courseId) {
  try {
    if (ops.referenceStatus) {
      const m = await ops.referenceStatus([p], courseId);
      const v = m && typeof m.get === "function" ? m.get(p) : undefined;
      return v === REF.REFERENCED || v === REF.UNREFERENCED ? v : REF.UNKNOWN;
    }
    if (ops.referencedElsewhere) {
      const keep = await ops.referencedElsewhere([p], courseId);
      if (!keep || typeof keep.has !== "function") return REF.UNKNOWN;
      return keep.has(p) ? REF.REFERENCED : REF.UNREFERENCED;
    }
    return REF.UNREFERENCED;   // no check injected (unit tests of the other steps)
  } catch { return REF.UNKNOWN; }
}

/* Reconcile the pending entry: true only when it was removed. */
async function settle(ops, courseId, { title, resolved, unresolved, complete }) {
  if (ops.settlePending) return (await ops.settlePending(courseId, { resolved, complete })) === true;
  // simple injected ops (tests): clear when complete, else record what's left
  if (complete) { await ops.clearPending(courseId); return true; }
  await ops.markPending(courseId, { title, images: unresolved, replace: true });
  return false;
}

/* Which learning paths reference a course (any step type) — shown in the
   delete confirmation so the effect on paths is explicit. */
export const pathsReferencingCourse = (paths, courseId) =>
  (paths || []).filter((p) => (p.items || []).some((it) => it.courseId === courseId))
    .map((p) => ({ id: p.id, title: p.title, status: p.status, steps: (p.items || []).filter((it) => it.courseId === courseId).length }));
