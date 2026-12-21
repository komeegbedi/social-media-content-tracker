/* Task detachment — pure policy validation + per-task patch.
   Run with: node --test functions/taskDetach.test.js */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { validatePolicy, detachPatch, reassignTargetIssue, REASSIGN_TARGET_REFUSED } = require("./taskDetach");

const byUid = {
  keep: { uid: "keep", name: "Keep User", status: "approved" },
  off: { uid: "off", name: "Off", status: "approved", disabled: true },
};

test("validatePolicy: unassign needs no target", () => {
  assert.deepEqual(validatePolicy({ mode: "unassign" }, byUid, "gone"), { ok: true, resolvedTargetName: null });
  assert.deepEqual(validatePolicy(undefined, byUid, "gone"), { ok: true, resolvedTargetName: null }); // default
});

test("validatePolicy: reassign resolves the target's name from its uid", () => {
  assert.deepEqual(validatePolicy({ mode: "reassign", reassignToUid: "keep" }, byUid, "gone"),
    { ok: true, resolvedTargetName: "Keep User" });
});

test("validatePolicy: rejects a bad mode, a missing target, self-target, or an inactive target", () => {
  assert.equal(validatePolicy({ mode: "bogus" }, byUid, "gone").error[0], "invalid-argument");
  assert.equal(validatePolicy({ mode: "reassign", reassignToUid: "ghost" }, byUid, "gone").error[0], "invalid-argument");
  assert.equal(validatePolicy({ mode: "reassign", reassignToUid: "gone" }, byUid, "gone").error[0], "failed-precondition");
  assert.equal(validatePolicy({ mode: "reassign", reassignToUid: "off" }, byUid, "gone").error[0], "failed-precondition");
});

test("reassignTargetIssue: every refusal carries the stable structured reason the removal dialog acts on", () => {
  const cases = [
    [null, "not_found"],
    [{ status: "approved", disabled: true }, "inactive"],
    [{ status: "pending" }, "inactive"],
    [{ status: "approved", qa: true }, "qa"],
    [{ role: "admin", status: "approved", qa: true }, "qa"],
    [{ status: "approved", available: false }, "unavailable"],
  ];
  for (const [u, why] of cases) assert.deepEqual(reassignTargetIssue(u)[2], { reason: REASSIGN_TARGET_REFUSED, why });
  assert.equal(REASSIGN_TARGET_REFUSED, "reassign_target_ineligible");
  assert.equal(reassignTargetIssue({ status: "approved" }), null);
  assert.deepEqual(validatePolicy({ mode: "reassign", reassignToUid: "gone" }, byUid, "gone").error[2], { reason: REASSIGN_TARGET_REFUSED, why: "self" });
  assert.equal(validatePolicy({ mode: "bogus" }, byUid, "gone").error[2], undefined, "not a target refusal");
  assert.equal(validatePolicy({ mode: "reassign" }, byUid, "gone").error[2], undefined, "no target chosen: not a target refusal");
});

test("detachPatch: owner reassigned or set Pending; crew removed; uninvolved → null", () => {
  const owned = { owner: "Gone User", support: [] };
  assert.equal(detachPatch(owned, "Gone User", "reassign", "Keep User").owner, "Keep User");
  assert.equal(detachPatch(owned, "Gone User", "unassign", null).owner, "Pending");

  const crew = { owner: "Someone", support: [{ name: "Gone User", role: "shoot" }, { name: "Al", role: "edit" }] };
  const p = detachPatch(crew, "Gone User", "unassign", null);
  assert.deepEqual(p.support, [{ name: "Al", role: "edit" }]);
  assert.equal(p.owner, undefined); // not the owner → owner untouched

  assert.equal(detachPatch({ owner: "Al", support: [{ name: "Bo" }] }, "Gone User", "unassign", null), null);
});

test("detachPatch: reassign with no resolved target falls back to Pending", () => {
  assert.equal(detachPatch({ owner: "Gone User" }, "Gone User", "reassign", null).owner, "Pending");
});

/* ---- UID-based assignment identity maintenance (feature/assigned-team-workflow) ---- */
test("detachPatch: UNASSIGN owner clears ownerUid and drops them from assigneeUids", () => {
  const t = { owner: "Gone User", ownerUid: "gone", support: [{ name: "Bo", uid: "bo", role: "edit" }], assigneeUids: ["gone", "bo"] };
  const p = detachPatch(t, "Gone User", "unassign", null, "gone", null);
  assert.equal(p.owner, "Pending");
  assert.equal(p.ownerUid, "");
  assert.deepEqual(p.assigneeUids, ["bo"]);           // gone removed, crew kept
});

test("detachPatch: REASSIGN owner stamps the target's uid into ownerUid + assigneeUids", () => {
  const t = { owner: "Gone User", ownerUid: "gone", support: [], assigneeUids: ["gone"] };
  const p = detachPatch(t, "Gone User", "reassign", "Keep User", "gone", "keep");
  assert.equal(p.owner, "Keep User");
  assert.equal(p.ownerUid, "keep");
  assert.deepEqual(p.assigneeUids, ["keep"]);
});

test("detachPatch: removing a CREW member drops their uid from support + assigneeUids", () => {
  const t = { owner: "Al", ownerUid: "al", support: [{ name: "Gone User", uid: "gone", role: "edit" }, { name: "Bo", uid: "bo", role: "shoot" }], assigneeUids: ["al", "gone", "bo"] };
  const p = detachPatch(t, "Gone User", "unassign", null, "gone", null);
  assert.deepEqual(p.support, [{ name: "Bo", uid: "bo", role: "shoot" }]);
  assert.deepEqual(p.assigneeUids.sort(), ["al", "bo"]);
});

test("detachPatch: matches by UID even if the display name changed (rename-safe)", () => {
  const t = { owner: "New Display Name", ownerUid: "gone", support: [], assigneeUids: ["gone"] };
  const p = detachPatch(t, "Old Tombstone Name", "unassign", null, "gone", null);  // name mismatch, uid matches
  assert.ok(p, "still detached via uid");
  assert.equal(p.ownerUid, "");
});

/* ---- Finding 4.4: the reassignment target must be able to take production work ---- */
test("4.4: validatePolicy refuses a QA reviewer (Admin+QA too) or an unavailable member as the target", () => {
  const people = {
    qa: { uid: "qa", name: "Quinn", status: "approved", qa: true },
    adminQa: { uid: "adminQa", name: "Ari", role: "admin", status: "approved", qa: true },
    away: { uid: "away", name: "Ava", status: "approved", available: false },
    pending: { uid: "pending", name: "Pat", status: "pending" },
    admin: { uid: "admin", name: "Ada", role: "admin", status: "approved" },
    member: { uid: "member", name: "Mel", status: "approved" },
  };
  for (const uid of ["qa", "adminQa", "away", "pending"]) {
    const r = validatePolicy({ mode: "reassign", reassignToUid: uid }, people, "gone");
    assert.equal(r.error && r.error[0], "failed-precondition", uid);
  }
  assert.deepEqual(validatePolicy({ mode: "reassign", reassignToUid: "admin" }, people, "gone"), { ok: true, resolvedTargetName: "Ada" }, "Admin without QA has production authority");
  assert.deepEqual(validatePolicy({ mode: "reassign", reassignToUid: "member" }, people, "gone"), { ok: true, resolvedTargetName: "Mel" });
});

/* ---- uid identity wins: a task with uid identity is matched by uid only, so a
   namesake's work is never detached (mirrors RemoveUserModal's `owned`) ---- */
test("detachPatch: a namesake's uid-identity task is untouched (owner and crew)", () => {
  const owned = { owner: "Sam Lee", ownerUid: "sam2", support: [], assigneeUids: ["sam2"] };
  assert.equal(detachPatch(owned, "Sam Lee", "unassign", null, "sam1", null), null);
  const crew = { owner: "Al", ownerUid: "al", support: [{ name: "Sam Lee", uid: "sam2", role: "edit" }], assigneeUids: ["al", "sam2"] };
  assert.equal(detachPatch(crew, "Sam Lee", "unassign", null, "sam1", null), null);
});
test("detachPatch: on a uid-identity task an unresolved name-only entry isn't matched by name", () => {
  const t = { owner: "Sam Lee", ownerUid: "", support: [{ name: "Sam Lee", role: "edit" }], assigneeUids: [] };
  assert.equal(detachPatch(t, "Sam Lee", "unassign", null, "sam1", null), null);
});
test("detachPatch: legacy tasks (no assigneeUids) still match by name; uid entries by uid", () => {
  assert.equal(detachPatch({ owner: "Sam Lee", support: [] }, "Sam Lee", "unassign", null, "sam1", null).owner, "Pending");
  const mixed = { owner: "Al", support: [{ name: "Sam Lee", role: "edit" }, { name: "Sam Lee", uid: "sam2", role: "shoot" }] };
  assert.deepEqual(detachPatch(mixed, "Sam Lee", "unassign", null, "sam1", null).support, [{ name: "Sam Lee", uid: "sam2", role: "shoot" }]);
});
