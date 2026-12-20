/* Course deletion orchestration: ordering, idempotent retry, and the guarantee
   that learning paths are never edited (so no completion is silently awarded).
   Run: node --test src/academyDeletion.test.js */
import { test } from "node:test";
import assert from "node:assert/strict";
import { runCourseDeletion, pathsReferencingCourse } from "./academyDeletion.js";
import { resolvePathItems, pathProgress } from "./academyProgress.js";

function fakeOps(over = {}) {
  const log = [];
  const state = { pending: {}, content: ["l1", "l2", "course"], progress: 3, attempts: 2, images: new Set(["academy/covers/c/v1.jpg", "academy/lessonThumbs/c/l1/v1.jpg"]) };
  const ops = {
    plan: async (id) => { log.push("plan"); return { exists: state.content.includes("course"), title: "Course C", contentRefs: [...state.content], images: [...state.images], pathsAffected: [{ id: "p1" }] }; },
    markPending: async (id, entry) => { log.push("markPending"); state.pending[id] = entry; },
    deleteContent: async (refs) => { log.push("deleteContent"); state.content = []; },
    deleteProgress: async () => { log.push("deleteProgress"); const n = state.progress; state.progress = 0; return n; },
    deleteAttempts: async () => { log.push("deleteAttempts"); const n = state.attempts; state.attempts = 0; return n; },
    deleteImage: async (p) => { log.push("deleteImage"); if (!state.images.has(p)) { const e = new Error("nf"); e.code = "storage/object-not-found"; throw e; } state.images.delete(p); },
    isNotFound: (e) => e && e.code === "storage/object-not-found",
    clearPending: async (id) => { log.push("clearPending"); delete state.pending[id]; },
    ...over,
  };
  return { ops, log, state };
}

test("happy path: pending is recorded first, content before learner records, pending cleared last", async () => {
  const { ops, log, state } = fakeOps();
  const r = await runCourseDeletion(ops, "c");
  assert.deepEqual(log.slice(0, 3), ["plan", "markPending", "deleteContent"]);
  assert.equal(log[log.length - 1], "clearPending");
  assert.deepEqual([r.contentDeleted, r.progressDeleted, r.attemptsDeleted, r.failedImages.length, r.pendingCleared], [true, 3, 2, 0, true]);
  assert.deepEqual(state.pending, {});
  assert.deepEqual(r.pathsAffected, [{ id: "p1" }], "affected paths are reported, not edited");
});

test("content deletion failure throws; the pending entry stays so the admin can retry; nothing else ran", async () => {
  const { ops, log, state } = fakeOps({ deleteContent: async () => { throw new Error("offline"); } });
  await assert.rejects(runCourseDeletion(ops, "c"), /offline/);
  assert.ok(state.pending.c, "pending recorded");
  assert.ok(!log.includes("deleteProgress"), "learner records untouched while the course still exists");
});

test("partial cleanup failure keeps the pending entry; a retry finishes it idempotently (images already gone count as done)", async () => {
  let fail = true;
  const { ops, state } = fakeOps({});
  const flaky = { ...ops, deleteAttempts: async () => { if (fail) throw new Error("quota"); return ops.deleteAttempts(); } };
  const first = await runCourseDeletion(flaky, "c");
  assert.deepEqual(first.errors, ["attempts"]);
  assert.equal(first.pendingCleared, false);
  assert.ok(state.pending.c);
  // retry: the course doc is gone, the plan finds no images — the pending entry's list is used
  fail = false;
  const retryOps = { ...flaky, plan: async () => ({ exists: false, title: "", contentRefs: [], images: [], pathsAffected: [] }) };
  const second = await runCourseDeletion(retryOps, "c", state.pending.c);
  assert.equal(second.pendingCleared, true);
  assert.equal(second.failedImages.length, 0, "images deleted on the first run are 'not found' now — that's success");
  assert.deepEqual(state.pending, {});
});

test("a real image failure is reported and keeps the pending entry", async () => {
  const { ops, state } = fakeOps({ deleteImage: async () => { throw new Error("denied"); } });
  const r = await runCourseDeletion(ops, "c");
  assert.equal(r.failedImages.length, 2);
  assert.equal(r.pendingCleared, false);
  assert.ok(state.pending.c);
});

test("paths are left referencing the deleted course → the step is unavailable and the path can NOT complete silently", () => {
  const me = { id: "u", role: "member", status: "approved" };
  const path = { items: [{ id: "a", type: "course", courseId: "gone", required: true, label: "Film it" }, { id: "b", type: "guide", guideId: "g", required: true }] };
  const ctx = { me, courses: { gone: null }, lessons: {}, guides: { g: { id: "g", title: "G", status: "published" } }, progressByCourse: {}, reviews: { g: { reviewed: true } }, hidden: [] };
  const s = pathProgress(resolvePathItems(path, ctx));
  assert.equal(s.completed, false);
  assert.equal(s.blocked, true, "everything available is done, but a required step is missing");
  assert.equal(s.unavailable, 1);
  assert.equal(s.percent, 50);
  assert.deepEqual(pathsReferencingCourse([{ id: "p", title: "P", status: "published", items: path.items }, { id: "q", items: [] }], "gone"), [{ id: "p", title: "P", status: "published", steps: 1 }]);
});

test("course deletion never deletes an image outside that course's own folders", async () => {
  const deleted = [];
  const ops = {
    plan: async () => ({ exists: true, title: "X", contentRefs: ["course"], images: ["academy/covers/x/v1.jpg", "academy/covers/seed-course-light/seed.png", "academy/lessonThumbs/x/l/v.jpg", "academy/purpose/v1.jpg"], pathsAffected: [] }),
    markPending: async () => {}, deleteContent: async () => {}, deleteProgress: async () => 0, deleteAttempts: async () => 0,
    deleteImage: async (p) => { deleted.push(p); }, clearPending: async () => {},
  };
  await runCourseDeletion(ops, "x");
  assert.deepEqual(deleted.sort(), ["academy/covers/x/v1.jpg", "academy/lessonThumbs/x/l/v.jpg"]);
});

const opsWith = (images, referencedElsewhere, deleted, cleared) => ({
  plan: async () => ({ exists: true, title: "X", contentRefs: ["course"], images, pathsAffected: [] }),
  markPending: async () => {}, deleteContent: async () => {}, deleteProgress: async () => 0, deleteAttempts: async () => 0,
  deleteImage: async (p) => { deleted.push(p); }, clearPending: async () => { cleared.push(true); }, referencedElsewhere,
});
test("deleting the OWNING course keeps its image while another course/draft still uses it", async () => {
  const deleted = [], cleared = [];
  const r = await runCourseDeletion(opsWith(["academy/covers/x/shared.jpg", "academy/covers/x/only-mine.jpg"],
    async (paths, id) => { assert.equal(id, "x"); return new Set(paths.filter((p) => p.endsWith("shared.jpg"))); }, deleted, cleared), "x");
  assert.deepEqual(deleted, ["academy/covers/x/only-mine.jpg"]);
  assert.deepEqual(r.keptShared, ["academy/covers/x/shared.jpg"]);
  assert.equal(r.pendingCleared, true, "a kept shared image is intentional, not a failure");
});
test("if the reference check can't run, NO image is deleted and the clean-up stays pending for a retry", async () => {
  const deleted = [], cleared = [];
  const r = await runCourseDeletion(opsWith(["academy/covers/x/a.jpg"], async () => { throw new Error("offline"); }, deleted, cleared), "x");
  assert.deepEqual(deleted, []);
  assert.deepEqual(r.failedImages, ["academy/covers/x/a.jpg"]);
  assert.equal(r.pendingCleared, false);
  assert.equal(r.contentDeleted, true);
});

/* ---- Finding 2.4: an image check that fails never clears the recovery work ---- */
import { REF, classifyImageRefs, PENDING_IMAGES_MAX } from "./academyDeletion.js";

const P1 = "academy/covers/x/a.jpg", P2 = "academy/lessonThumbs/x/l/b.jpg";
/* Ops with the REAL adapter's record semantics: markPending unions into the
   entry, settlePending removes only resolved paths and drops the entry only
   when complete and empty. `status` decides each path's reference outcome. */
function recordOps({ images = [P1], status = () => REF.UNREFERENCED, storage = new Set(images), extra = {} } = {}) {
  const log = [], deleted = [];
  const state = { pending: {}, storage };
  const ops = {
    plan: async () => { log.push("plan"); return { exists: true, title: "X", contentRefs: ["course"], images: [...images], pathsAffected: [] }; },
    markPending: async (id, entry) => {
      log.push("markPending");
      const prev = state.pending[id];
      state.pending[id] = { title: entry.title, images: [...new Set([...(prev?.images || []), ...entry.images])] };
    },
    deleteContent: async () => { log.push("deleteContent"); },
    deleteProgress: async () => 0, deleteAttempts: async () => 0,
    referenceStatus: async (paths) => { log.push(`check:${paths.join(",")}`); return new Map(paths.map((p) => [p, status(p)])); },
    deleteImage: async (p) => {
      log.push(`delete:${p}`);
      if (!state.storage.has(p)) throw Object.assign(new Error("nf"), { code: "storage/object-not-found" });
      state.storage.delete(p); deleted.push(p);
    },
    isNotFound: (e) => e && e.code === "storage/object-not-found",
    settlePending: async (id, { resolved, complete }) => {
      log.push("settlePending");
      const prev = state.pending[id];
      if (!prev) return complete;
      const remaining = prev.images.filter((p) => !resolved.includes(p));
      if (complete && !remaining.length) { delete state.pending[id]; return true; }
      state.pending[id] = { ...prev, images: remaining };
      return false;
    },
    ...extra,
  };
  return { ops, log, state, deleted };
}

test("2.4: a failed reference check keeps the image AND its recovery entry; the result says so", async () => {
  const { ops, state, deleted } = recordOps({ status: () => REF.UNKNOWN });
  const r = await runCourseDeletion(ops, "x");
  assert.deepEqual(deleted, [], "nothing deleted without a confirmed answer");
  assert.deepEqual(r.unverifiedImages, [P1]);
  assert.deepEqual(r.keptShared, [], "an unknown result is never reported as 'kept because shared'");
  assert.equal(r.pendingCleared, false);
  assert.deepEqual(state.pending.x.images, [P1], "still recorded for Retry clean-up");
});

test("2.4: the real resolver's old contract (a failure folded into the 'keep' set) can't clear pending any more: a thrown check is UNKNOWN", async () => {
  const { ops, state } = recordOps({ extra: { referenceStatus: async () => { throw new Error("unavailable"); } } });
  const r = await runCourseDeletion(ops, "x");
  assert.equal(r.pendingCleared, false);
  assert.deepEqual(state.pending.x.images, [P1]);
});

test("2.4: a missing or unrecognised status for a path counts as UNKNOWN", async () => {
  for (const bad of [async () => new Map(), async () => new Map([[P1, "maybe"]]), async () => null, async () => ({})]) {
    const { ops, state, deleted } = recordOps({ extra: { referenceStatus: bad } });
    const r = await runCourseDeletion(ops, "x");
    assert.deepEqual(deleted, []);
    assert.deepEqual(r.unverifiedImages, [P1]);
    assert.deepEqual(state.pending.x.images, [P1]);
  }
});

test("2.4: a partial failure: the confirmed-unused image is deleted, only the unknown one stays pending", async () => {
  const { ops, state, deleted } = recordOps({ images: [P1, P2], status: (p) => (p === P1 ? REF.UNKNOWN : REF.UNREFERENCED) });
  const r = await runCourseDeletion(ops, "x");
  assert.deepEqual(deleted, [P2]);
  assert.deepEqual(r.deletedImages, [P2]);
  assert.equal(r.pendingCleared, false);
  assert.deepEqual(state.pending.x.images, [P1]);
});

test("2.4: a Storage delete failure stays pending; 'already gone' counts as done", async () => {
  const fail = recordOps({ extra: { deleteImage: async () => { throw Object.assign(new Error("denied"), { code: "storage/unauthorized" }); } } });
  const r1 = await runCourseDeletion(fail.ops, "x");
  assert.deepEqual(r1.failedImages, [P1]); assert.deepEqual(r1.unverifiedImages, []);
  assert.equal(r1.pendingCleared, false); assert.deepEqual(fail.state.pending.x.images, [P1]);
  const gone = recordOps({ storage: new Set() });
  const r2 = await runCourseDeletion(gone.ops, "x");
  assert.deepEqual(r2.alreadyAbsent, [P1]); assert.equal(r2.pendingCleared, true); assert.deepEqual(gone.state.pending, {});
});

test("2.4: Retry after an unknown check: once the server confirms it's unused, it's deleted and the entry cleared", async () => {
  let answer = REF.UNKNOWN;
  const { ops, state, deleted } = recordOps({ status: () => answer });
  const first = await runCourseDeletion(ops, "x");
  assert.equal(first.pendingCleared, false);
  answer = REF.UNREFERENCED;
  const retryOps = { ...ops, plan: async () => ({ exists: false, title: "", contentRefs: [], images: [], pathsAffected: [] }) };
  const second = await runCourseDeletion(retryOps, "x", state.pending.x);
  assert.deepEqual(deleted, [P1]);
  assert.equal(second.pendingCleared, true);
  assert.deepEqual(state.pending, {});
});

test("2.4: a reference added during the clean-up is respected: each image is checked AFTER the content deletion, right before its own delete", async () => {
  let answer = REF.UNKNOWN;
  const { ops, state, log, deleted } = recordOps({ images: [P1, P2], status: () => answer });
  await runCourseDeletion(ops, "x");
  answer = REF.REFERENCED;                         // another course now uses them
  const second = await runCourseDeletion(ops, "x", state.pending.x);
  assert.deepEqual(deleted, []);
  assert.deepEqual(second.keptShared.sort(), [P1, P2].sort());
  assert.equal(second.pendingCleared, true, "a confirmed reference resolves the item: it's in use, not orphaned");
  // ordering within one run
  const { ops: o2, log: l2 } = recordOps({ images: [P1, P2] });
  await runCourseDeletion(o2, "x");
  const at = (x) => l2.indexOf(x);
  assert.ok(at("deleteContent") < at(`check:${P1}`));
  assert.equal(at(`delete:${P1}`), at(`check:${P1}`) + 1, "check immediately precedes its delete");
  assert.equal(at(`delete:${P2}`), at(`check:${P2}`) + 1);
  assert.ok(log.length > 0);
});

test("2.4: the recovery record never silently drops items (earlier leftovers, concurrent additions)", async () => {
  const Q = "academy/covers/x/q-left-by-an-earlier-run.jpg", R = "academy/covers/x/r-added-concurrently.jpg";
  const { ops, state } = recordOps({ status: (p) => (p === P1 ? REF.UNREFERENCED : REF.UNKNOWN) });
  state.pending.x = { title: "X", images: [Q] };   // re-run WITHOUT passing `pending`
  const withConcurrent = { ...ops, deleteContent: async () => { state.pending.x.images.push(R); } };
  const r = await runCourseDeletion(withConcurrent, "x");
  assert.equal(r.pendingCleared, false);
  assert.ok(state.pending.x.images.includes(Q), "the earlier leftover is still recorded");
  assert.ok(state.pending.x.images.includes(R), "the concurrently added item survives");
  assert.ok(!state.pending.x.images.includes(P1), "only what this run resolved leaves the record");
  // invariant over a small matrix: final ⊇ candidates − resolved
  const outcomes = [REF.REFERENCED, REF.UNREFERENCED, REF.UNKNOWN];
  for (const a of outcomes) for (const b of outcomes) {
    const m = recordOps({ images: [P1, P2], status: (p) => (p === P1 ? a : b) });
    const rep = await runCourseDeletion(m.ops, "x");
    const resolved = new Set([...rep.deletedImages, ...rep.alreadyAbsent, ...rep.keptShared]);
    const left = m.state.pending.x?.images || [];
    for (const p of [P1, P2]) if (!resolved.has(p)) assert.ok(left.includes(p), `${a}/${b}: ${p} unresolved but dropped`);
    assert.equal(rep.pendingCleared, [a, b].every((o) => o !== REF.UNKNOWN));
  }
});

test("2.4: more images than one entry may hold → refused before anything is deleted (no silent truncation)", async () => {
  const many = Array.from({ length: PENDING_IMAGES_MAX + 1 }, (_, i) => `academy/covers/x/${i}.jpg`);
  const { ops, log } = recordOps({ images: many });
  await assert.rejects(runCourseDeletion(ops, "x"), (e) => e.code === "too-many-images");
  assert.ok(!log.includes("deleteContent") && !log.some((l) => l.startsWith("delete:")));
});

test("2.4: classifyImageRefs — references, ownership, and fail-closed on failed/cached/missing results", () => {
  const ok = (docs = []) => ({ ok: true, fromCache: false, docs });
  const base = () => ({ courses: ok(), courseDrafts: ok(), lessons: ok(), guides: ok(), guideDrafts: ok(), paths: ok(), categories: ok() });
  const c = { courseId: "x" };
  assert.equal(classifyImageRefs(base(), c), REF.UNREFERENCED);
  assert.equal(classifyImageRefs({ ...base(), courses: ok([{ id: "x" }]), courseDrafts: ok([{ id: "x" }]) }, c), REF.UNREFERENCED, "own cover / draft");
  assert.equal(classifyImageRefs({ ...base(), courses: ok([{ id: "y" }]) }, c), REF.REFERENCED);
  assert.equal(classifyImageRefs({ ...base(), courseDrafts: ok([{ id: "y" }]) }, c), REF.REFERENCED);
  assert.equal(classifyImageRefs({ ...base(), lessons: ok([{ id: "l1", ownerId: "x" }]) }, c), REF.UNREFERENCED, "own lesson");
  assert.equal(classifyImageRefs({ ...base(), lessons: ok([{ id: "l1", ownerId: "y" }]) }, c), REF.REFERENCED, "another course's lesson");
  assert.equal(classifyImageRefs({ ...base(), guides: ok([{ id: "g" }]) }, { courseId: null, guideId: "g" }), REF.UNREFERENCED, "own guide");
  assert.equal(classifyImageRefs({ ...base(), guideDrafts: ok([{ id: "h" }]) }, { courseId: null, guideId: "g" }), REF.REFERENCED);
  assert.equal(classifyImageRefs({ ...base(), guides: ok([{ id: "g" }]) }, c), REF.REFERENCED, "any guide, when deleting a course");
  assert.equal(classifyImageRefs({ ...base(), paths: ok([{ id: "p" }]) }, c), REF.REFERENCED);
  assert.equal(classifyImageRefs({ ...base(), categories: ok([{ id: "cat" }]) }, c), REF.REFERENCED);
  assert.equal(classifyImageRefs({ ...base(), lessons: { ok: false, fromCache: false, docs: [] } }, c), REF.UNKNOWN, "failed query");
  assert.equal(classifyImageRefs({ ...base(), paths: { ok: true, fromCache: true, docs: [] } }, c), REF.UNKNOWN, "answered from the cache");
  const { categories, ...missing } = base();
  assert.equal(classifyImageRefs(missing, c), REF.UNKNOWN, "missing query");
  assert.equal(classifyImageRefs(null, c), REF.UNKNOWN);
});
