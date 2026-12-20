/* Local emulator data safety: pure rules shared by scripts/emulator-backup.mjs,
   scripts/dev-emulators.mjs and scripts/emulator-test.mjs (and unit-tested in
   test/emulatorBackup.test.js). No Firebase imports here.

   Why: on 2026-11-16 a Mac restart cleared /private/tmp, which held every dev
   emulator export, while the dev emulators themselves ran without saving on exit.
   Backups must live somewhere a restart and the test runners can never clear, and
   no export may ever be overwritten or pruned unless newer verified ones exist. */
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import crypto from "node:crypto";

export const DEFAULT_BACKUP_ROOT = path.join(os.homedir(), "IFC-local-backups");
export const backupRoot = () => path.resolve(process.env.IFC_BACKUP_ROOT || DEFAULT_BACKUP_ROOT);

const norm = (p) => { const r = path.resolve(p); return r.endsWith(path.sep) ? r : r + path.sep; };
export const isInside = (child, parent) => norm(child).startsWith(norm(parent));

/* Places that are cleared by the OS or by our own test tooling. */
export function volatileRoots(repo) {
  const roots = ["/tmp", "/private/tmp", "/var/tmp", "/private/var/tmp", os.tmpdir()];
  if (repo) roots.push(path.join(repo, ".emulator-test-tmp"), path.join(repo, "node_modules"), path.join(repo, "dist"));
  return roots.map((r) => path.resolve(r));
}

/* A backup location must be absolute, outside every volatile place, and outside
   the repository (so a clean checkout, `git clean`, or a test runner can't touch
   it). Throws with the reason; returns the resolved path. */
export function assertSafeBackupRoot(root, repo) {
  if (!root || !path.isAbsolute(root)) throw new Error(`backup root must be an absolute path (got "${root}")`);
  const r = path.resolve(root);
  for (const v of volatileRoots(repo)) if (isInside(r, v) || isInside(v, r)) throw new Error(`backup root ${r} overlaps ${v}, which the OS or the test tooling clears`);
  if (repo && isInside(r, repo)) throw new Error(`backup root ${r} is inside the repository (${repo}); keep backups outside it`);
  return r;
}

/* Test-runner cleanup may only remove the private temp folder it created itself:
   a direct child of the OS temp dir whose name starts with the given prefix — never
   anything under (or containing) the backup root. */
export function assertSafeCleanupTarget(target, { prefix = "ifcemu-", backup = backupRoot() } = {}) {
  const t = path.resolve(target);
  if (path.dirname(t) !== path.resolve(os.tmpdir()) || !path.basename(t).startsWith(prefix)) throw new Error(`refusing to clean ${t}: not a ${prefix}* folder directly in ${os.tmpdir()}`);
  if (isInside(t, backup) || isInside(backup, t)) throw new Error(`refusing to clean ${t}: it overlaps the backup root ${backup}`);
  return t;
}

/* Snapshot folder names: <UTC timestamp>-<kind>, e.g. 20261116T211500Z-periodic. */
export const KINDS = ["periodic", "on-exit", "manual", "pre-restart"];
export const snapshotName = (kind, d = new Date()) => {
  if (!KINDS.includes(kind)) throw new Error(`unknown snapshot kind "${kind}"`);
  return `${d.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")}-${kind}`;
};
export const parseSnapshotName = (name) => {
  const m = /^(\d{8}T\d{6}Z)-([a-z-]+)$/.exec(name);
  return m && KINDS.includes(m[2]) ? { stamp: m[1], kind: m[2] } : null;
};
const stampTime = (stamp) => {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(stamp);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : NaN;
};

/* An export that is still being written (or was abandoned) lives in a STAGING folder:
   <stamp>-<kind>.partial or <stamp>-<kind>.partial-XXXXXX. parseSnapshotName never accepts
   these, so they can't be loaded, verified-as-current or pruned; they are only reported. */
export const isStagingName = (name) => /^\d{8}T\d{6}Z-[a-z-]+\.partial(-[A-Za-z0-9]+)?$/.test(name);

/* The FINAL name of a snapshot is chosen when its export has COMPLETED, never when it
   starts: its stamp is the completion second, bumped past the newest existing tool-named
   snapshot so names sort strictly in completion order (same-second completions and a
   clock that went backwards included). `bumped` says the clock was not used as-is. */
export function finalSnapshotName(kind, existingNames = [], now = new Date()) {
  if (!KINDS.includes(kind)) throw new Error(`unknown snapshot kind "${kind}"`);
  const nowSec = Math.floor(now.getTime() / 1000) * 1000;
  let newest = -Infinity;
  for (const n of existingNames) {
    const p = parseSnapshotName(n);
    const t = p ? stampTime(p.stamp) : NaN;
    if (t > newest) newest = t;
  }
  const t = Math.max(nowSec, newest + 1000);
  return { name: snapshotName(kind, new Date(t)), bumped: t !== nowSec };
}

/* A finished Firebase export: its metadata file parses and every data folder it declares
   exists. A folder without it (failed, interrupted or still running) is never complete. */
export function exportLooksComplete(dir, io = fs) {
  let meta;
  try { meta = JSON.parse(io.readFileSync(path.join(dir, "firebase-export-metadata.json"), "utf8")); } catch { return false; }
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return false;
  const parts = ["firestore", "auth", "storage", "database"].filter((k) => meta[k] != null);
  if (!parts.length) return false;
  for (const k of parts) {
    const rel = meta[k] && meta[k].path;
    if (typeof rel !== "string" || !rel || path.isAbsolute(rel) || rel.split(/[\\/]/).includes("..")) return false;
    if (!io.existsSync(path.join(dir, rel))) return false;
    const mf = meta[k].metadata_file;
    if (mf != null && (typeof mf !== "string" || path.isAbsolute(mf) || mf.split(/[\\/]/).includes("..") || !io.existsSync(path.join(dir, mf)))) return false;
  }
  return true;
}

/* Promote a COMPLETED export from its staging folder to its final snapshot name with one
   same-directory rename. Refuses (and leaves the staging folder untouched) unless: the
   destination is inside the backup root, the staging folder is a real directory directly
   inside it and is not itself a snapshot name, and the export is complete. Never deletes
   or overwrites anything: a name that turns out to be taken is skipped for a later one. */
export function promoteExport(staging, dest, kind, { root, now = () => new Date(), io = fs, attempts = 5 } = {}) {
  const s = path.resolve(staging), d = path.resolve(dest);
  if (!root || !isInside(d, path.resolve(root))) throw new Error(`refusing to promote into ${d}: it is not inside the backup root`);
  if (path.dirname(s) !== d) throw new Error(`refusing to promote ${s}: the staging folder must be directly inside ${d}`);
  if (parseSnapshotName(path.basename(s))) throw new Error(`refusing to promote ${s}: it already has a final snapshot name`);
  let st;
  try { st = io.lstatSync(s); } catch { throw new Error(`nothing to promote: ${s} does not exist`); }
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`refusing to promote ${s}: not a real directory`);
  if (!exportLooksComplete(s, io)) throw new Error(`the export in ${s} is incomplete; it was left in place and will not be loaded`);
  for (let i = 0; i < attempts; i++) {
    const { name } = finalSnapshotName(kind, io.readdirSync(d), now());
    const final = path.join(d, name);
    if (io.existsSync(final)) continue;                       // taken since we listed: the next listing bumps past it
    try { io.renameSync(s, final); } catch (e) { if (e && (e.code === "EEXIST" || e.code === "ENOTEMPTY")) continue; throw e; }
    try { io.chmodSync(final, 0o700); } catch { /* permissions are best effort */ }
    return final;
  }
  throw new Error(`could not find a free snapshot name in ${d}; the export was left at ${s}`);
}

/* Which snapshot to load: the newest tool-named snapshot that is COMPLETE and VERIFIED.
   Also reports what a person should look at: newer complete-but-unverified snapshots,
   incomplete tool-named folders, and staging folders (never loaded, never deleted). */
export function pickRestorePoint(names, { isComplete, isVerified }) {
  const snaps = names.filter((n) => parseSnapshotName(n)).sort().reverse();   // newest first
  const pick = snaps.find((n) => isComplete(n) && isVerified(n)) || null;
  const newer = pick ? snaps.slice(0, snaps.indexOf(pick)) : snaps;
  return {
    pick,
    newerUnverified: newer.filter((n) => isComplete(n)),
    incomplete: snaps.filter((n) => !isComplete(n)),
    staging: names.filter(isStagingName),
  };
}

/* Shutdown signals: the first one is forwarded (the emulators get exactly ONE stop signal —
   a second SIGINT makes firebase skip its shutdown export); later ones are only reported. */
export function createStopper(forward, onRepeat = () => {}) {
  let count = 0;
  return (sig) => { count += 1; if (count === 1) forward(sig); else onRepeat(sig, count); };
}

/* ---- bounded waits that always clean up ------------------------------------------------
   settleWithin(register, { timeoutMs, onTimeout }): register(resolve, reject) starts the
   work and returns its cleanup. The promise settles exactly once; on every outcome
   (success, failure, timeout, synchronous settle, register throwing) the timer is cleared
   and the cleanup runs exactly once, so nothing keeps the process alive afterwards, and
   events that arrive late are ignored. Timers are injectable for deterministic tests. */
const realTimers = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (h) => clearTimeout(h) };
export function settleWithin(register, { timeoutMs, onTimeout, timers = realTimers } = {}) {
  return new Promise((resolve, reject) => {
    let done = false, handle = null, cleanup = null, cleaned = false;
    const runCleanup = () => { if (cleaned || typeof cleanup !== "function") return; cleaned = true; try { cleanup(); } catch { /* cleanup must not mask the result */ } };
    const finish = (fn, v) => {
      if (done) return;
      done = true;
      if (handle !== null) { timers.clearTimeout(handle); handle = null; }
      runCleanup();
      fn(v);
    };
    handle = timers.setTimeout(() => {
      handle = null;
      if (done) return;
      let v;
      try { v = onTimeout ? onTimeout() : undefined; } catch (e) { finish(reject, e); return; }
      finish(resolve, v);
    }, timeoutMs);
    try { cleanup = register((v) => finish(resolve, v), (e) => finish(reject, e)); } catch (e) { finish(reject, e); }
    if (done) runCleanup();                                     // settled synchronously, before its cleanup was known
  });
}

/* A child process has ended when it has an exit code OR was killed by a signal. */
export const hasExited = (child) => child.exitCode !== null || child.signalCode !== null;

/* Wait until isReady() (checked on every output chunk), the child ends, fails to spawn,
   or the timeout passes. Resolves { ready: true } or { ready: false, reason }. */
export function waitForReady(child, isReady, { timeoutMs, timers } = {}) {
  return settleWithin((resolve) => {
    if (isReady()) { resolve({ ready: true }); return null; }
    if (hasExited(child)) { resolve({ ready: false, reason: "exit" }); return null; }
    const onData = () => { if (isReady()) resolve({ ready: true }); };
    const onExit = () => resolve(isReady() ? { ready: true } : { ready: false, reason: "exit" });
    const onError = () => resolve({ ready: false, reason: "error" });
    if (child.stdout) child.stdout.on("data", onData);
    if (child.stderr) child.stderr.on("data", onData);
    child.on("exit", onExit); child.on("error", onError);
    return () => {
      if (child.stdout) child.stdout.off("data", onData);
      if (child.stderr) child.stderr.off("data", onData);
      child.off("exit", onExit); child.off("error", onError);
    };
  }, { timeoutMs, onTimeout: () => ({ ready: false, reason: "timeout" }), timers });
}

/* Resolves true when the child has ended, false if it is still running after timeoutMs. */
export function waitForExit(child, { timeoutMs, timers } = {}) {
  return settleWithin((resolve) => {
    if (hasExited(child)) { resolve(true); return null; }
    const onExit = () => resolve(true);
    child.on("exit", onExit);
    return () => child.off("exit", onExit);
  }, { timeoutMs, onTimeout: () => false, timers });
}

/* Stop a child: SIGINT, wait up to graceMs, then SIGKILL and wait up to killWaitMs.
   Resolves { exited, forced }; leaves no timer or listener behind. */
export async function stopChild(child, { graceMs = 30000, killWaitMs = 10000, timers } = {}) {
  if (hasExited(child)) return { exited: true, forced: false };
  try { child.kill("SIGINT"); } catch { /* already gone */ }
  if (await waitForExit(child, { timeoutMs: graceMs, timers })) return { exited: true, forced: false };
  try { child.kill("SIGKILL"); } catch { /* already gone */ }
  return { exited: await waitForExit(child, { timeoutMs: killWaitMs, timers }), forced: true };
}

/* Which snapshots may be pruned. Entries: { name, verified }. Rules:
   • only folders this tooling named (parseSnapshotName) are ever candidates;
   • unverified snapshots are never pruned automatically (a person looks at them);
   • "manual" and "pre-restart" snapshots are never pruned automatically;
   • the newest `keep` verified periodic/on-exit snapshots are kept, and at least
     `minVerified` verified snapshots always remain. */
export function planRetention(entries, { keep = 12, minVerified = 3 } = {}) {
  const ours = entries.filter((e) => parseSnapshotName(e.name)).sort((a, b) => (a.name < b.name ? 1 : -1)); // newest first
  const verified = ours.filter((e) => e.verified);
  const prunable = verified.filter((e) => ["periodic", "on-exit"].includes(parseSnapshotName(e.name).kind));
  const keepSet = new Set(prunable.slice(0, keep).map((e) => e.name));
  const remove = [];
  let remaining = verified.length;
  for (const e of prunable.slice(keep).reverse()) { // oldest first
    if (remaining <= minVerified) break;
    if (keepSet.has(e.name)) continue;
    remove.push(e.name); remaining -= 1;
  }
  return { remove, keep: ours.map((e) => e.name).filter((n) => !remove.includes(n)) };
}

/* ---- data manifests -------------------------------------------------------------------- */
const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");

/* Auth fingerprint from WHITELISTED, non-secret account fields only:
   { uid, email, emailVerified, disabled, providerIds }. Never password hashes, salts,
   tokens or timestamps, and nothing here is ever printed.
   • digest   (v1): the original format, kept so manifests written before this change
     still compare: sorted lines "uid|email|providerIds".
   • digestV2: order-independent, also covers emailVerified, disabled and the provider set. */
export function authFingerprint(records) {
  const list = Array.isArray(records) ? records : [];
  const v1 = list.map((r) => `${r.uid}|${r.email || ""}|${(r.providerIds || []).join(",")}`).sort();
  const v2 = list.map((r) => JSON.stringify([String(r.uid), r.email || "", r.emailVerified === true, r.disabled === true, [...(r.providerIds || [])].map(String).sort()])).sort();
  return { users: list.length, digest: sha256(v1.join("\n")), digestV2: sha256(v2.join("\n")) };
}

/* Parse a stored manifest without echoing its bytes in the error. */
export function parseManifest(text) {
  let m;
  try { m = JSON.parse(text); } catch { return { ok: false, reason: "manifest is not valid JSON; nothing was compared" }; }
  if (!m || typeof m !== "object" || Array.isArray(m)) return { ok: false, reason: "manifest is not an object; nothing was compared" };
  return { ok: true, manifest: m };
}

const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const isCount = (v) => Number.isInteger(v) && v >= 0;
const hasDigest = (s, k) => typeof s[k] === "string" && s[k].length > 0;
/* Compare the strongest digest BOTH sides carry (keys strongest first). If they share none,
   the contents were not verified: say so instead of passing. Never prints digest values. */
function compareDigest(diffs, label, a, b, keys) {
  const k = keys.find((key) => hasDigest(a, key) && hasDigest(b, key));
  if (!k) {
    const side = keys.some((key) => hasDigest(a, key)) ? "second" : "first";
    diffs.push(`${label} content digest missing from the ${side} manifest; contents NOT verified`);
  } else if (a[k] !== b[k]) diffs.push(`${label} content digest differs`);
}

/* Compare two data manifests (live vs export, or export vs restored). Fails CLOSED: a
   missing or malformed manifest, section, count or digest is reported as a difference,
   never treated as equal and never thrown. Messages carry counts, collection names and
   fixed phrases only (no digests, uids or emails). */
export function compareManifests(a, b) {
  const diffs = [];
  for (const [side, m] of [["first", a], ["second", b]]) if (!isObj(m)) diffs.push(`the ${side} manifest is missing or malformed; nothing was verified`);
  if (diffs.length) return diffs;
  const sections = {
    Firestore: { key: "firestore", count: "docs", noun: "documents", digests: ["digest"] },
    Auth: { key: "auth", count: "users", noun: "users", digests: ["digestV2", "digest"] },
    Storage: { key: "storage", count: "objects", noun: "objects", digests: ["digest"] },
  };
  for (const [label, s] of Object.entries(sections)) {
    const x = a[s.key], y = b[s.key];
    const bad = [["first", x], ["second", y]].filter(([, v]) => !isObj(v) || !isCount(v[s.count]));
    if (bad.length) { for (const [side] of bad) diffs.push(`${label} section missing or malformed in the ${side} manifest; not verified`); continue; }
    if (x[s.count] !== y[s.count]) diffs.push(`${label} ${s.noun} ${x[s.count]} vs ${y[s.count]}`);
    if (label === "Firestore") {
      const bx = isObj(x.byCollection) ? x.byCollection : {}, by = isObj(y.byCollection) ? y.byCollection : {};
      for (const k of new Set([...Object.keys(bx), ...Object.keys(by)])) if (bx[k] !== by[k]) diffs.push(`${k}: ${bx[k] || 0} vs ${by[k] || 0}`);
    }
    compareDigest(diffs, label, x, y, s.digests);
  }
  return diffs;
}
