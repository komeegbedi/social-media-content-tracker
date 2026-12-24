/* Finding 2.4 — the REAL deleteCourseHard / deleteGuideHard with an in-memory
   Firestore + Storage (synthetic data). A reference check that fails, or that
   could only be answered from the local cache, must never delete an image,
   never clear the course's pending clean-up entry, and never be reported as
   "kept because shared". The pending entry is added to, never replaced.
   Run: npm run test:ui */
import { describe, test, expect, vi, beforeEach } from "vitest";

const fx = vi.hoisted(() => {
  const DEL = { __op: "delete" }, TS = { __op: "ts" };
  const store = new Map();                 // path → data (the server)
  const storage = new Set();               // Storage object paths
  const ctl = { failQuery: () => false, offline: false, cacheHides: new Set(), serverReads: 0, cacheReads: 0 };
  const segs = (p) => p.split("/");
  const refOf = (path) => {
    const s = segs(path);
    return { path, id: s[s.length - 1], parent: { id: s[s.length - 2], parent: s.length > 2 ? refOf(s.slice(0, -2).join("/")) : null } };
  };
  const get = (o, dotted) => dotted.split(".").reduce((v, k) => (v == null ? undefined : v[k]), o);
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const snapOf = (path) => ({ exists: () => store.has(path), id: refOf(path).id, ref: refOf(path), data: () => (store.has(path) ? clone(store.get(path)) : undefined) });
  const docsFor = (q) => [...store.keys()].filter((p) => {
    const s = segs(p);
    if (s.length % 2) return false;
    const inColl = q.group ? s[s.length - 2] === q.group : s.slice(0, -1).join("/") === q.coll;
    return inColl && (!q.field || get(store.get(p), q.field) === q.value);
  }).map(snapOf);
  const merge = (a, b) => {
    const out = { ...(a || {}) };
    for (const [k, v] of Object.entries(b)) {
      if (v === DEL) delete out[k];
      else if (v === TS) out[k] = Date.now();
      else if (v && typeof v === "object" && !Array.isArray(v)) out[k] = merge(out[k], v);
      else out[k] = clone(v);
    }
    return out;
  };
  const setAt = (o, path, v) => {
    const ks = path.slice(0, -1); let cur = o;
    for (const k of ks) { cur[k] = cur[k] && typeof cur[k] === "object" ? cur[k] : {}; cur = cur[k]; }
    const last = path[path.length - 1];
    if (v === DEL) delete cur[last]; else cur[last] = v === TS ? Date.now() : clone(v);
  };
  class FieldPath { constructor(...s) { this.segments = s; } }
  const update = (path, args) => {
    if (!store.has(path)) throw Object.assign(new Error("not found"), { code: "not-found" });
    const d = clone(store.get(path));
    const pairs = args.length === 1 ? Object.entries(args[0]).map(([k, v]) => [k.split("."), v]) : [];
    for (let i = 0; args.length > 1 && i < args.length; i += 2) pairs.push([args[i] instanceof FieldPath ? args[i].segments : String(args[i]).split("."), args[i + 1]]);
    for (const [k, v] of pairs) setAt(d, k, v);
    store.set(path, d);
  };
  const run = (q, fromServer) => {
    if (fromServer) { ctl.serverReads++; if (ctl.offline) return Promise.reject(Object.assign(new Error("offline"), { code: "unavailable" })); }
    else ctl.cacheReads++;
    if (ctl.failQuery(q)) return Promise.reject(Object.assign(new Error("unavailable"), { code: "unavailable" }));
    let docs = docsFor(q);
    if (!fromServer) docs = docs.filter((d) => !ctl.cacheHides.has(d.ref.path));   // the local cache hasn't seen these
    return Promise.resolve({ docs, size: docs.length, empty: !docs.length, metadata: { fromCache: !fromServer } });
  };
  return { DEL, TS, store, storage, ctl, refOf, snapOf, merge, update, run, FieldPath };
});

vi.mock("firebase/firestore", () => ({
  doc: (_db, ...path) => fx.refOf(path.join("/")),
  collection: (_db, ...path) => ({ coll: path.join("/") }),
  collectionGroup: (_db, id) => ({ group: id }),
  where: (field, _op, value) => ({ field, value }),
  query: (base, w) => ({ ...base, ...(w || {}) }),
  getDoc: async (ref) => fx.snapOf(ref.path),
  getDocs: (q) => fx.run(q, false),
  getDocsFromServer: (q) => fx.run(q, true),
  setDoc: async (ref, data, opts) => { fx.store.set(ref.path, opts?.merge ? fx.merge(fx.store.get(ref.path), data) : fx.merge({}, data)); },
  updateDoc: async (ref, ...args) => fx.update(ref.path, args),
  deleteDoc: async (ref) => { fx.store.delete(ref.path); },
  writeBatch: () => { const ops = []; return { delete: (r) => ops.push(() => fx.store.delete(r.path)), set: (r, d) => ops.push(() => fx.store.set(r.path, fx.merge({}, d))), update: (r, ...a) => ops.push(() => fx.update(r.path, a)), commit: async () => ops.forEach((f) => f()) }; },
  runTransaction: async (_db, fn) => fn({
    get: async (ref) => fx.snapOf(ref.path),
    set: (ref, data, opts) => { fx.store.set(ref.path, opts?.merge ? fx.merge(fx.store.get(ref.path), data) : fx.merge({}, data)); },
    update: (ref, ...args) => fx.update(ref.path, args),
    delete: (ref) => fx.store.delete(ref.path),
  }),
  serverTimestamp: () => fx.TS,
  deleteField: () => fx.DEL,
  FieldPath: fx.FieldPath,
  arrayUnion: (...v) => v,
  onSnapshot: () => () => {},
}));
vi.mock("firebase/storage", () => ({
  ref: (_s, p) => ({ p }),
  deleteObject: async (r) => { if (!fx.storage.has(r.p)) throw Object.assign(new Error("nf"), { code: "storage/object-not-found" }); fx.storage.delete(r.p); },
  getBlob: () => new Promise(() => {}),
}));
vi.mock("./firebase", () => ({ db: {}, callFunction: vi.fn(), getStorageInstance: async () => ({}) }));
vi.mock("./logging", () => ({ logIssue: vi.fn(), reportIssue: vi.fn() }));

import { deleteCourseHard, deleteGuideHard } from "./academyData.js";

const me = { id: "admin1" };
const P = "academy/covers/x/a.jpg";
const PENDING = "academySettings/pendingCleanup";
const lessonsCheck = (q) => q.group === "lessons" && q.field === "thumb.path";
beforeEach(() => {
  fx.store.clear(); fx.storage.clear();
  Object.assign(fx.ctl, { failQuery: () => false, offline: false, cacheHides: new Set(), serverReads: 0, cacheReads: 0 });
  fx.store.set("courses/x", { title: "X", status: "draft", cover: { path: P } });
  fx.storage.add(P);
});
const pendingEntry = (id = "x") => fx.store.get(PENDING)?.courses?.[id];

describe("course deletion: a reference check that can't complete", () => {
  test("first delete: the image is kept, the pending entry keeps it, and the result is not 'cleared'", async () => {
    fx.ctl.failQuery = lessonsCheck;
    const r = await deleteCourseHard(me, "x");
    expect(fx.store.has("courses/x")).toBe(false);          // the course itself is gone
    expect(fx.storage.has(P)).toBe(true);
    expect(r.pendingCleared).toBe(false);
    expect(r.keptShared).toEqual([]);
    expect(pendingEntry()?.images).toEqual([P]);
  });

  test("Retry clean-up with the same failure leaves the entry for the next retry", async () => {
    fx.store.delete("courses/x");                            // an earlier run already deleted the content
    fx.store.set(PENDING, { courses: { x: { title: "X", images: [P], at: 1 } } });
    fx.ctl.failQuery = lessonsCheck;
    const r = await deleteCourseHard(me, "x", pendingEntry());
    expect(r.pendingCleared).toBe(false);
    expect(pendingEntry()?.images).toEqual([P]);
    expect(fx.storage.has(P)).toBe(true);
  });

  test("offline: nothing is deleted and the entry stays", async () => {
    fx.ctl.offline = true;
    const r = await deleteCourseHard(me, "x");
    expect(fx.storage.has(P)).toBe(true);
    expect(r.pendingCleared).toBe(false);
    expect(pendingEntry()?.images).toEqual([P]);
  });

  test("a stale local cache can't approve a delete: references are read from the server", async () => {
    fx.store.set("courses/y/lessons/l1", { title: "Uses x's cover", thumb: { path: P } });
    fx.ctl.cacheHides = new Set(["courses/y/lessons/l1"]);  // the cache hasn't seen that lesson
    const r = await deleteCourseHard(me, "x");
    expect(fx.storage.has(P)).toBe(true);
    expect(r.keptShared).toEqual([P]);
  });

  test("an earlier run's leftovers are added to, never replaced", async () => {
    const Q = "academy/lessonThumbs/x/old/v1.jpg";
    fx.store.set(PENDING, { courses: { x: { title: "X", images: [Q], at: 1 } } });
    fx.storage.add(Q);
    fx.ctl.failQuery = lessonsCheck;
    await deleteCourseHard(me, "x");                         // run WITHOUT passing the pending entry
    expect(pendingEntry()?.images.sort()).toEqual([P, Q].sort());
  });
});

describe("course deletion: confirmed answers still finish the job", () => {
  test("unused → deleted and the entry cleared; used by another course → kept and cleared; already gone → cleared", async () => {
    const r1 = await deleteCourseHard(me, "x");
    expect(fx.storage.has(P)).toBe(false);
    expect(r1.pendingCleared).toBe(true);
    expect(pendingEntry()).toBeUndefined();

    fx.store.set("courses/x", { title: "X", cover: { path: P } }); fx.storage.add(P);
    fx.store.set("courseDrafts/z", { title: "Z", cover: { path: P } });
    const r2 = await deleteCourseHard(me, "x");
    expect(fx.storage.has(P)).toBe(true);
    expect(r2.keptShared).toEqual([P]);
    expect(r2.pendingCleared).toBe(true);

    fx.store.delete("courseDrafts/z"); fx.storage.clear();
    fx.store.set("courses/x", { title: "X", cover: { path: P } });
    const r3 = await deleteCourseHard(me, "x");
    expect(r3.alreadyAbsent).toEqual([P]);
    expect(r3.pendingCleared).toBe(true);
  });
});

describe("guide deletion: a reference check that can't complete", () => {
  test("the thumbnail is kept and reported as not cleaned up (never 'kept because shared')", async () => {
    const T = "academy/guideThumbs/g/t.jpg";
    fx.store.set("guides/g", { title: "G", thumb: { path: T } });
    fx.storage.add(T);
    fx.ctl.failQuery = (q) => q.coll === "guides" && q.field === "thumb.path";
    const r = await deleteGuideHard(me, "g");
    expect(fx.store.has("guides/g")).toBe(false);
    expect(fx.storage.has(T)).toBe(true);
    expect(r.pendingCleared).toBe(false);
    expect(r.keptShared).toEqual([]);
    expect(r.unverifiedImages).toEqual([T]);
  });
});
