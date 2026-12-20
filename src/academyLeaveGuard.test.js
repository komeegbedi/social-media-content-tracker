/* Leaving an editor with unsaved work (finding 1.7). Run: node --test src/academyLeaveGuard.test.js */
import { test } from "node:test";
import assert from "node:assert/strict";
import { shouldHoldLeave, heldStep, UNSAVED_STATES } from "./academyLeaveGuard.js";

test("every way out is held while an edit isn't safely saved — Back/Forward included", () => {
  for (const s of UNSAVED_STATES) assert.equal(shouldHoldLeave({ saveState: s }), true, s);
  for (const s of ["idle", "saved"]) assert.equal(shouldHoldLeave({ saveState: s }), false, s);
  assert.equal(shouldHoldLeave.length, 1, "the decision doesn't take a history action: POP is not exempt");
});

test("never held within the same item, or after a deliberate exit", () => {
  assert.equal(shouldHoldLeave({ saveState: "pending", here: true }), false);
  assert.equal(shouldHoldLeave({ saveState: "error", released: true }), false);
});

test("while held: save now, wait, carry on, or ask", () => {
  assert.equal(heldStep("pending"), "flush");
  assert.equal(heldStep("saving"), "wait");
  for (const s of ["error", "conflict", "offline"]) assert.equal(heldStep(s), "ask", s);
  for (const s of ["saved", "idle"]) assert.equal(heldStep(s), "proceed", s);
});
