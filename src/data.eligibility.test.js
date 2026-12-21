/* Staffing eligibility for disabled accounts (acceptance finding: a disabled, still
   "approved" profile was offered as an owner / crew / reassignment candidate; the
   server refused it). Pure — no Firebase.
   Run: node --test src/data.eligibility.test.js */
import { test } from "node:test";
import assert from "node:assert/strict";
import { isAssignable, isProductionMember, isActiveUser, autoAssign, crewReason } from "./data.js";

const member = { id: "m", name: "Mo", status: "approved", skills: ["shoot", "edit"], location: ["479"] };
const disabled = { id: "d", name: "Dee", status: "approved", disabled: true, skills: ["shoot", "edit"], location: ["479"] };
const disabledAdmin = { id: "da", name: "Dan", role: "admin", disabled: true, skills: ["shoot"], location: ["479"] };
const admin = { id: "a", name: "Ada", role: "admin", skills: ["shoot"], location: ["479"] };
const adminQa = { id: "aq", name: "Aqua", role: "admin", qa: true };
const qa = { id: "q", name: "Quinn", status: "approved", qa: true };
const away = { id: "w", name: "Wes", status: "approved", available: false, skills: ["shoot"], location: ["479"] };
const removed = { id: "r", name: "Rex", status: "removed", disabled: true, skills: ["shoot"] };
const pending = { id: "p", name: "Pat", status: "pending", skills: ["shoot"] };

test("a disabled account is never assignable, whatever its role or skills", () => {
  assert.equal(isActiveUser(disabled), false);
  assert.equal(isAssignable(disabled), false);
  assert.equal(isAssignable(disabledAdmin), false);
  assert.equal(isAssignable(removed), false);
});

test("the other eligibility rules are unchanged (combined roles included)", () => {
  assert.equal(isAssignable(member), true);
  assert.equal(isAssignable(admin), true, "an admin without QA can still be staffed");
  assert.equal(isAssignable(adminQa), false, "Admin+QA is never production personnel");
  assert.equal(isAssignable(qa), false);
  assert.equal(isAssignable(away), false);
  assert.equal(isAssignable(pending), false);
  assert.equal(isAssignable({ ...disabled, disabled: false }), true, "re-enabled → eligible again");
});

test("membership is unchanged: a disabled member still counts as production membership (Team shows their remaining work)", () => {
  assert.equal(isProductionMember(disabled), true);
  assert.equal(isProductionMember(qa), false);
});

test("auto-assign never staffs a disabled account, even the best-matching one", () => {
  const crew = autoAssign({ type: "Reel", owner: "Ada", location: "479" }, [disabled, admin, member]);
  assert.ok(crew.length > 0);
  assert.ok(!crew.some((c) => c.name === "Dee"), JSON.stringify(crew));
  assert.ok(!autoAssign({ type: "Reel", owner: "Ada", location: "479" }, [disabled, admin]).some((c) => c.name === "Dee"));
});

test("a disabled colleague is not counted as a lighter alternative in the crew reason", () => {
  const tasks = [{ status: "In Progress", owner: "Mo", type: "Reel", support: [] }, { status: "In Progress", owner: "Mo", type: "Reel", support: [] }];
  const withDisabled = crewReason({ name: "Mo", role: "shoot" }, [member, disabled], tasks);
  const without = crewReason({ name: "Mo", role: "shoot" }, [member], tasks);
  assert.equal(withDisabled, without);
});
