/* Leaving an Academy editor with unsaved work — the decisions, pure and framework-free
   (Node-tested in academyLeaveGuard.test.js; used by useWorkspaceLeaveGuard). Finding 1.7.

   Every way out is held while an edit isn't safely saved — links, breadcrumbs AND
   Back/Forward — and the held navigation is then completed exactly as it was requested
   (React Router's blocker.proceed() replays a held Back/Forward with its real distance,
   and a link with its query, hash and state). */
export const UNSAVED_STATES = ["pending", "saving", "error", "conflict", "offline"];
export const CANT_SAVE_STATES = ["error", "conflict", "offline"];

// Hold this navigation? Same answer for links (PUSH/REPLACE) and Back/Forward (POP).
export function shouldHoldLeave({ saveState, here = false, released = false }) {
  return UNSAVED_STATES.includes(saveState) && !here && !released;
}

// While a navigation is held: "flush" (save now), "wait" (a save is running),
// "proceed" (saved — carry on), or "ask" (it can't be saved — confirm before discarding).
export function heldStep(saveState) {
  if (saveState === "pending") return "flush";
  if (saveState === "saving") return "wait";
  if (CANT_SAVE_STATES.includes(saveState)) return "ask";
  return "proceed";
}
