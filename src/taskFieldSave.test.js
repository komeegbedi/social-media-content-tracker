/* Per-field saves for content links and "Waiting on" (finding 1.2).
   Run: node --test src/taskFieldSave.test.js */
import { test } from "node:test";
import assert from "node:assert/strict";
import { initFieldState, reconcileFieldState, editField, planFieldSave, settleFieldSave, pendingLinkEdits,
  linkView, markLinksSaved, classifySaveError, normalizeLinkEdits, saveConfirmed, hasUnsavedFieldEdits } from "./taskFieldSave.js";

const task = (over = {}) => ({ type: "Poster", links: { ig: "https://x.com/ig", landscape: "https://x.com/land" }, blockedOn: "", ...over });

test("a clean field follows the server, so focus+blur with no typing writes nothing", () => {
  let s = initFieldState(task());
  const remote = task({ links: { ig: "https://x.com/ig", landscape: "https://x.com/land-B" }, blockedOn: "Pastor approval" });
  s = reconcileFieldState(s, remote);
  assert.equal(s["links.landscape"].value, "https://x.com/land-B");
  assert.equal(s.blockedOn.value, "Pastor approval");
  assert.equal(planFieldSave(s, "links.landscape", remote).skip, "unchanged");
  assert.equal(planFieldSave(s, "blockedOn", remote).skip, "unchanged", "the blocker someone else set is not cleared");
});

test("an edited field keeps its local text; other fields still follow the server", () => {
  let s = editField(initFieldState(task()), "links.ig", "https://x.com/ig-A");
  s = reconcileFieldState(s, task({ links: { ig: "https://x.com/ig-B", landscape: "https://x.com/land-B" } }));
  assert.equal(s["links.ig"].value, "https://x.com/ig-A");
  assert.equal(s["links.landscape"].value, "https://x.com/land-B");
  const p = planFieldSave(s, "links.ig", task());
  assert.deepEqual([p.field, p.value, p.seq], ["links.ig", "https://x.com/ig-A", 1]);
});

test("rapid edits: an older save's response can't override the newer one", () => {
  let s = editField(initFieldState(task()), "links.ig", "https://x.com/1");
  const a = planFieldSave(s, "links.ig", task()); s = a.state;
  s = editField(s, "links.ig", "https://x.com/2");
  const b = planFieldSave(s, "links.ig", task()); s = b.state;
  s = settleFieldSave(s, "links.ig", b.seq, false, "unavailable");
  s = settleFieldSave(s, "links.ig", a.seq, true);                 // late success of the OLD save
  assert.equal(s["links.ig"].status, "failed");
  assert.equal(s["links.ig"].value, "https://x.com/2");
});

test("a failed save keeps the text and can be retried with a new sequence", () => {
  let s = editField(initFieldState(task()), "blockedOn", "  music  ");
  const p = planFieldSave(s, "blockedOn", task()); s = p.state;
  assert.equal(p.value, "music");
  assert.equal(s.blockedOn.status, "saving");
  s = settleFieldSave(s, "blockedOn", p.seq, false, "permission");
  assert.deepEqual([s.blockedOn.status, s.blockedOn.value, s.blockedOn.error], ["failed", "music", "permission"]);
  const r = planFieldSave(s, "blockedOn", task());
  assert.equal(r.seq, p.seq + 1);
  s = settleFieldSave(r.state, "blockedOn", r.seq, true);
  assert.equal(s.blockedOn.status, "clean");
  // a failed edit whose value later appears on the server becomes clean
  const f = settleFieldSave(planFieldSave(editField(initFieldState(task()), "blockedOn", "x"), "blockedOn", task()).state, "blockedOn", 1, false);
  assert.equal(reconcileFieldState(f, task({ blockedOn: "x" })).blockedOn.status, "clean");
});

test("invalid links are never persisted; clearing is allowed", () => {
  const s = editField(initFieldState(task()), "links.ig", "not a url");
  assert.deepEqual(planFieldSave(s, "links.ig", task()), { skip: "invalid" });
  const c = planFieldSave(editField(initFieldState(task()), "links.ig", ""), "links.ig", task());
  assert.equal(c.value, "");
});

test("pending link edits = dirty/saving/failed link fields, trimmed; never the blocker", () => {
  let s = initFieldState(task());
  s = editField(s, "links.ig", " https://x.com/new ");
  s = editField(s, "blockedOn", "waiting");
  assert.deepEqual(pendingLinkEdits(s), { ig: "https://x.com/new" });
  assert.equal(linkView(s).landscape, "https://x.com/land");
  s = markLinksSaved(s, { ig: "https://x.com/new" });
  assert.deepEqual(pendingLinkEdits(s), {});
});

test("legacy task without links or blocker", () => {
  const s = initFieldState({ type: "Reel" });
  assert.equal(s["links.video"].value, "");
  assert.equal(s.blockedOn.value, "");
  assert.equal(planFieldSave(s, "links.video", { type: "Reel" }).skip, "unchanged");
});

test("error classification and transition-edit validation", () => {
  assert.equal(classifySaveError({ code: "permission-denied" }), "permission");
  assert.equal(classifySaveError({ code: "firestore/unavailable" }), "unavailable");
  assert.equal(classifySaveError(new Error("x")), "other");
  assert.deepEqual(normalizeLinkEdits({ ig: " https://x.com/a ", video: "" }), { ok: true, edits: { ig: "https://x.com/a", video: "" } });
  assert.deepEqual(normalizeLinkEdits({ ig: "nope" }), { ok: false, key: "ig" });
  assert.deepEqual(normalizeLinkEdits({ __proto__x: "https://x.com" }), { ok: false, key: "__proto__x" });
});

test("saveConfirmed: only the latest save, and only while the field still holds the written value", () => {
  const task = { links: {}, blockedOn: "" };
  let s = initFieldState(task);
  s = editField(s, "blockedOn", "A");
  const a = planFieldSave(s, "blockedOn", task); s = a.state;
  s = editField(s, "blockedOn", "B");                                // typed during save A
  s = settleFieldSave(s, "blockedOn", a.seq, true);                  // A acknowledged
  assert.equal(saveConfirmed(s, "blockedOn", a.seq, a.value), false, "A's ack must not confirm B");
  assert.equal(s.blockedOn.status, "dirty");
  const b = planFieldSave(s, "blockedOn", { ...task, blockedOn: "A" }); s = b.state;
  s = settleFieldSave(s, "blockedOn", b.seq, true);
  assert.equal(saveConfirmed(s, "blockedOn", b.seq, b.value), true);
  assert.equal(saveConfirmed(s, "blockedOn", a.seq, a.value), false, "an older seq never confirms");
});

test("hasUnsavedFieldEdits: dirty or failed and different from live; saving and reverted edits don't count", () => {
  const task = { links: { video: "https://x.test/v" }, blockedOn: "" };
  let s = initFieldState(task);
  assert.equal(hasUnsavedFieldEdits(s, task), false);
  s = editField(s, "blockedOn", "venue");
  assert.equal(hasUnsavedFieldEdits(s, task), true);
  const p = planFieldSave(s, "blockedOn", task); s = p.state;           // saving
  assert.equal(hasUnsavedFieldEdits(s, task), false);
  s = settleFieldSave(s, "blockedOn", p.seq, false, "permission");      // refused
  assert.equal(hasUnsavedFieldEdits(s, task), true);
  let r = editField(initFieldState(task), "links.video", " https://x.test/v ");   // same value, re-typed
  assert.equal(hasUnsavedFieldEdits(r, task), false);
});
