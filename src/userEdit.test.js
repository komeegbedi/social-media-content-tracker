/* Team-member editor save planning (src/userEdit.js). Run: node --test src/userEdit.test.js */
import { test } from "node:test";
import assert from "node:assert/strict";
import { userForm, userPayload, changedUserFields, planUserSave, userSaveErrorText } from "./userEdit.js";

const MEMBER = { name: "Mel Member", role: "member", status: "approved", skills: ["edit"], location: ["479"], departments: ["Video"], notifPrefs: { push: false } };

test("only the fields the admin changed are written (never the whole snapshot)", () => {
  const baseline = userForm(MEMBER);
  const payload = userPayload({ ...baseline, lead: true });
  assert.deepEqual(changedUserFields(baseline, payload), { lead: true });
  const plan = planUserSave({ current: { ...MEMBER, notifPrefs: { push: true }, appearance: "dark" }, baseline, payload });
  assert.deepEqual(plan, { ok: true, patch: { lead: true } }, "the person's own settings, changed meanwhile, are untouched");
});

test("a field someone else also changed is a conflict; nothing is written", () => {
  const baseline = userForm(MEMBER);
  const payload = userPayload({ ...baseline, skills: ["edit", "shoot"] });
  const plan = planUserSave({ current: { ...MEMBER, skills: ["design"] }, baseline, payload });
  assert.equal(plan.ok, false);
  assert.equal(plan.code, "conflict");
  assert.deepEqual(plan.fields, ["skills"]);
  // A different field changed by someone else is not a conflict.
  assert.equal(planUserSave({ current: { ...MEMBER, lead: true }, baseline, payload }).ok, true);
});

test("removed or disabled accounts are never edited; approval only acts on a pending profile", () => {
  const pending = { ...MEMBER, status: "pending" };
  const baseline = userForm(pending), payload = userPayload(baseline);
  assert.equal(planUserSave({ current: null, baseline, payload, approve: true }).code, "not-found");
  assert.equal(planUserSave({ current: { ...pending, status: "removed", disabled: true }, baseline, payload, approve: true }).code, "removed");
  assert.equal(planUserSave({ current: { ...MEMBER, disabled: true }, baseline, payload }).code, "removed");
  assert.equal(planUserSave({ current: { ...pending, status: "approved" }, baseline, payload, approve: true }).code, "already");
  assert.deepEqual(planUserSave({ current: pending, baseline, payload, approve: true }), { ok: true, patch: {} });
});

test("role rules: a QA reviewer keeps no production attributes; the last active admin keeps admin", () => {
  // Turning QA on clears the production fields in the same write.
  const baseline = userForm(MEMBER);
  const qa = planUserSave({ current: MEMBER, baseline, payload: userPayload({ ...baseline, qa: true }) });
  assert.equal(qa.ok, true);
  assert.deepEqual(qa.patch.skills, []);
  assert.equal(qa.patch.qa, true);
  // Someone else made them QA meanwhile; this editor adds a skill → refused, not written.
  const nowQa = { ...MEMBER, qa: true, skills: [], location: [], departments: ["QA"], available: false };
  const b2 = userForm({ ...MEMBER, skills: [] });
  const add = planUserSave({ current: nowQa, baseline: b2, payload: userPayload({ ...b2, location: ["479", "828"] }) });
  assert.equal(add.ok, false);
  assert.equal(add.code, "conflict");
  // Demoting the only active admin is refused; with another admin it goes ahead.
  const admin = { name: "Ada", role: "admin", status: "approved" };
  const ab = userForm(admin), demote = userPayload({ ...ab, role: "member" });
  assert.equal(planUserSave({ current: admin, baseline: ab, payload: demote, activeAdmins: 1 }).code, "last-admin");
  assert.equal(planUserSave({ current: admin, baseline: ab, payload: demote, activeAdmins: 2 }).ok, true);
});

test("errors are shown in words, never as raw error text", () => {
  assert.match(userSaveErrorText({ code: "permission-denied", message: "Missing or insufficient permissions. internal detail" }), /don't have permission/);
  assert.match(userSaveErrorText({ code: "unavailable", message: "Failed to get document because the client is offline." }), /Couldn't reach the server/);
  assert.equal(userSaveErrorText({ code: "internal", message: "stack trace here" }), "Couldn't save. Your changes are still here: try again.");
  assert.match(userSaveErrorText({ code: "conflict", message: "Someone else changed this person's details while you were editing." }), /Someone else/);
});

test("an approval is only for the application round the editor was opened on", () => {
  const base = userForm({ name: "Nia", status: "pending" });
  const payload = { ...base, skills: ["edit"], location: ["479"] };
  // Same round (legacy profile without a round is round 1): approved.
  assert.equal(planUserSave({ current: { name: "Nia", status: "pending" }, baseline: base, payload, approve: true, expectedRound: 1 }).ok, true);
  assert.equal(planUserSave({ current: { name: "Nia", status: "pending", applicationRound: 3 }, baseline: base, payload, approve: true, expectedRound: 3 }).ok, true);
  // Rejected and applied again since the editor opened: refused, nothing to write.
  const stale = planUserSave({ current: { name: "Nia", status: "pending", applicationRound: 2 }, baseline: base, payload, approve: true, expectedRound: 1 });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, "stale-round");
  assert.equal(userSaveErrorText(Object.assign(new Error(stale.message), { code: stale.code })), stale.message);
  // An ordinary edit (not an approval), or an older caller without a round: not checked.
  assert.equal(planUserSave({ current: { name: "Nia", status: "pending", applicationRound: 2 }, baseline: base, payload, expectedRound: 1 }).ok, true);
  assert.equal(planUserSave({ current: { name: "Nia", status: "pending", applicationRound: 2 }, baseline: base, payload, approve: true }).ok, true);
  // The status checks still come first: a rejected profile isn't "pending".
  assert.equal(planUserSave({ current: { name: "Nia", status: "rejected", applicationRound: 1 }, baseline: base, payload, approve: true, expectedRound: 1 }).code, "not-pending");
});
