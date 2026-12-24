/* Registration decisions — the pure parts (configuration, target checks). The
   transactional behaviour runs on the emulator: test/registration-lifecycle.test.js.
   Run: npm run test:functions */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { cooldownDays, pendingTargetIssue, DEFAULT_COOLDOWN_DAYS } = require("./registration");

test("the reapplication cooldown is 7 days unless configured to a whole number of days (0–365)", () => {
  assert.equal(DEFAULT_COOLDOWN_DAYS, 7);
  assert.equal(cooldownDays({}), 7);
  assert.equal(cooldownDays({ REGISTRATION_REAPPLY_COOLDOWN_DAYS: "14" }), 14);
  assert.equal(cooldownDays({ REGISTRATION_REAPPLY_COOLDOWN_DAYS: "0" }), 0);
  for (const bad of ["-1", "1.5", "abc", "366", " "]) assert.equal(cooldownDays({ REGISTRATION_REAPPLY_COOLDOWN_DAYS: bad }), 7, bad);
});

test("only a pending, non-admin, active registration can be decided; each other state has its own refusal", () => {
  assert.equal(pendingTargetIssue({ status: "pending", role: "member" }), null);
  assert.deepEqual(pendingTargetIssue(null)[0], "not-found");
  assert.match(pendingTargetIssue({ status: "approved", role: "member" })[1], /already approved/);
  assert.match(pendingTargetIssue({ status: "rejected", role: "member" })[1], /already been rejected/);
  assert.match(pendingTargetIssue({ status: "removed", disabled: true })[1], /already been removed/);
  assert.match(pendingTargetIssue({ status: "pending", role: "member", disabled: true })[1], /already been removed/);
  assert.match(pendingTargetIssue({ status: "pending", role: "admin" })[1], /admin account can't be rejected/);
  for (const s of [{ status: "approved" }, { status: "rejected" }, { status: "removed" }, { status: "pending", role: "admin" }])
    assert.equal(pendingTargetIssue(s)[0], "failed-precondition");
});
