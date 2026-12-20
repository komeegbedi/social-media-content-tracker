#!/usr/bin/env node
/* Start the DEVELOPMENT emulators with durable, verified persistence
   (see docs/local-data-safety.md). Replaces bare `firebase emulators:start` for dev.

     node scripts/dev-emulators.mjs [--every 10] [--verify-every 6] [--keep 12] [--from <export folder>]

   • Loads the newest VERIFIED snapshot from <backup root>/dev-emulators/<project>/ (or --from).
   • Exports on orderly shutdown (Ctrl+C) into a STAGING folder (<start>-on-exit.partial-XXXXXX,
     never loaded or pruned). When the export is COMPLETE it is promoted to a <stamp>-on-exit name
     stamped at completion — so it always sorts after every periodic snapshot of the session —
     and restore-checked. The emulators receive exactly one stop signal (they run in their own
     process group; repeated Ctrl+C is only reported), and a missing or failed shutdown export
     makes the launcher exit non-zero. Unfinished staging folders are reported, never deleted.
   • While running, takes a <stamp>-periodic snapshot every --every minutes (an abrupt restart
     skips the shutdown export); every --verify-every-th one is restored into a separate
     throwaway emulator and compared. Snapshots are never overwritten; only verified,
     tool-named periodic/on-exit snapshots beyond --keep are pruned (at least 3 verified stay).
   • The backup root defaults to ~/IFC-local-backups (IFC_BACKUP_ROOT to change it) and must be
     outside /tmp, the OS temp dir and the repository (checked). The Storage emulator's own
     temp files go in a private folder, never the backup root. */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { backupRoot, assertSafeBackupRoot, snapshotName, exportLooksComplete, promoteExport, pickRestorePoint, createStopper } from "./emulatorBackup.js";

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIREBASE = path.join(REPO, "node_modules", ".bin", "firebase");
const BACKUP = path.join(REPO, "scripts", "emulator-backup.mjs");

const a = (() => { const o = {}; const v = process.argv.slice(2); for (let i = 0; i < v.length; i++) if (v[i].startsWith("--")) o[v[i].slice(2)] = v[i + 1] && !v[i + 1].startsWith("--") ? v[++i] : true; return o; })();
const config = path.resolve(a.config || path.join(REPO, "firebase.json"));
const cfg = JSON.parse(fs.readFileSync(config, "utf8"));
const project = a.project || JSON.parse(fs.readFileSync(path.join(REPO, ".firebaserc"), "utf8")).projects.default;
const bucket = a.bucket || (() => { try { const m = fs.readFileSync(path.join(REPO, ".env"), "utf8").match(/^VITE_FIREBASE_STORAGE_BUCKET=(.+)$/m); if (m) return m[1].trim(); } catch { /* none */ } return `${project}.appspot.com`; })();
const host = (k, d) => `${(cfg.emulators && cfg.emulators[k] && cfg.emulators[k].host) || "127.0.0.1"}:${(cfg.emulators && cfg.emulators[k] && cfg.emulators[k].port) || d}`;
const H = { firestore: host("firestore", 8080), auth: host("auth", 9099), storage: host("storage", 9199) };

const root = assertSafeBackupRoot(backupRoot(), REPO);
const dir = path.join(root, "dev-emulators", project);
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

const verifiedOk = (p) => { try { return JSON.parse(fs.readFileSync(path.join(p, "verify.json"), "utf8")).ok === true; } catch { return false; } };
const rp = pickRestorePoint(fs.readdirSync(dir), { isComplete: (n) => exportLooksComplete(path.join(dir, n)), isVerified: (n) => verifiedOk(path.join(dir, n)) });
if (rp.staging.length) console.warn(`dev-emulators: unfinished export folder(s) in ${dir} — never loaded, never deleted; inspect them: ${rp.staging.join(", ")}`);
if (rp.incomplete.length) console.warn(`dev-emulators: incomplete snapshot folder(s) skipped: ${rp.incomplete.join(", ")}`);
const from = a.from ? path.resolve(a.from) : rp.pick ? path.join(dir, rp.pick) : null;
if (a.from && !exportLooksComplete(from)) throw new Error(`--from ${from} is not a complete export`);
if (!a.from && rp.pick && rp.newerUnverified.length) console.warn(`dev-emulators: NEWER snapshot(s) exist but are not verified: ${rp.newerUnverified.join(", ")}. Loading the newest VERIFIED one (${rp.pick}); verify a newer one or pass --from to load it.`);
if (!from) {
  const unverified = rp.newerUnverified[0] && path.join(dir, rp.newerUnverified[0]);
  if (unverified) console.warn(`dev-emulators: no VERIFIED snapshot in ${dir}; the newest complete one (${path.basename(unverified)}) is not verified. Verify it first:\n  node scripts/emulator-backup.mjs verify ${unverified} --project ${project} --bucket ${bucket}\nor pass --from explicitly. Starting with EMPTY data.`);
  else console.warn(`dev-emulators: no snapshot in ${dir}; starting with EMPTY data (the first periodic snapshot will capture it).`);
}
// The shutdown export is written into a staging folder that can never be selected; it gets its
// final, completion-stamped name only once it is complete (promoteExport, on exit below).
const staging = fs.mkdtempSync(path.join(dir, `${snapshotName("on-exit")}.partial-`));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ifcdev-"));   // the emulators' own temp files
const startArgs = ["emulators:start", "--config", config, "--project", project, "--export-on-exit", staging, ...(from ? ["--import", from] : [])];
console.log(`dev-emulators: ${project}  load: ${from ? path.basename(from) : "(empty)"}  on exit → staged in ${path.basename(staging)}  snapshots → ${dir}`);
// detached: the emulators get their OWN process group, so Ctrl+C reaches only this launcher,
// which forwards exactly one SIGINT (a second one makes firebase skip its shutdown export).
const child = spawn(FIREBASE, startArgs, { cwd: REPO, stdio: ["ignore", "inherit", "inherit"], detached: true, env: { ...process.env, TMPDIR: tmp } });

const every = Math.max(1, Number(a.every || 10)) * 60000, verifyEvery = Math.max(1, Number(a["verify-every"] || 6));
let n = 0, busy = false;
const timer = setInterval(() => {
  if (busy) return; busy = true; n += 1;
  const r = spawnSync(process.execPath, [BACKUP, "snapshot", "--config", config, "--project", project, "--bucket", bucket, "--firestore", H.firestore, "--auth", H.auth, "--storage", H.storage,
    "--dest", dir, "--kind", "periodic", "--keep", String(a.keep || 12), "--tmpdir", tmp, ...(n % verifyEvery === 0 ? ["--verify"] : [])], { encoding: "utf8", env: { ...process.env, TMPDIR: tmp } });
  console.log(`dev-emulators: periodic snapshot ${r.status === 0 ? "ok" : "FAILED"} ${(r.stdout || "").trim().split("\n").pop() || (r.stderr || "").trim().split("\n").pop()}`);
  busy = false;
}, every);

const stop = createStopper(
  (sig) => { clearInterval(timer); console.log(`dev-emulators: ${sig}: stopping the emulators; they export on exit…`); try { child.kill("SIGINT"); } catch { /* already gone */ } },
  (sig) => console.log(`dev-emulators: ${sig} again — still waiting for the shutdown export to finish (the emulators were sent one stop signal).`));
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => stop(sig));

let finished = false;
const finish = (code) => {
  if (finished) return;                                       // finalize exactly once
  finished = true;
  clearInterval(timer);
  let status = code == null ? 1 : code;
  if (exportLooksComplete(staging)) {
    let final = null;
    try { final = promoteExport(staging, dir, "on-exit", { root }); } catch (e) {
      console.error(`dev-emulators: the shutdown export could NOT be finalized (${e.message}). It is kept in ${staging} and will not be loaded automatically; check it, then pass --from.`);
      status = status || 1;
    }
    if (final) {
      // The emulators are gone, so there is no live fingerprint: restore-check it (it must load
      // into a separate throwaway emulator; its contents are recorded in manifest-restored.json).
      const v = spawnSync(process.execPath, [BACKUP, "verify", final, "--project", project, "--bucket", bucket], { encoding: "utf8" });
      if (v.status === 0) console.log(`dev-emulators: shutdown export written and restore-checked: ${final}`);
      else { console.error(`dev-emulators: shutdown export written but the restore check FAILED: ${final}`); status = status || 1; }
    }
  } else {
    let kept = false;
    try { fs.rmdirSync(staging); } catch { kept = fs.existsSync(staging); }   // removes it only if EMPTY
    console.error(`dev-emulators: NO complete shutdown export (abrupt stop or export failure). The newest verified periodic snapshot is your restore point.${kept ? ` The unfinished folder ${staging} was kept for inspection.` : ""}`);
    status = status || 1;
  }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* left for the OS */ }
  process.exit(status);
};
child.once("exit", (code) => finish(code));
child.once("error", (e) => { console.error(`dev-emulators: could not start the emulators: ${e.message}`); finish(1); });
