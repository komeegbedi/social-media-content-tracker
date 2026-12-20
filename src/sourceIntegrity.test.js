/* Finding 5.2 — first-party source is plain text: no literal control bytes
   (NUL etc.), so grep, diff and review tools treat every file as text. The
   delimiters that were literal bytes are now escapes with the SAME runtime
   value — the identities below were recorded from the code before the change,
   so stored import ids and comment de-duplication are unchanged.
   Run: node --test src/sourceIntegrity.test.js */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { commentKey, mergeComments } from "./data.js";
import { normalizeRow, buildRowKeys } from "./importPlan.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = /\.(js|jsx|mjs|cjs|css|html|json|md|rules)$/;
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out); else if (SOURCE.test(name)) out.push(p);
  }
  return out;
}

test("no literal control characters in first-party source (tab, newline and carriage return aside)", () => {
  const files = ["src", "functions", "scripts", "test", "docs"].flatMap((d) => walk(join(ROOT, d)))
    .concat(["firestore.rules", "storage.rules", "firebase.json", "index.html"].map((f) => join(ROOT, f)));
  const bad = files.filter((f) => /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(readFileSync(f, "latin1")));
  assert.deepEqual(bad.map((f) => f.slice(ROOT.length + 1)), []);
});

test("comment identity is unchanged: author, text and time joined by U+0000", () => {
  assert.equal(commentKey({ who: "Ada", txt: "hi", tm: 1700000000000 }), "Ada\u0000hi\u00001700000000000");
  assert.equal(commentKey({}), "\u0000\u00000");
  // the delimiter keeps "a"+"bc" and "ab"+"c" apart
  assert.notEqual(commentKey({ who: "a", txt: "bc", tm: 1 }), commentKey({ who: "ab", txt: "c", tm: 1 }));
});

test("de-duplication still collapses a migrated comment with its embedded twin", () => {
  const legacy = [{ who: "Ada", txt: "Looks good", tm: 1700000000000 }];
  const sub = [{ id: "c1", who: "Ada", txt: "Looks good", tm: { seconds: 1700000000, nanoseconds: 0 } }];
  const merged = mergeComments(legacy, sub);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].source, "sub");
});

test("import row identity is unchanged (ids recorded from the code before the change)", async () => {
  const rows = [{ Title: "Easter Reel", Owner: "Ada" }, { Owner: "Ada", Title: "Easter Reel" }, { Title: "Poster", Date: "2026-04-05" }];
  assert.equal(normalizeRow(rows[0]), "Owner=Ada\u0001Title=Easter Reel");
  const keys = await buildRowKeys(rows);
  assert.deepEqual(keys.map((k) => k.id), ["imp_661fb6a1c2e91873e6c6665a01705e4d", "imp_905f9a406ee7eb716b86b07ac2cecec7", "imp_0b35c64be0cb6b59c37ea7096af198f7"]);
  assert.deepEqual(keys.map((k) => k.occurrence), [0, 1, 0]);
});
