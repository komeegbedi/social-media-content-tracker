/* Removal saga under concurrent workers — Firestore-bound (emulator), synthetic data.

   Two admins pressing "Finish removal", a retried block racing a resume, or a worker
   that outlives its claim must never regress the operation: a done op stays done,
   phases and the task cursor never move backwards, a stale worker's failure is never
   recorded over a completion, the reassignment decision is made once, exactly one
   completion record exists, and the decision maker stays attributed.

   Interleavings are made deterministic with gates in the saga's test hooks, and
   claim expiry with an injected clock (`now`). Auth is an injected fake.

     npm run test:emulator                         (throwaway emulator) */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.GCLOUD_PROJECT = "demo-removal-concurrency";
process.env.FIRESTORE_EMULATOR_HOST ||= "127.0.0.1:8080";
process.env.FUNCTIONS_EMULATOR = "true";

const { assertThrowawayProject } = await import("./emulatorGuard.js");
assertThrowawayProject(process.env.GCLOUD_PROJECT);
const { db } = await import("../functions/lib.js");
const reg = await import("../functions/registration.js");
const { removeUserCore } = await import("../functions/removeUser.js");
const { LEASE_MS } = await import("../functions/removalSaga.js");

const user = (id) => db.collection("users").doc(id);
const get = (path) => db.doc(path).get().then((s) => (s.exists ? s.data() : null));
const auditIds = async (uid) => (await db.collection("auditEvents").where("targetUid", "==", uid).get()).docs.map((d) => d.id).sort();
const BUSY = /Another admin is finishing this removal/;

async function clearCol(path) {
  const snap = await db.collection(path).get();
  await Promise.all(snap.docs.map((d) => d.ref.delete()));
}
beforeEach(async () => {
  for (const c of ["users", "adminOps", "auditEvents", "tasks"]) await clearCol(c);
  await user("admin1").set({ role: "admin", status: "approved", name: "Ada Admin" });
  await user("admin2").set({ role: "admin", status: "approved", name: "Al Admin" });
  await user("p1").set({ role: "member", status: "pending", name: "Pat Pending", email: "pat@example.test" });
});

// A point a worker reaches and then waits at until the test lets it go (or fails it).
function gate() {
  let open, fail, reached;
  const arrived = new Promise((r) => { reached = r; });
  const released = new Promise((a, b) => { open = a; fail = b; });
  return { arrived, open: () => open(), fail: (e) => fail(e), at: async () => { reached(); await released; } };
}
const authFake = (failFirst = 0) => { const calls = []; return { calls, fn: async (uid) => { calls.push(uid); if (calls.length <= failFirst) throw Object.assign(new Error("auth down"), { code: "auth/internal-error" }); } }; };
const T0 = Date.now();
const clock = (ms) => () => ms;
const finish = (callerUid, { auth, hooks = {}, now = clock(T0), detachPage } = {}) =>
  removeUserCore({ database: db, callerUid, targetUid: "p1", resumeOnly: true, deps: { disableAuthUser: auth.fn, hooks, now, detachPage } });
// An unfinished block: decided by admin1, stopped at Auth disabling (claim released).
async function unfinishedBlock() {
  await assert.rejects(reg.rejectRegistrationCore({ database: db, callerUid: "admin1", data: { targetUid: "p1", mode: "block", expectedRound: 1 }, deps: { disableAuthUser: authFake(1).fn, now: clock(T0) } }));
  assert.equal((await get("adminOps/remove_p1")).phase, "validating");
  assert.equal((await get("adminOps/remove_p1")).lease, undefined);
}
async function assertCompletedOnce(completedBy) {
  const op = await get("adminOps/remove_p1");
  const audit = await get("auditEvents/remove_p1");
  assert.equal(op.phase, "done");
  assert.equal(op.lease, undefined);
  assert.equal(audit.removedBy, "admin1");                   // the decision maker, always
  assert.equal(audit.completedBy, completedBy);
  assert.equal(op.completedBy, completedBy);                 // consistent with the record
  const p = await get("users/p1");
  assert.equal(p.removalState, "done");
  assert.equal(p.removalFailedPhase, undefined);
  assert.equal(p.removedBy, "admin1");
  assert.equal((await auditIds("p1")).filter((id) => id === "remove_p1").length, 1);
}

test("two admins finish the same removal: one does it, the other is told it's under way; one completion record", async () => {
  await unfinishedBlock();
  const g = gate();
  const auth = authFake();
  const first = finish("admin1", { auth, hooks: { beforePhase: async (p) => { if (p === "validating") await g.at(); } } });
  await g.arrived;                                          // admin 1's worker holds the claim
  await assert.rejects(finish("admin2", { auth }), BUSY);
  g.open();
  assert.equal((await first).phase, "done");
  await assertCompletedOnce("admin1");
  assert.equal(auth.calls.length, 1);                       // only the owner disabled sign-in
});

test("a stale worker that fails after another admin completed the removal changes nothing", async () => {
  await unfinishedBlock();
  const g = gate();
  const auth = authFake();
  const stale = finish("admin1", { auth, now: clock(T0), hooks: { beforePhase: async (p) => { if (p === "disabled") await g.at(); } } });
  await g.arrived;                                          // admin 1 disabled sign-in, then stalled
  // Its claim expires; admin 2 takes over and completes.
  assert.equal((await finish("admin2", { auth, now: clock(T0 + LEASE_MS + 1) })).phase, "done");
  g.fail(Object.assign(new Error("late failure"), { code: "unavailable" }));
  await assert.rejects(stale, /late failure/);
  await assertCompletedOnce("admin2");
  const op = await get("adminOps/remove_p1");
  assert.equal(op.lastError && op.lastError.phase, "validating");   // only the original block's failure
  assert.equal(op.leaseTakeovers, 1);
  assert.equal(await get("auditEvents/remove_p1_incomplete_disabled"), null);
});

test("a stale worker can't move a completed removal back to an earlier phase", async () => {
  await unfinishedBlock();
  const g = gate();
  const slowAuth = { calls: [], fn: async (uid) => { slowAuth.calls.push(uid); await g.at(); } };
  const stale = finish("admin1", { auth: slowAuth, now: clock(T0) });
  await g.arrived;                                          // stuck inside the external Auth call
  assert.equal((await finish("admin2", { auth: authFake(), now: clock(T0 + LEASE_MS + 1) })).phase, "done");
  g.open();                                                 // admin 1's call returns; it tries validating → disabled
  await assert.rejects(stale, BUSY);
  await assertCompletedOnce("admin2");
});

test("a worker interrupted during task detachment: the claim blocks others until it expires; the cursor never moves back", async () => {
  // A team removal with three open tasks, detached one per chunk.
  await user("t1").set({ role: "member", status: "approved", name: "Tom Target" });
  for (const id of ["ta", "tb", "tc"]) await db.collection("tasks").doc(id).set({ title: id, status: "In Progress", owner: "Tom Target", ownerUid: "t1", assigneeUids: ["t1"], support: [] });
  const g = gate();
  let chunks = 0;
  const auth = authFake();
  const run = (callerUid, extra) => removeUserCore({ database: db, callerUid, targetUid: "t1", ...extra.args, deps: { disableAuthUser: auth.fn, detachPage: 1, ...extra.deps } });
  const interrupted = run("admin1", { args: { expectedStatus: "approved" }, deps: { now: clock(T0), hooks: { afterChunk: async () => { if (++chunks === 1) await g.at(); } } } });
  await g.arrived;                                          // one task detached, then the worker "dies"
  assert.equal((await get("adminOps/remove_t1")).taskCursor, "ta");
  await assert.rejects(run("admin2", { args: { resumeOnly: true }, deps: { now: clock(T0 + 1000) } }), BUSY);   // claim still live
  const r = await run("admin2", { args: { resumeOnly: true }, deps: { now: clock(T0 + LEASE_MS + 1) } });       // claim expired
  assert.equal(r.phase, "done");
  for (const id of ["ta", "tb", "tc"]) assert.deepEqual((await get(`tasks/${id}`)).assigneeUids, []);
  const cursor = (await get("adminOps/remove_t1")).taskCursor;
  g.open();                                                 // the old worker wakes up and tries its next chunk
  await assert.rejects(interrupted, BUSY);
  const op = await get("adminOps/remove_t1");
  assert.equal(op.taskCursor, cursor);                      // not moved back
  assert.equal(op.phase, "done");
  assert.equal(op.completedBy, "admin2");
  assert.equal((await get("auditEvents/remove_t1")).removedBy, "admin1");
});

test("concurrent completion and failure: whichever worker owns the removal decides; the other changes nothing", async () => {
  await unfinishedBlock();
  // Owner fails at the final step while a stale worker (claim expired) is still waiting to complete.
  const g = gate();
  const stale = finish("admin1", { auth: authFake(), now: clock(T0), hooks: { beforePhase: async (p) => { if (p === "tasks_detached") await g.at(); } } });
  await g.arrived;
  await assert.rejects(finish("admin2", { auth: authFake(), now: clock(T0 + LEASE_MS + 1),
    hooks: { beforePhase: async (p) => { if (p === "tasks_detached") throw Object.assign(new Error("record store down"), { code: "unavailable" }); } } }), /record store down/);
  g.open();                                                 // the stale worker now tries to complete
  await assert.rejects(stale, BUSY);
  let op = await get("adminOps/remove_p1");
  assert.equal(op.phase, "tasks_detached");                 // not completed by the stale worker
  assert.equal(op.lastError.phase, "tasks_detached");
  assert.equal((await get("users/p1")).removalState, "failed");
  assert.equal(await get("auditEvents/remove_p1"), null);
  // Finished later by anyone: one completion record, consistent state.
  await finish("admin1", { auth: authFake(), now: clock(T0 + 2 * LEASE_MS) });
  await assertCompletedOnce("admin1");
});

test("the reassignment decision is made once and kept on record; a worker taking over re-checks the person before moving more work", async () => {
  await user("t1").set({ role: "member", status: "approved", name: "Tom Target" });
  await user("r1").set({ role: "member", status: "approved", name: "Rae Receiver", skills: ["shoot"], location: ["479"] });
  for (const id of ["ta", "tb"]) await db.collection("tasks").doc(id).set({ title: id, status: "In Progress", owner: "Tom Target", ownerUid: "t1", assigneeUids: ["t1"], support: [] });
  const g = gate();
  let chunks = 0;
  const auth = authFake();
  const first = removeUserCore({ database: db, callerUid: "admin1", targetUid: "t1", expectedStatus: "approved", policy: { mode: "reassign", reassignToUid: "r1" },
    deps: { disableAuthUser: auth.fn, detachPage: 1, now: clock(T0), hooks: { afterChunk: async () => { if (++chunks === 1) await g.at(); } } } });
  await g.arrived;
  const decided = (await get("adminOps/remove_t1")).detachDecision;
  assert.equal(decided.mode, "reassign");
  assert.equal((await get("tasks/ta")).ownerUid, "r1");      // moved while they could take it
  await user("r1").update({ qa: true, skills: [] });        // the receiver can no longer take work
  const r = await removeUserCore({ database: db, callerUid: "admin2", targetUid: "t1", resumeOnly: true, deps: { disableAuthUser: auth.fn, detachPage: 1, now: clock(T0 + LEASE_MS + 1) } });
  const op = await get("adminOps/remove_t1");
  assert.deepEqual(op.detachDecision, decided);             // not re-decided: the original decision stays on record
  assert.equal((await get("tasks/ta")).ownerUid, "r1");      // completed work is not reverted
  const tb = await get("tasks/tb");
  assert.equal(tb.owner, "Pending");                         // the rest is left unassigned, not given to a QA reviewer
  assert.deepEqual(tb.assigneeUids, []);
  assert.match(r.reassignFallback, /QA reviewers/);
  assert.deepEqual([r.reassignment.reassigned, r.reassignment.unassigned, r.reassignment.outcome], [1, 1, "partial"]);
  g.open();
  await assert.rejects(first, BUSY);
  assert.equal(op.completedBy, "admin2");                    // attribution: finisher and decision maker
  assert.equal((await get("auditEvents/remove_t1")).removedBy, "admin1");
  assert.equal(auth.calls.length, 1);
});

/* ---- completion is atomic: audit event, op and profile marker together ---- */

test("a failure during final completion commits nothing; Finish then completes it once", async () => {
  await unfinishedBlock();
  let fail = true;
  const inCompletion = async () => { if (fail) { fail = false; throw Object.assign(new Error("commit failed"), { code: "unavailable" }); } };
  await assert.rejects(finish("admin1", { auth: authFake(), hooks: { inCompletion } }), /commit failed/);
  assert.equal(await get("auditEvents/remove_p1"), null);
  assert.equal((await get("adminOps/remove_p1")).phase, "tasks_detached");
  assert.equal((await get("users/p1")).removalState, "failed");
  await finish("admin2", { auth: authFake(), hooks: { inCompletion } });
  await assertCompletedOnce("admin2");
});

test("a completed removal whose profile marker was left unfinished or failed is repaired by Finish, with no external work", async () => {
  for (const marker of [{ removalState: "in_progress" }, { removalState: "failed", removalFailedPhase: "audited" }]) {
    await clearCol("adminOps"); await clearCol("auditEvents");
    await user("p1").set({ name: "Pat Pending", status: "removed", disabled: true, removedBy: "admin1", ...marker });
    await db.doc("adminOps/remove_p1").set({ type: "user_removal", reason: "registration_blocked", targetUid: "p1", requestedBy: "admin1", phase: "done", round: 1 });
    await db.doc("auditEvents/remove_p1").set({ type: "user_removed", targetUid: "p1", removedBy: "admin1" });
    const auth = authFake();
    for (let i = 0; i < 3; i++) {                            // repeated Finish removal
      const r = await finish("admin2", { auth });
      assert.equal(r.alreadyDone, true);
    }
    const p = await get("users/p1");
    assert.equal(p.removalState, "done");
    assert.equal(p.removalFailedPhase, undefined);
    assert.deepEqual(auth.calls, []);                        // no repeated external effects
    assert.deepEqual(await auditIds("p1"), ["remove_p1"]);   // audit history untouched
  }
});

test("a legacy operation whose profile no longer exists finishes without creating one", async () => {
  await user("p1").delete();
  await db.doc("adminOps/remove_p1").set({ type: "user_removal", targetUid: "p1", targetName: "Pat Pending", requestedBy: "admin1", phase: "tasks_detached", policy: { mode: "unassign" } });
  const r = await finish("admin2", { auth: authFake() });
  assert.equal(r.phase, "done");
  assert.equal(await get("users/p1"), null);
  assert.equal((await get("auditEvents/remove_p1")).removedBy, "admin1");
  assert.equal((await finish("admin2", { auth: authFake() })).alreadyDone, true);   // and again: still fine
});

/* ---- a retried block is the same decision: its application round is checked first ---- */

test("block retries: same round resumes or reports done; another round is refused before anything resumes; legacy ops without a round still resume", async () => {
  const block = (expectedRound, auth) => reg.rejectRegistrationCore({ database: db, callerUid: "admin1", data: { targetUid: "p1", mode: "block", expectedRound }, deps: { disableAuthUser: auth.fn, now: clock(T0) } });
  // Interrupted block.
  await unfinishedBlock();
  const before = await get("adminOps/remove_p1");
  await assert.rejects(block(2, authFake()), (e) => e.code === "failed-precondition" && /another review/.test(e.message));
  const untouched = await get("adminOps/remove_p1");
  assert.equal(untouched.attempts, before.attempts);         // nothing resumed
  assert.equal(untouched.phase, "validating");
  // Same round: resumes and completes.
  const auth = authFake();
  const r = await block(1, auth);
  assert.equal(r.phase, "done");
  assert.equal(r.resumed, true);
  // Previously completed block: same round reports done with no work; another round is refused.
  const again = await block(1, auth);
  assert.equal(again.phase, "done");
  assert.equal(auth.calls.length, 1);
  await assert.rejects(block(3, auth), (e) => e.code === "failed-precondition");
  assert.equal((await auditIds("p1")).filter((id) => id === "remove_p1").length, 1);

  // A block op from before rounds were stored: resumed for any caller-supplied round.
  for (const c of ["adminOps", "auditEvents"]) await clearCol(c);
  await user("p2").set({ name: "Lee Legacy", status: "removed", disabled: true, removedBy: "admin1" });
  await db.doc("adminOps/remove_p2").set({ type: "user_removal", reason: "registration_blocked", targetUid: "p2", targetName: "Lee Legacy", requestedBy: "admin1", phase: "validating", policy: { mode: "unassign" } });
  const legacy = await reg.rejectRegistrationCore({ database: db, callerUid: "admin2", data: { targetUid: "p2", mode: "block", expectedRound: 1 }, deps: { disableAuthUser: authFake().fn, now: clock(T0) } });
  assert.equal(legacy.phase, "done");
  assert.equal((await get("auditEvents/remove_p2")).removedBy, "admin1");
  assert.equal((await get("auditEvents/remove_p2")).completedBy, "admin2");
});

/* ---- the reassignment target is re-checked with every chunk of moved work ----
   Tom (t1) is removed and his open work reassigned to Rae (r1), one task per chunk.
   If Rae can no longer take production work part-way through, what was already
   moved stays with her, the rest is left unassigned, the stop is recorded and the
   admin is told only part was reassigned. Posted history and Tom's crew-only
   spot are handled as always. */
const QA_MSG = /QA reviewers/;
async function seedTeamRemoval() {
  await user("t1").set({ role: "member", status: "approved", name: "Tom Target" });
  await user("r1").set({ role: "member", status: "approved", name: "Rae Receiver", skills: ["shoot"], available: true });
  for (const id of ["ta", "tb", "tc"]) await db.collection("tasks").doc(id).set({ title: id, status: "In Progress", owner: "Tom Target", ownerUid: "t1", assigneeUids: ["t1"], support: [] });
  await db.collection("tasks").doc("td").set({ title: "td", status: "Planned", owner: "Al Admin", ownerUid: "admin2", assigneeUids: ["admin2", "t1"], support: [{ name: "Tom Target", uid: "t1" }] });
  await db.collection("tasks").doc("te").set({ title: "te", status: "Posted", owner: "Tom Target", ownerUid: "t1", assigneeUids: ["t1"], support: [] });
}
const removeTom = (callerUid, { args = {}, hooks = {}, now = clock(T0), auth = authFake() } = {}) =>
  removeUserCore({ database: db, callerUid, targetUid: "t1", ...args, deps: { disableAuthUser: auth.fn, detachPage: 1, now, hooks } });
const reassignArgs = { expectedStatus: "approved", policy: { mode: "reassign", reassignToUid: "r1" } };
// After the first chunk (ta) commits, change Rae's profile.
const afterFirstChunk = (change) => { let n = 0; return { afterChunk: async () => { if (++n === 1) await change(); } }; };
async function assertPartial(r, reason) {
  assert.equal((await get("tasks/ta")).ownerUid, "r1");                     // moved before the change: kept
  assert.deepEqual((await get("tasks/ta")).assigneeUids, ["r1"]);
  for (const id of ["tb", "tc"]) {
    const t = await get(`tasks/${id}`);
    assert.equal(t.owner, "Pending", id);
    assert.equal(t.ownerUid, "", id);
    assert.deepEqual(t.assigneeUids, [], `${id}: no production access for the ineligible person`);
  }
  const td = await get("tasks/td");                                         // crew-only spot: removed as always
  assert.deepEqual(td.support, []);
  assert.deepEqual(td.assigneeUids, ["admin2"]);
  assert.deepEqual((await get("tasks/te")).assigneeUids, ["t1"]);           // Posted history untouched
  const op = await get("adminOps/remove_t1");
  assert.equal(op.detachDecision.mode, "reassign");                         // the original decision, on record
  assert.equal(op.detachDecision.targetUid, "r1");
  assert.match(op.reassignStopped.reason, reason);
  assert.equal(op.reassignStopped.afterCursor, "ta");
  assert.match(op.reassignFallback, reason);
  assert.deepEqual(op.detachCounts, { reassigned: 1, unassigned: 2 });
  assert.match(r.reassignFallback, reason);
  assert.deepEqual(r.reassignment, { toUid: "r1", toName: "Rae Receiver", reassigned: 1, unassigned: 2, outcome: "partial", fallbackReason: op.reassignFallback });
  const audit = await get("auditEvents/remove_t1");
  assert.deepEqual(audit.reassignment, r.reassignment);                     // recorded once, with the outcome
  assert.equal((await auditIds("t1")).filter((id) => id === "remove_t1").length, 1);
}

for (const [label, change, reason] of [
  ["becomes a QA reviewer", { qa: true, skills: [] }, QA_MSG],
  ["is disabled", { disabled: true }, /active team member/],
  ["is removed", { status: "removed", disabled: true }, /active team member/],
  ["is marked unavailable", { available: false }, /marked unavailable/],
]) {
  test(`the replacement ${label} during the removal: moved work stays, the rest is left unassigned and reported`, async () => {
    await seedTeamRemoval();
    const r = await removeTom("admin1", { args: reassignArgs, hooks: afterFirstChunk(() => user("r1").update(change)) });
    assert.equal(r.phase, "done");
    await assertPartial(r, reason);
  });
}

test("the replacement's profile document deleted mid-removal counts as not found: the rest is left unassigned", async () => {
  await seedTeamRemoval();
  const r = await removeTom("admin1", { args: reassignArgs, hooks: afterFirstChunk(() => user("r1").delete()) });
  await assertPartial(r, /wasn't found/);
});

test("the replacement stays eligible: every open task is reassigned, nothing is reported", async () => {
  await seedTeamRemoval();
  const r = await removeTom("admin1", { args: reassignArgs, hooks: afterFirstChunk(() => user("r1").update({ department: "Video" })) });
  assert.equal(r.reassignFallback, undefined);
  assert.deepEqual([r.reassignment.reassigned, r.reassignment.unassigned, r.reassignment.outcome], [3, 0, "all"]);
  for (const id of ["ta", "tb", "tc"]) assert.deepEqual((await get(`tasks/${id}`)).assigneeUids, ["r1"], id);
  const op = await get("adminOps/remove_t1");
  assert.equal(op.reassignStopped, undefined);
  assert.equal(op.reassignFallback, undefined);
  assert.equal((await get("auditEvents/remove_t1")).reassignment.outcome, "all");
});

test("an unassign removal is unchanged and reports no reassignment", async () => {
  await seedTeamRemoval();
  const r = await removeTom("admin1", { args: { expectedStatus: "approved", policy: { mode: "unassign" } } });
  assert.equal(r.reassignFallback, undefined);
  assert.equal(r.reassignment, undefined);
  for (const id of ["ta", "tb", "tc"]) assert.equal((await get(`tasks/${id}`)).owner, "Pending");
  assert.deepEqual((await get("adminOps/remove_t1")).detachCounts, { unassigned: 3 });
  assert.equal((await get("auditEvents/remove_t1")).reassignment, undefined);
});

test("worker takeover after a partial reassignment: earlier work is kept, the new worker re-checks, the cursor never moves back", async () => {
  await seedTeamRemoval();
  const g = gate();
  const auth = authFake();
  // admin 1 moves ta to Rae, then its worker stalls (and its claim lapses).
  const first = removeTom("admin1", { args: reassignArgs, auth, hooks: afterFirstChunk(() => g.at()) });
  await g.arrived;
  await user("r1").update({ qa: true, skills: [] });
  await assert.rejects(removeTom("admin2", { args: { resumeOnly: true }, auth, now: clock(T0 + 1000) }), BUSY);   // claim still live
  const r = await removeTom("admin2", { args: { resumeOnly: true }, auth, now: clock(T0 + LEASE_MS + 1) });
  assert.equal(r.phase, "done");
  await assertPartial(r, QA_MSG);
  const cursor = (await get("adminOps/remove_t1")).taskCursor;
  g.open();                                                                  // the stale worker wakes up
  await assert.rejects(first, BUSY);
  const op = await get("adminOps/remove_t1");
  assert.equal(op.taskCursor, cursor);
  assert.equal(op.completedBy, "admin2");
  assert.equal(op.leaseTakeovers, 1);
  assert.equal((await get("auditEvents/remove_t1")).removedBy, "admin1");
  assert.equal((await get("tasks/ta")).ownerUid, "r1");                     // the stale worker reverted nothing
  assert.equal(auth.calls.length, 1);
});

test("once reassignment has stopped it stays stopped, even if the person becomes eligible again before a takeover", async () => {
  await seedTeamRemoval();
  const g = gate();
  let n = 0;
  // Chunk 1 (ta) reassigns; Rae becomes QA; chunk 2 (tb) records the stop; the worker stalls.
  const first = removeTom("admin1", { args: reassignArgs, hooks: { afterChunk: async () => {
    n++;
    if (n === 1) await user("r1").update({ qa: true, skills: [] });
    if (n === 2) await g.at();
  } } });
  await g.arrived;
  assert.equal((await get("adminOps/remove_t1")).reassignStopped.afterCursor, "ta");
  await user("r1").update({ qa: false, skills: ["shoot"] });               // eligible again
  const r = await removeTom("admin2", { args: { resumeOnly: true }, now: clock(T0 + LEASE_MS + 1) });
  await assertPartial(r, QA_MSG);                                           // tc still left unassigned
  g.open();
  await assert.rejects(first, BUSY);
});

test("a profile change racing a chunk: it waits for the chunk's transaction, so that chunk is judged on one consistent profile", async () => {
  await seedTeamRemoval();
  let written = false, profileWrite = null, sawWriteDuringChunk = null;
  const hooks = { inChunk: async ({ attempt, effective }) => {
    if (profileWrite || effective !== "reassign" || attempt !== 1) return;
    // While chunk 1's transaction (which has read Rae's profile) is open, an admin
    // makes Rae a QA reviewer.
    profileWrite = user("r1").update({ qa: true, skills: [] }).then(() => { written = true; });
    await new Promise((res) => setTimeout(res, 300));
    sawWriteDuringChunk = written;
  } };
  const r = await removeTom("admin1", { args: reassignArgs, hooks });
  await profileWrite;
  assert.equal(sawWriteDuringChunk, false);                                 // held back until the chunk committed
  assert.equal((await get("users/r1")).qa, true);                            // and then applied
  await assertPartial(r, QA_MSG);                                           // ta under the old profile, the rest under the new
});

test("re-running a completed partial removal changes nothing and reports the same outcome", async () => {
  await seedTeamRemoval();
  const first = await removeTom("admin1", { args: reassignArgs, hooks: afterFirstChunk(() => user("r1").update({ qa: true, skills: [] })) });
  const before = await get("adminOps/remove_t1");
  const auth = authFake();
  const again = await removeTom("admin2", { args: { resumeOnly: true }, auth });
  assert.equal(again.alreadyDone, true);
  assert.deepEqual(again.reassignment, first.reassignment);
  assert.equal(again.reassignFallback, first.reassignFallback);
  const after = await get("adminOps/remove_t1");
  assert.deepEqual(after.detachCounts, before.detachCounts);
  assert.equal(after.taskCursor, before.taskCursor);
  assert.equal(auth.calls.length, 0);
  await assertPartial(first, QA_MSG);
});
