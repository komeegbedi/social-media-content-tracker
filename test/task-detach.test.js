/* Task detachment — Firestore-bound (emulator).
   Proves chunked, resumable reassignment: posted history preserved, >500 affected
   writes handled safely, and a crash between chunks resumes with no duplicate
   effect. Also the full removeUserCore integration (reassign policy end-to-end).

     node --test test/task-detach.test.js      (vs a running emulator)
     npm run test:emulator                     (throwaway emulator) */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.GCLOUD_PROJECT = "demo-detach-test";
process.env.FIRESTORE_EMULATOR_HOST ||= "127.0.0.1:8080";
process.env.FUNCTIONS_EMULATOR = "true";

const { db } = await import("../functions/lib.js");
const { detachTasks } = await import("../functions/taskDetach.js");
const { removeUserCore } = await import("../functions/removeUser.js");

const GONE = "Gone User";
const tasksCol = () => db.collection("tasks");
const get = (id) => tasksCol().doc(id).get().then((s) => (s.exists ? s.data() : null));

async function clearCol(path) {
  for (;;) {
    const snap = await db.collection(path).limit(400).get();
    if (snap.empty) break;
    const b = db.batch(); snap.docs.forEach((d) => b.delete(d.ref)); await b.commit();
  }
}
// Seed N active tasks owned by GONE (padded ids so __name__ ordering is stable).
async function seedOwned(n, prefix = "t") {
  for (let i = 0; i < n; i += 400) {
    const b = db.batch();
    for (let j = i; j < Math.min(i + 400, n); j++) {
      b.set(tasksCol().doc(`${prefix}${String(j).padStart(4, "0")}`), { owner: GONE, status: "In Progress", support: [] });
    }
    await b.commit();
  }
}
const newOp = async (id, extra = {}) => {
  await db.collection("adminOps").doc(id).set({ type: "user_removal", phase: "tokens_cleared", ...extra });
  return db.collection("adminOps").doc(id);
};

beforeEach(async () => { await clearCol("tasks"); await clearCol("adminOps"); await clearCol("users"); });

test("posted tasks are preserved; active owner/crew are detached", async () => {
  await tasksCol().doc("active").set({ owner: GONE, status: "In Progress", support: [{ name: GONE, role: "shoot" }] });
  await tasksCol().doc("posted").set({ owner: GONE, status: "Posted", support: [{ name: GONE, role: "shoot" }] });
  await tasksCol().doc("crew").set({ owner: "Al", status: "Planned", support: [{ name: GONE, role: "edit" }] });
  const opRef = await newOp("op1");

  await detachTasks({ db, opRef, userName: GONE, mode: "unassign", resolvedTargetName: null });

  assert.equal((await get("active")).owner, "Pending");
  assert.deepEqual((await get("active")).support, []);
  assert.equal((await get("posted")).owner, GONE);            // history untouched
  assert.deepEqual((await get("posted")).support, [{ name: GONE, role: "shoot" }]);
  assert.equal((await get("crew")).owner, "Al");             // not the owner
  assert.deepEqual((await get("crew")).support, []);
});

test("trashed tasks are preserved (skipped) during detachment, exactly like Posted history", async () => {
  await tasksCol().doc("active").set({ owner: GONE, status: "In Progress", support: [] });
  await tasksCol().doc("trashed").set({ owner: GONE, status: "In Progress", support: [{ name: GONE, role: "edit" }], deletedAt: new Date() });
  const opRef = await newOp("optrash");

  await detachTasks({ db, opRef, userName: GONE, mode: "unassign", resolvedTargetName: null });

  assert.equal((await get("active")).owner, "Pending", "active task detached");
  // The trashed task keeps the removed user as owner AND crew — its data is untouched.
  assert.equal((await get("trashed")).owner, GONE);
  assert.deepEqual((await get("trashed")).support, [{ name: GONE, role: "edit" }]);
});

test("more than 500 affected tasks are handled in bounded chunks", async () => {
  await seedOwned(900);
  const opRef = await newOp("op2");
  await detachTasks({ db, opRef, userName: GONE, mode: "unassign", resolvedTargetName: null, page: 400 });
  const snap = await tasksCol().where("owner", "==", "Pending").get();
  assert.equal(snap.size, 900); // every one detached, across 3 chunks
});

test("a crash between chunks resumes from the cursor with no duplicate effect", async () => {
  await seedOwned(900);
  const opRef = await newOp("op3");
  let crashed = false;
  const hooks = { afterChunk: async () => { if (!crashed) { crashed = true; throw new Error("crash after chunk 1"); } } };

  await assert.rejects(detachTasks({ db, opRef, userName: GONE, mode: "unassign", resolvedTargetName: null, page: 400, hooks }));
  const afterCrash = (await tasksCol().where("owner", "==", "Pending").get()).size;
  assert.equal(afterCrash, 400);                              // only the first chunk committed
  assert.ok((await opRef.get()).data().taskCursor);          // cursor persisted

  // Resume — finishes the rest, and never re-touches chunk 1.
  await detachTasks({ db, opRef, userName: GONE, mode: "unassign", resolvedTargetName: null, page: 400, hooks });
  assert.equal((await tasksCol().where("owner", "==", "Pending").get()).size, 900);
});

test("removeUserCore reassigns active work end-to-end via the saga", async () => {
  await db.collection("users").doc("admin1").set({ role: "admin", status: "approved", name: "Ada" });
  await db.collection("users").doc("keep").set({ role: "member", status: "approved", name: "Keep User" });
  await db.collection("users").doc("gone").set({ role: "member", status: "approved", name: GONE });
  await tasksCol().doc("x").set({ owner: GONE, status: "In Progress", support: [] });
  await tasksCol().doc("done").set({ owner: GONE, status: "Posted", support: [] });

  const r = await removeUserCore({
    database: db, callerUid: "admin1", targetUid: "gone",
    policy: { mode: "reassign", reassignToUid: "keep" },
    deps: { disableAuthUser: async () => {} },
  });
  assert.equal(r.phase, "done");
  assert.equal((await get("x")).owner, "Keep User");         // active work reassigned
  assert.equal((await get("done")).owner, GONE);            // posted history kept
  assert.equal((await db.doc("users/gone").get()).data().status, "removed");
});

/* ---- Finding 4.4: the target is re-checked when the tasks are actually moved ---- */
test("4.4: a removal requested with a QA target is refused before anything happens", async () => {
  await db.collection("users").doc("adm").set({ role: "admin", status: "approved", name: "Ada Admin" });
  await db.collection("users").doc("adm2").set({ role: "admin", status: "approved", name: "Al Admin" });
  await db.collection("users").doc("gone").set({ role: "member", status: "approved", name: GONE });
  await db.collection("users").doc("qa").set({ status: "approved", name: "Quinn", qa: true });
  await seedOwned(2, "q");
  await assert.rejects(
    removeUserCore({ database: db, callerUid: "adm", targetUid: "gone", policy: { mode: "reassign", reassignToUid: "qa" }, deps: { disableAuthUser: async () => {} } }),
    (e) => e.code === "failed-precondition");
  assert.equal((await db.doc("users/gone").get()).data().disabled, undefined, "nothing was done");
  assert.equal((await get("q0000")).owner, GONE);
});

test("4.4: a target who became ineligible before the detach phase → tasks left unassigned, reported, consistently across a resume", async () => {
  await db.collection("users").doc("adm").set({ role: "admin", status: "approved", name: "Ada Admin" });
  await db.collection("users").doc("adm2").set({ role: "admin", status: "approved", name: "Al Admin" });
  await db.collection("users").doc("gone").set({ role: "member", status: "approved", name: GONE });
  await db.collection("users").doc("heir").set({ role: "member", status: "approved", name: "Heir" });
  await tasksCol().doc("u0001").set({ owner: GONE, ownerUid: "gone", assigneeUids: ["gone"], status: "In Progress", support: [] });
  await tasksCol().doc("u0002").set({ owner: GONE, ownerUid: "gone", assigneeUids: ["gone"], status: "Planned", support: [] });
  let crashed = false;
  const hooks = { afterDisable: async () => {
    if (crashed) return;
    crashed = true;
    await db.doc("users/heir").update({ qa: true });     // meanwhile: the target became a QA reviewer
    throw new Error("crash after Auth disable");
  } };
  const deps = { disableAuthUser: async () => {}, hooks };
  await assert.rejects(removeUserCore({ database: db, callerUid: "adm", targetUid: "gone", policy: { mode: "reassign", reassignToUid: "heir" }, deps }));
  const r = await removeUserCore({ database: db, callerUid: "adm", targetUid: "gone", deps });   // the admin retries
  assert.equal(r.phase, "done");
  assert.match(r.reassignFallback, /QA reviewers/);
  for (const id of ["u0001", "u0002"]) {
    const t = await get(id);
    assert.equal(t.owner, "Pending", id);
    assert.equal(t.ownerUid, "", id);
    assert.deepEqual(t.assigneeUids, [], `${id}: the QA user got no production access`);
  }
  const op = (await db.doc("adminOps/remove_gone").get()).data();
  assert.equal(op.detachDecision.mode, "unassign");
});

test("4.4: an eligible target still receives the work (control)", async () => {
  await db.collection("users").doc("adm").set({ role: "admin", status: "approved", name: "Ada Admin" });
  await db.collection("users").doc("adm2").set({ role: "admin", status: "approved", name: "Al Admin" });
  await db.collection("users").doc("gone").set({ role: "member", status: "approved", name: GONE });
  await db.collection("users").doc("heir").set({ role: "member", status: "approved", name: "Heir" });
  await tasksCol().doc("v0001").set({ owner: GONE, ownerUid: "gone", assigneeUids: ["gone"], status: "In Progress", support: [] });
  const r = await removeUserCore({ database: db, callerUid: "adm", targetUid: "gone", policy: { mode: "reassign", reassignToUid: "heir" }, deps: { disableAuthUser: async () => {} } });
  assert.equal(r.reassignFallback, undefined);
  const t = await get("v0001");
  assert.equal(t.owner, "Heir");
  assert.deepEqual(t.assigneeUids, ["heir"]);
});

/* ---- Cross-cutting: an admin edit to a task while the removal is detaching it ---- */
test("an assignment change made while the detach chunk is in flight is kept (the chunk is re-read)", async () => {
  await tasksCol().doc("w0001").set({ owner: GONE, ownerUid: "gone", assigneeUids: ["gone"], status: "In Progress", support: [] });
  await tasksCol().doc("w0002").set({ owner: "Other", ownerUid: "other", assigneeUids: ["other", "gone"], status: "In Progress", support: [{ name: GONE, uid: "gone" }] });
  const opRef = db.collection("adminOps").doc("op-race");
  await opRef.set({ phase: "tokens_cleared" });
  let attempts = 0;
  await detachTasks({
    db, opRef, userName: GONE, mode: "unassign", resolvedTargetName: null, removedUid: "gone", resolvedTargetUid: null,
    hooks: { beforeCommit: async (attempt) => {
      attempts = attempt;
      // first attempt only: an admin adds a crew member to w0002 after the chunk was read
      if (attempt === 1) await tasksCol().doc("w0002").update({ support: [{ name: GONE, uid: "gone" }, { name: "New Crew", uid: "newcrew" }], assigneeUids: ["other", "gone", "newcrew"] });
    } },
  });
  assert.equal(attempts, 2, "the chunk was refused once and re-read");
  const t2 = await get("w0002");
  assert.deepEqual(t2.support, [{ name: "New Crew", uid: "newcrew" }], "the admin's new crew member is kept; the removed user is gone");
  assert.deepEqual(t2.assigneeUids.sort(), ["newcrew", "other"]);
  assert.equal((await get("w0001")).owner, "Pending");
});

test("removing one of two people with the same name never detaches the other's work", async () => {
  // the person being removed ("gone") and a teammate with the same display name ("twin")
  await tasksCol().doc("mine").set({ owner: GONE, ownerUid: "gone", status: "In Progress", support: [], assigneeUids: ["gone"] });
  await tasksCol().doc("theirs").set({ owner: GONE, ownerUid: "twin", status: "In Progress", support: [], assigneeUids: ["twin"] });
  await tasksCol().doc("theirCrew").set({ owner: "Al", ownerUid: "al", status: "Planned", support: [{ name: GONE, uid: "twin", role: "edit" }], assigneeUids: ["al", "twin"] });
  await tasksCol().doc("legacy").set({ owner: GONE, status: "Planned", support: [] });     // no uid identity: name fallback
  const opRef = await newOp("op-twin");

  await detachTasks({ db, opRef, userName: GONE, mode: "unassign", resolvedTargetName: null, removedUid: "gone" });

  const mine = await get("mine");
  assert.equal(mine.owner, "Pending"); assert.equal(mine.ownerUid, ""); assert.deepEqual(mine.assigneeUids, []);
  const theirs = await get("theirs");
  assert.equal(theirs.owner, GONE); assert.equal(theirs.ownerUid, "twin"); assert.deepEqual(theirs.assigneeUids, ["twin"]);
  assert.deepEqual((await get("theirCrew")).support, [{ name: GONE, uid: "twin", role: "edit" }]);
  assert.equal((await get("legacy")).owner, "Pending");
});
