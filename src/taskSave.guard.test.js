/* SOURCE GUARD for task saves in src/App.jsx (findings 1.1 and 1.2).
   TaskEditor and TaskDetail live in App.jsx (which imports Firebase), so their wiring is
   pinned here; the decisions themselves are tested in taskEdit.test.js,
   taskFieldSave.test.js, workflowTransition.test.js and, against the rules,
   test/task-concurrency.test.js.
   Run: node --test src/taskSave.guard.test.js */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "App.jsx"), "utf8");
const between = (a, b) => { const i = src.indexOf(a); assert.ok(i >= 0, a); return src.slice(i, src.indexOf(b, i + a.length)); };

test("1.1 the editor's save is a transaction that writes only the planned fields", () => {
  const save = between("const saveTask = async (t, edit = {}) => {", "// Wrap a mutation with consistent feedback");
  assert.match(save, /runTransaction\(db, async \(tx\) => \{/);
  assert.match(save, /planTaskEdit\(snap\.exists\(\) \? snap\.data\(\) : null, edit\.baseline/);
  assert.match(save, /tx\.update\(ref, \{ \.\.\.p\.update, updatedAt: serverTimestamp\(\) \}\)/);
  assert.doesNotMatch(save, /updateDoc\(doc\(db, "tasks", id\), \{ \.\.\.rest/, "no whole-snapshot write");
  const editor = between("function TaskEditor(", "function CrewRow(");
  assert.match(editor, /baselineRef\.current = editorSnapshot\(task, \{ defaultReminders \}\)/);
  assert.match(editor, /onSave\(payload, task \? \{ baseline: baselineRef\.current, force \} : undefined\)/);
  assert.match(editor, /e\.code === "task-edit\/conflict"/);
});

test("1.2 production fields: 'Saved' only after the write resolves; failures are kept and reported", () => {
  const detail = between("function TaskDetail(", "\nfunction ");
  const save = detail.slice(detail.indexOf("const saveField = async (field) => {"), detail.indexOf("const fieldStatus"));
  const awaitAt = save.indexOf("await (field === \"blockedOn\"");
  assert.ok(awaitAt > 0, "the write is awaited");
  assert.ok(save.indexOf("flashSaved()") > awaitAt, "'Saved' is flashed only after the awaited write");
  assert.match(save, /catch \(e\) \{/);
  assert.match(save, /else onSaveError && onSaveError\(e\)/, "a rejection after the drawer closed is still reported");
  assert.doesNotMatch(detail, /saveFn\(b\); flashSaved\(\);/);
  assert.doesNotMatch(detail, /onLinks\(next\); flashSaved\(\);/);
});

test("1.2 links are written per key; transitions carry link EDITS, never a whole links map", () => {
  assert.match(src, /\{ \[`links\.\$\{key\}`\]: value, updatedAt: serverTimestamp\(\) \}/);
  assert.doesNotMatch(src, /\{ links, updatedAt: serverTimestamp\(\) \}/, "no whole-map link write");
  assert.doesNotMatch(src, /extra\.links = \{ \.\.\.links \}/, "the action no longer sends the draft map");
  assert.match(src, /onAction\(action, \{\}, Object\.keys\(edits\)\.length \? edits : undefined\)/);
  assert.match(src, /runAdvance\(task\.id, \{ fromStatus: task\.status, toStatus: action\.to, kind: action\.kind, extra, linkEdits \}/);
  assert.match(src, /disabled=\{submitBlocked \|\| advancing\}/, "one guided action at a time");
});

test("1.2 the workflow transaction is re-run once when the rules refuse a race loser", () => {
  assert.match(src, /const advanceTask = \(taskId, opts\) => retryTransitionOnce\(\(\) =>/);
});
