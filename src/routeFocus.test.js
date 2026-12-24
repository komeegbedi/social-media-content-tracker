/* Source guard for KB-02: the Board's route effect delegates to
   focusAfterRouteChange (rendered behaviour: routeFocus.ui.test.jsx), and every
   task card carries the id that fallback looks for. Run: node --test src/routeFocus.test.js */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("./App.jsx", import.meta.url), "utf8");

test("the route effect uses focusAfterRouteChange and no longer focuses main unconditionally", () => {
  assert.ok(app.includes('import { focusAfterRouteChange } from "./routeFocus.js";'));
  assert.ok(app.includes('focusAfterRouteChange(prev, { stayPut: nav.screen === "content" || hasOverlay(nav.overlay), main: contentRef.current });'));
  assert.doesNotMatch(app, /contentRef\.current\?\.focus\(/);
});

test("task cards carry data-task-id", () => {
  assert.match(app, /className="sb-task sb-task-act"[^>]*data-task-id=\{t\.id\}/);
});
