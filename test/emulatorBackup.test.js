/* Local data safety boundaries (scripts/emulatorBackup.js). Run: node --test test/emulatorBackup.test.js */
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import {
  assertSafeBackupRoot, assertSafeCleanupTarget, planRetention, snapshotName, parseSnapshotName, compareManifests, DEFAULT_BACKUP_ROOT, isInside,
  finalSnapshotName, isStagingName, exportLooksComplete, promoteExport, pickRestorePoint, createStopper,
  settleWithin, waitForReady, waitForExit, stopChild, hasExited, authFingerprint, parseManifest,
} from "../scripts/emulatorBackup.js";

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

test("backups may not live anywhere a restart or the test tooling clears, nor inside the repo", () => {
  for (const bad of ["/tmp/ifc", "/private/tmp/claude-501/x", path.join(os.tmpdir(), "ifc-backups"), path.join(REPO, ".emulator-test-tmp", "b"), path.join(REPO, "backups"), "relative/dir"])
    assert.throws(() => assertSafeBackupRoot(bad, REPO), undefined, bad);
  assert.throws(() => assertSafeBackupRoot("/", REPO), /overlaps/, "a root that CONTAINS a volatile folder is refused too");
  assert.equal(assertSafeBackupRoot(DEFAULT_BACKUP_ROOT, REPO), path.resolve(os.homedir(), "IFC-local-backups"));
});

test("test cleanup may remove only its own private temp folder, never the backup root", () => {
  const own = fs.mkdtempSync(path.join(os.tmpdir(), "ifcemu-"));
  try { assert.equal(assertSafeCleanupTarget(own), own); } finally { fs.rmSync(own, { recursive: true, force: true }); }
  const backup = path.join(os.homedir(), "IFC-local-backups");
  for (const bad of [backup, path.join(backup, "dev-emulators"), os.tmpdir(), path.join(os.tmpdir(), "other-folder"), path.join(REPO, ".emulator-test-tmp"), "/private/tmp/ifcemu-x"])
    assert.throws(() => assertSafeCleanupTarget(bad, { backup }), /refusing/, bad);
  // a backup root placed (wrongly) in the temp dir is still protected from cleanup
  const odd = path.join(os.tmpdir(), "ifcemu-backups");
  assert.throws(() => assertSafeCleanupTarget(odd, { backup: odd }), /overlaps the backup root/);
});

test("the test runner's cleanup goes through the guard", () => {
  const src = fs.readFileSync(path.join(REPO, "scripts", "emulator-test.mjs"), "utf8");
  assert.match(src, /fs\.rmSync\(assertSafeCleanupTarget\(tmp\)/);
  assert.doesNotMatch(src.replace(/fs\.rmSync\(assertSafeCleanupTarget\(tmp\)/, ""), /fs\.rmSync\(/, "no other deletion in the test runner");
});

test("dev, test, review and restore-verification emulators never share ports", async () => {
  const dev = Object.values(JSON.parse(fs.readFileSync(path.join(REPO, "firebase.json"), "utf8")).emulators || {}).map((e) => e && e.port).filter(Boolean);
  const { TEST_PORTS } = await import("../scripts/emulator-test.mjs");
  const { VERIFY_PORTS } = await import("../scripts/emulator-backup.mjs");
  const REVIEW = [4430, 4530, 9590, 8390, 9400, 5390, 9690, 8395, 9790];   // .emulator-test-tmp/review (docs/local-data-safety.md)
  const sets = { dev, test: Object.values(TEST_PORTS), verify: Object.values(VERIFY_PORTS), review: REVIEW };
  const names = Object.keys(sets);
  for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
    const shared = sets[names[i]].filter((p) => sets[names[j]].includes(p));
    assert.deepEqual(shared, [], `${names[i]} and ${names[j]} share ${shared}`);
  }
});

test("snapshot names are timestamped and typed; nothing else counts as a snapshot", () => {
  const n = snapshotName("periodic", new Date("2026-11-17T02:10:57.123Z"));
  assert.equal(n, "20261117T021057Z-periodic");
  assert.deepEqual(parseSnapshotName(n), { stamp: "20261117T021057Z", kind: "periodic" });
  for (const x of ["export", "20261117T021057Z-periodic.partial", "backup2", "20261117T021057Z-other"]) assert.equal(parseSnapshotName(x), null, x);
  assert.throws(() => snapshotName("weekly"));
});

test("retention never removes manual, pre-restart, unverified or foreign folders, and always leaves verified ones", () => {
  const e = [];
  for (let h = 0; h < 20; h++) e.push({ name: `202611${String(10 + Math.floor(h / 10)).padStart(2, "0")}T${String(h % 10).padStart(2, "0")}0000Z-periodic`, verified: true });
  e.push({ name: "20261101T000000Z-manual", verified: true }, { name: "20261101T010000Z-pre-restart", verified: false }, { name: "20261101T020000Z-periodic", verified: false }, { name: "backup2", verified: true });
  const { remove } = planRetention(e, { keep: 12 });
  assert.equal(remove.length, 8, "20 verified periodic → keep the newest 12");
  for (const keep of ["20261101T000000Z-manual", "20261101T010000Z-pre-restart", "20261101T020000Z-periodic", "backup2"]) assert.ok(!remove.includes(keep), keep);
  const newest12 = e.filter((x) => /periodic$/.test(x.name) && x.verified).map((x) => x.name).sort().reverse().slice(0, 12);
  for (const n of newest12) assert.ok(!remove.includes(n));
  // with few verified snapshots nothing is removed
  assert.deepEqual(planRetention([{ name: "20261101T000000Z-periodic", verified: true }, { name: "20261102T000000Z-periodic", verified: true }], { keep: 1 }).remove, []);
  assert.ok(isInside("/a/b/c", "/a/b") && !isInside("/a/bc", "/a/b"));
});

test("manifest comparison reports every difference", () => {
  const m = { firestore: { docs: 3, byCollection: { a: 2, b: 1 }, digest: "x" }, auth: { users: 2, digest: "a1", digestV2: "a2" }, storage: { objects: 1, digest: "s" } };
  assert.deepEqual(compareManifests(m, structuredClone(m)), []);
  const n = structuredClone(m); n.firestore.docs = 2; n.firestore.byCollection.b = 0; n.firestore.digest = "y"; n.auth.users = 1; n.auth.digestV2 = "b2"; n.storage.objects = 0; n.storage.digest = "t";
  assert.equal(compareManifests(m, n).length, 7, "every dimension, Auth content included");
});

/* ===== Finding 2.1 — shutdown exports must rank by COMPLETION, never by session start ===== */
const at = (iso) => new Date(iso);
const tmpRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), "ifcbackup-test-"));   // isolated; removed by each test
function fakeExport(dir, { parts = ["firestore", "auth", "storage"], metadata } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const meta = { version: "13.35.1" };
  if (parts.includes("firestore")) { meta.firestore = { version: "x", path: "firestore_export", metadata_file: "firestore_export/firestore_export.overall_export_metadata" }; fs.mkdirSync(path.join(dir, "firestore_export")); fs.writeFileSync(path.join(dir, meta.firestore.metadata_file), "m"); }
  if (parts.includes("auth")) { meta.auth = { version: "x", path: "auth_export" }; fs.mkdirSync(path.join(dir, "auth_export")); fs.writeFileSync(path.join(dir, "auth_export", "accounts.json"), "{}"); }
  if (parts.includes("storage")) { meta.storage = { version: "x", path: "storage_export" }; fs.mkdirSync(path.join(dir, "storage_export")); }
  fs.writeFileSync(path.join(dir, "firebase-export-metadata.json"), metadata !== undefined ? metadata : JSON.stringify(meta));
}
const snapshotTree = (d) => fs.readdirSync(d).sort().map((n) => [n, fs.readdirSync(path.join(d, n)).sort().join(",")]);

test("2.1 a shutdown export finishing after a session's periodic snapshots sorts NEWEST and is the restore point", () => {
  const periodics = ["10:10", "10:20", "11:00", "11:50"].map((t) => snapshotName("periodic", at(`2026-12-20T${t}:00Z`)));
  const { name } = finalSnapshotName("on-exit", periodics, at("2026-12-20T11:55:03.900Z"));
  assert.equal(name, "20261220T115503Z-on-exit");
  const all = [...periodics, name];
  assert.equal(all.sort().reverse()[0], name, "newest by name = newest by completion");
  const rp = pickRestorePoint(all, { isComplete: () => true, isVerified: (n) => n === name || n.endsWith("110000Z-periodic") });
  assert.equal(rp.pick, name);
  // retention never prunes the newest shutdown export
  const plan = planRetention(all.map((n) => ({ name: n, verified: true })), { keep: 1, minVerified: 1 });
  assert.ok(!plan.remove.includes(name));
});

test("2.1 two backups finishing in the same second (or with the clock behind) still get distinct, ordered names", () => {
  const first = finalSnapshotName("periodic", ["20261220T115500Z-periodic"], at("2026-12-20T11:55:00.400Z"));
  assert.deepEqual(first, { name: "20261220T115501Z-periodic", bumped: true });
  const second = finalSnapshotName("on-exit", ["20261220T115500Z-periodic", first.name], at("2026-12-20T11:55:00.900Z"));
  assert.equal(second.name, "20261220T115502Z-on-exit");
  const behind = finalSnapshotName("manual", ["20261221T000000Z-periodic"], at("2026-12-20T09:00:00Z"));
  assert.deepEqual(behind, { name: "20261221T000001Z-manual", bumped: true }, "a clock behind the newest stamp is bumped past it");
  const ignored = finalSnapshotName("periodic", ["backup2", "20261230T000000Z-periodic.partial", "20261230T000000Z-on-exit.partial-Ab12Cd"], at("2026-12-20T09:00:00Z"));
  assert.deepEqual(ignored, { name: "20261220T090000Z-periodic", bumped: false }, "foreign and staging folders don't affect ordering");
});

test("2.1 staging folders are never snapshots, restore points or retention candidates", () => {
  for (const n of ["20261220T100000Z-on-exit.partial-Ab12Cd", "20261220T100000Z-periodic.partial"]) {
    assert.equal(parseSnapshotName(n), null, n);
    assert.ok(isStagingName(n), n);
  }
  for (const n of ["20261220T100000Z-on-exit", "backup2", "x.partial"]) assert.ok(!isStagingName(n), n);
  const rp = pickRestorePoint(["20261220T100000Z-on-exit.partial-Ab12Cd", "20261220T090000Z-periodic"], { isComplete: () => true, isVerified: () => true });
  assert.equal(rp.pick, "20261220T090000Z-periodic");
  assert.deepEqual(rp.staging, ["20261220T100000Z-on-exit.partial-Ab12Cd"]);
});

test("2.1 selection skips incomplete and unverified folders and reports newer unverified ones", () => {
  const names = ["20261220T120000Z-on-exit", "20261220T115000Z-periodic", "20261220T110000Z-periodic", "20261220T100000Z-periodic"];
  const complete = new Set(["20261220T120000Z-on-exit", "20261220T110000Z-periodic", "20261220T100000Z-periodic"]);
  const verified = new Set(["20261220T115000Z-periodic", "20261220T100000Z-periodic"]);   // 11:50 verified but INCOMPLETE
  const rp = pickRestorePoint(names, { isComplete: (n) => complete.has(n), isVerified: (n) => verified.has(n) });
  assert.equal(rp.pick, "20261220T100000Z-periodic");
  assert.deepEqual(rp.newerUnverified, ["20261220T120000Z-on-exit", "20261220T110000Z-periodic"]);
  assert.deepEqual(rp.incomplete, ["20261220T115000Z-periodic"]);
  assert.equal(pickRestorePoint([], { isComplete: () => true, isVerified: () => true }).pick, null);
});

test("2.1 an export is complete only when its metadata parses and every declared folder exists", () => {
  const root = tmpRoot();
  try {
    const ok = path.join(root, "ok"); fakeExport(ok);
    assert.equal(exportLooksComplete(ok), true);
    const noMeta = path.join(root, "nometa"); fs.mkdirSync(noMeta);                       // failed export (firebase leaves an empty folder)
    assert.equal(exportLooksComplete(noMeta), false);
    const badJson = path.join(root, "bad"); fakeExport(badJson, { metadata: "{not json" });
    assert.equal(exportLooksComplete(badJson), false);
    const missing = path.join(root, "missing"); fakeExport(missing); fs.rmSync(path.join(missing, "auth_export"), { recursive: true });
    assert.equal(exportLooksComplete(missing), false, "interrupted: a declared folder is missing");
    const escape = path.join(root, "esc"); fakeExport(escape, { metadata: JSON.stringify({ auth: { path: "../ok" } }) });
    assert.equal(exportLooksComplete(escape), false, "declared paths may not leave the export");
    const empty = path.join(root, "empty"); fakeExport(empty, { metadata: JSON.stringify({ version: "1" }) });
    assert.equal(exportLooksComplete(empty), false, "an export that declares no data is not complete");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("2.1 promoteExport: a complete staged export becomes the newest snapshot; existing snapshots are untouched", () => {
  const root = tmpRoot();
  try {
    const dest = path.join(root, "dev-emulators", "demo-x");
    for (const t of ["101000", "110000", "115000"]) fakeExport(path.join(dest, `20261220T${t}Z-periodic`));
    const before = snapshotTree(dest);
    const staging = fs.mkdtempSync(path.join(dest, "20261220T100000Z-on-exit.partial-"));
    fakeExport(staging);
    const final = promoteExport(staging, dest, "on-exit", { root, now: () => at("2026-12-20T11:55:03Z") });
    assert.equal(path.basename(final), "20261220T115503Z-on-exit");
    assert.equal(fs.existsSync(staging), false);
    assert.equal(fs.statSync(final).mode & 0o777, 0o700);
    assert.deepEqual(snapshotTree(dest).filter(([n]) => n !== path.basename(final)), before, "existing snapshots unchanged");
    assert.equal(fs.readdirSync(dest).sort().reverse()[0], path.basename(final));
    assert.throws(() => promoteExport(staging, dest, "on-exit", { root }), /does not exist/, "a second finalization is refused and creates nothing");
    assert.equal(fs.readdirSync(dest).length, 4);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("2.1 promoteExport refuses failed/interrupted exports and unsafe locations, leaving everything in place", () => {
  const root = tmpRoot();
  try {
    const dest = path.join(root, "d");
    fakeExport(path.join(dest, "20261220T110000Z-periodic"));
    const failed = fs.mkdtempSync(path.join(dest, "20261220T100000Z-on-exit.partial-"));    // empty: the export failed
    assert.throws(() => promoteExport(failed, dest, "on-exit", { root }), /incomplete/);
    assert.ok(fs.existsSync(failed));
    const interrupted = path.join(dest, "20261220T100500Z-periodic.partial"); fakeExport(interrupted); fs.rmSync(path.join(interrupted, "storage_export"), { recursive: true });
    assert.throws(() => promoteExport(interrupted, dest, "periodic", { root }), /incomplete/);
    assert.ok(fs.existsSync(interrupted));
    const outside = path.join(root, "elsewhere", "x.partial"); fakeExport(outside);
    assert.throws(() => promoteExport(outside, dest, "on-exit", { root }), /directly inside/);
    assert.throws(() => promoteExport(path.join(dest, "20261220T110000Z-periodic"), dest, "on-exit", { root }), /final snapshot name/);
    const link = path.join(dest, "20261220T100700Z-on-exit.partial-Link01"); fs.symlinkSync(outside, link);
    assert.throws(() => promoteExport(link, dest, "on-exit", { root }), /not a real directory/);
    const otherRoot = tmpRoot();
    try { assert.throws(() => promoteExport(failed, dest, "on-exit", { root: otherRoot }), /not inside the backup root/); } finally { fs.rmSync(otherRoot, { recursive: true, force: true }); }
    assert.deepEqual(fs.readdirSync(dest).filter((n) => parseSnapshotName(n)), ["20261220T110000Z-periodic"], "no snapshot was created or removed");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("2.1 promoteExport skips a name taken by a concurrent writer instead of overwriting it", () => {
  const root = tmpRoot();
  try {
    const dest = path.join(root, "d"); fs.mkdirSync(dest, { recursive: true });
    const staging = path.join(dest, "20261220T100000Z-on-exit.partial-Race01"); fakeExport(staging);
    let first = true;
    const io = { ...fs, renameSync: (a, b) => {                                // another process grabs the name first
      if (first) { first = false; fakeExport(b); const e = new Error("taken"); e.code = "ENOTEMPTY"; throw e; }
      return fs.renameSync(a, b);
    } };
    const final = promoteExport(staging, dest, "on-exit", { root, io, now: () => at("2026-12-20T12:00:00Z") });
    assert.equal(path.basename(final), "20261220T120001Z-on-exit");
    assert.ok(exportLooksComplete(path.join(dest, "20261220T120000Z-on-exit")), "the concurrent writer's snapshot is intact");
    const stuck = path.join(dest, "20261220T100000Z-on-exit.partial-Race02"); fakeExport(stuck);
    const always = { ...fs, renameSync: () => { const e = new Error("taken"); e.code = "EEXIST"; throw e; } };
    assert.throws(() => promoteExport(stuck, dest, "on-exit", { root, io: always, attempts: 3 }), /left at/);
    assert.ok(exportLooksComplete(stuck), "on failure the export stays in its staging folder");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("2.1 repeated shutdown signals forward exactly one stop signal to the emulators", () => {
  const forwarded = [], repeats = [];
  const stop = createStopper((s) => forwarded.push(s), (s, n) => repeats.push(`${s}#${n}`));
  for (const s of ["SIGINT", "SIGINT", "SIGTERM", "SIGHUP"]) stop(s);
  assert.deepEqual(forwarded, ["SIGINT"]);
  assert.deepEqual(repeats, ["SIGINT#2", "SIGTERM#3", "SIGHUP#4"]);
});

test("2.1 the launcher stages the shutdown export, promotes it on exit and isolates the emulators' signals", () => {
  const src = fs.readFileSync(path.join(REPO, "scripts", "dev-emulators.mjs"), "utf8");
  assert.doesNotMatch(src, /"--export-on-exit",\s*onExit/, "the export-on-exit target is no longer a final snapshot name chosen at startup");
  assert.match(src, /mkdtempSync\(path\.join\(dir, `\$\{snapshotName\("on-exit"\)\}\.partial-`\)\)/);
  assert.match(src, /"--export-on-exit", staging/);
  assert.match(src, /promoteExport\(staging, dir, "on-exit"/);
  assert.match(src, /detached: true/);
  assert.match(src, /createStopper\(/);
  assert.match(src, /"SIGHUP"/);
  assert.doesNotMatch(src, /fs\.rmSync\(staging/, "the staging folder is never deleted recursively");
  const cli = fs.readFileSync(path.join(REPO, "scripts", "emulator-backup.mjs"), "utf8");
  assert.match(cli, /promoteExport\(partial, dest, kind/);
  assert.doesNotMatch(cli, /renameSync\(partial, final\)/);
});

/* ===== Finding 2.2 — Auth integrity is compared, fail-closed, without leaking identities ===== */
const users = [
  { uid: "u-alpha", email: "alpha@example.test", emailVerified: true, disabled: false, providerIds: ["password", "google.com"] },
  { uid: "u-beta", email: "beta@example.test", emailVerified: false, disabled: true, providerIds: ["password"] },
];
const manifestWith = (auth) => ({ firestore: { docs: 1, byCollection: { a: 1 }, digest: "f" }, auth, storage: { objects: 0, digest: "s" } });

test("2.2 authFingerprint is order-independent and keeps the legacy v1 digest byte-compatible", () => {
  const a = authFingerprint(users);
  const b = authFingerprint([{ ...users[1] }, { ...users[0], providerIds: ["google.com", "password"] }]);
  assert.equal(a.users, 2);
  assert.equal(a.digestV2, b.digestV2, "record and provider order don't matter");
  assert.deepEqual(Object.keys(a).sort(), ["digest", "digestV2", "users"]);
  // v1 = the format manifests used before this change: sorted "uid|email|providers" lines
  const legacyLines = users.map((u) => `${u.uid}|${u.email}|${u.providerIds.join(",")}`).sort().join("\n");
  assert.equal(a.digest, createHash("sha256").update(legacyLines).digest("hex"));
  const serialized = JSON.stringify(a);
  for (const secret of ["u-alpha", "alpha@example.test", "beta@example.test"]) assert.ok(!serialized.includes(secret));
  assert.equal(authFingerprint([{ ...users[0], passwordHash: "x", salt: "y" }, users[1]]).digestV2, a.digestV2, "secret fields are not part of the fingerprint");
});

test("2.2 different Auth contents with the SAME account count are detected", () => {
  const base = authFingerprint(users);
  const swapped = authFingerprint([users[0], { ...users[1], uid: "u-gamma" }]);
  assert.equal(swapped.users, base.users);
  assert.deepEqual(compareManifests(manifestWith(base), manifestWith(swapped)), ["Auth content digest differs"]);
  const disabledFlip = authFingerprint([users[0], { ...users[1], disabled: false }]);
  assert.deepEqual(compareManifests(manifestWith(base), manifestWith(disabledFlip)), ["Auth content digest differs"], "v2 covers the disabled flag");
  const missing = authFingerprint([users[0]]);
  assert.deepEqual(compareManifests(manifestWith(base), manifestWith(missing)), ["Auth users 2 vs 1", "Auth content digest differs"]);
  assert.deepEqual(compareManifests(manifestWith(base), manifestWith(authFingerprint([...users].reverse()))), [], "reordered records are equal");
});

test("2.2 a legacy (v1-only) manifest still compares on the digest both sides have", () => {
  const cur = authFingerprint(users);
  const legacy = { users: cur.users, digest: cur.digest };
  assert.deepEqual(compareManifests(manifestWith(legacy), manifestWith(cur)), []);
  assert.deepEqual(compareManifests(manifestWith({ users: 2, digest: "other" }), manifestWith(cur)), ["Auth content digest differs"]);
});

test("2.2 a missing digest or malformed manifest fails closed instead of passing or throwing", () => {
  const cur = authFingerprint(users);
  assert.deepEqual(compareManifests(manifestWith({ users: 2 }), manifestWith(cur)), ["Auth content digest missing from the first manifest; contents NOT verified"]);
  const noDigests = { firestore: { docs: 1, byCollection: {} }, auth: { users: 0 }, storage: { objects: 0 } };
  assert.equal(compareManifests(noDigests, structuredClone(noDigests)).length, 3, "digests missing on BOTH sides are not 'equal'");
  for (const bad of [null, {}, { ...manifestWith(cur), auth: null }, { ...manifestWith(cur), auth: { users: "2", digest: "d" } }, { firestore: manifestWith(cur).firestore, auth: cur }]) {
    let diffs;
    assert.doesNotThrow(() => { diffs = compareManifests(bad, manifestWith(cur)); });
    assert.ok(diffs.length > 0 && diffs.every((d) => /missing or malformed|NOT verified/.test(d)), JSON.stringify(diffs));
  }
});

test("2.2 difference messages never contain digests, uids or emails", () => {
  const a = authFingerprint(users), b = authFingerprint([users[0]]);
  const diffs = compareManifests(manifestWith(a), manifestWith(b)).join("\n");
  for (const secret of [a.digest, a.digestV2, b.digestV2, "u-alpha", "alpha@example.test"]) assert.ok(!diffs.includes(secret));
});

test("2.2 parseManifest rejects corrupt manifests without echoing their bytes", () => {
  const r = parseManifest('{"auth": SECRET-BYTES');
  assert.equal(r.ok, false);
  assert.ok(!r.reason.includes("SECRET"));
  assert.equal(parseManifest("[1]").ok, false);
  assert.deepEqual(parseManifest('{"a":1}'), { ok: true, manifest: { a: 1 } });
  const cli = fs.readFileSync(path.join(REPO, "scripts", "emulator-backup.mjs"), "utf8");
  assert.match(cli, /auth: authFingerprint\(users\)/);
  assert.match(cli, /parseManifest\(fs\.readFileSync\(liveFile/);
});

/* ===== Finding 5.1 — bounded waits leave no timer or listener behind ===== */
function fakeTimers() {
  let id = 0; const pending = new Map();
  return {
    setTimeout: (fn, ms) => { id += 1; pending.set(id, { fn, ms }); return id; },
    clearTimeout: (h) => { pending.delete(h); },
    pending: () => pending.size,
    fireAll: () => { for (const [h, t] of [...pending]) { pending.delete(h); t.fn(); } },
  };
}
function fakeChild() {
  const c = new EventEmitter();
  c.stdout = new EventEmitter(); c.stderr = new EventEmitter();
  c.exitCode = null; c.signalCode = null; c.signals = [];
  c.kill = (sig) => { c.signals.push(sig); return true; };
  c.exitWith = (code, sig = null) => { c.exitCode = code; c.signalCode = sig; c.emit("exit", code, sig); };
  c.listeners = () => c.listenerCount("exit") + c.listenerCount("error") + c.stdout.listenerCount("data") + c.stderr.listenerCount("data");
  return c;
}
const flush = () => new Promise((r) => setImmediate(r));

test("5.1 immediate success: settles once, clears its timer, runs cleanup once (even when settled synchronously)", async () => {
  const t = fakeTimers(); let cleaned = 0;
  assert.equal(await settleWithin((done) => { done(1); return () => { cleaned += 1; }; }, { timeoutMs: 1000, timers: t }), 1);
  assert.equal(t.pending(), 0); assert.equal(cleaned, 1);
});

test("5.1 delayed success: readiness on output resolves, then no timer or listener remains", async () => {
  const t = fakeTimers(), c = fakeChild(); let log = "";
  c.stdout.on("data", (b) => { log += b; });
  const base = c.listeners();
  const p = waitForReady(c, () => /ready/.test(log), { timeoutMs: 180000, timers: t });
  await flush(); assert.equal(t.pending(), 1);
  c.stdout.emit("data", "All emulators ready");
  assert.deepEqual(await p, { ready: true });
  assert.equal(t.pending(), 0); assert.equal(c.listeners(), base);
});

test("5.1 immediate rejection: a throwing register rejects and clears the timer", async () => {
  const t = fakeTimers();
  await assert.rejects(settleWithin(() => { throw new Error("boom"); }, { timeoutMs: 1000, timers: t }), /boom/);
  assert.equal(t.pending(), 0);
  await assert.rejects(settleWithin((_ok, fail) => { fail(new Error("sync fail")); return null; }, { timeoutMs: 1000, timers: t }), /sync fail/);
  assert.equal(t.pending(), 0);
});

test("5.1 spawn failure and signal exit end the wait immediately (not at the timeout)", async () => {
  const t = fakeTimers(), c = fakeChild();
  const p = waitForReady(c, () => false, { timeoutMs: 180000, timers: t });
  c.emit("error", Object.assign(new Error("spawn firebase ENOENT"), { code: "ENOENT" }));
  assert.deepEqual(await p, { ready: false, reason: "error" });
  assert.equal(t.pending(), 0); assert.equal(c.listeners(), 0);
  const k = fakeChild(), p2 = waitForReady(k, () => false, { timeoutMs: 180000, timers: t });
  k.exitWith(null, "SIGTERM");
  assert.deepEqual(await p2, { ready: false, reason: "exit" });
  const dead = fakeChild(); dead.signalCode = "SIGKILL";
  assert.equal(hasExited(dead), true, "a signal-killed child counts as exited");
  assert.equal(await waitForExit(dead, { timeoutMs: 30000, timers: t }), true);
  assert.equal(t.pending(), 0);
});

test("5.1 timeout, then late completion: the settled value never changes and nothing is left behind", async () => {
  const t = fakeTimers(), c = fakeChild(); let log = "";
  c.on("error", () => {});                       // verify() always keeps its own error handler on the child
  const p = waitForReady(c, () => /ready/.test(log), { timeoutMs: 180000, timers: t });
  t.fireAll();
  assert.deepEqual(await p, { ready: false, reason: "timeout" });
  assert.equal(c.listeners(), 1, "only the caller's own error handler remains");
  log = "All emulators ready";
  assert.doesNotThrow(() => { c.stdout.emit("data", "x"); c.exitWith(0); c.emit("error", new Error("late")); });
  assert.equal(t.pending(), 0);
});

test("5.1 stopChild: graceful, forced and never-exiting children all leave no timers", async () => {
  const t = fakeTimers();
  const g = fakeChild(); g.kill = (s) => { g.signals.push(s); setImmediate(() => g.exitWith(0)); return true; };
  assert.deepEqual(await stopChild(g, { timers: t }), { exited: true, forced: false });
  assert.deepEqual(g.signals, ["SIGINT"]); assert.equal(t.pending(), 0);
  const stubborn = fakeChild(); stubborn.kill = (s) => { stubborn.signals.push(s); if (s === "SIGKILL") setImmediate(() => stubborn.exitWith(null, "SIGKILL")); return true; };
  const p = stopChild(stubborn, { timers: t }); await flush(); t.fireAll();
  assert.deepEqual(await p, { exited: true, forced: true });
  assert.deepEqual(stubborn.signals, ["SIGINT", "SIGKILL"]); assert.equal(t.pending(), 0);
  const never = fakeChild(); const p3 = stopChild(never, { timers: t });
  await flush(); t.fireAll(); await flush(); t.fireAll();
  assert.deepEqual(await p3, { exited: false, forced: true });
  assert.equal(t.pending(), 0); assert.equal(never.listeners(), 0);
  const gone = fakeChild(); gone.exitCode = 0;
  assert.deepEqual(await stopChild(gone, { timers: t }), { exited: true, forced: false }); assert.deepEqual(gone.signals, []);
});

test("5.1 a real child process: the wait returns as soon as it is ready and the process isn't held open", async () => {
  const { spawn } = await import("node:child_process");
  const child = spawn(process.execPath, ["-e", "console.log('All emulators ready'); setTimeout(() => {}, 60000)"], { stdio: ["ignore", "pipe", "pipe"] });
  let log = ""; child.stdout.on("data", (b) => { log += b; });
  const started = Date.now();
  assert.deepEqual(await waitForReady(child, () => /All emulators ready/.test(log), { timeoutMs: 20000 }), { ready: true });
  const stopped = await stopChild(child, { graceMs: 2000, killWaitMs: 5000 });
  assert.equal(stopped.exited, true);
  assert.ok(Date.now() - started < 15000, "returned promptly instead of waiting out the timeouts");
  // if a timer had been left pending, node --test would report this file as still running.
});

test("5.1 verify() uses the bounded helpers instead of ad hoc timers", () => {
  const cli = fs.readFileSync(path.join(REPO, "scripts", "emulator-backup.mjs"), "utf8");
  const body = cli.slice(cli.indexOf("async function verify("), cli.indexOf("/* ---- snapshot"));
  assert.match(body, /waitForReady\(child/);
  assert.match(body, /stopChild\(child/);
  assert.match(body, /child\.on\("error"/);
  assert.doesNotMatch(body, /setTimeout\(|setInterval\(/);
});
