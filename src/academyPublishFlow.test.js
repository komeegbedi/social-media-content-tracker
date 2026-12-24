/* Publish phases (finding 1.9). Run: node --test src/academyPublishFlow.test.js */
import { test } from "node:test";
import assert from "node:assert/strict";
import { runPublishPhases } from "./academyPublishFlow.js";

const deferred = () => { let resolve, reject; const p = new Promise((a, b) => { resolve = a; reject = b; }); return { p, resolve, reject }; };

test("the confirmed result is recorded BEFORE the refresh runs", async () => {
  const order = []; const refresh = deferred();
  const run = runPublishPhases({ prepare: async () => 4, publish: async (rev) => ({ rev: rev + 1 }),
    onPublished: (r) => order.push(`published:${r.rev}`), refresh: () => { order.push("refresh"); return refresh.p; } });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(order, ["published:5", "refresh"]);
  refresh.resolve();
  assert.deepEqual(await run, { ok: true, result: { rev: 5 }, refreshError: null });
});

test("a refresh failure after a confirmed publish is a refresh problem, never a publish failure", async () => {
  let published = 0, publishCalls = 0;
  const err = Object.assign(new Error("Failed to get document because the client is offline."), { code: "unavailable" });
  const out = await runPublishPhases({ prepare: async () => 1, publish: async () => { publishCalls += 1; return { rev: 2 }; },
    onPublished: () => { published += 1; }, refresh: async () => { throw err; } });
  assert.equal(out.ok, true);
  assert.equal(out.refreshError, err);
  assert.equal(published, 1);
  assert.equal(publishCalls, 1);
});

test("prepare and publish failures stop the flow at that phase", async () => {
  const calls = [];
  const p1 = await runPublishPhases({ prepare: async () => { throw new Error("unsaved"); }, publish: async () => calls.push("publish"), onPublished: () => calls.push("on"), refresh: async () => calls.push("refresh") });
  assert.equal(p1.phase, "prepare"); assert.deepEqual(calls, []);
  const p2 = await runPublishPhases({ prepare: async () => 1, publish: async () => { throw Object.assign(new Error("x"), { code: "conflict" }); }, onPublished: () => calls.push("on"), refresh: async () => calls.push("refresh") });
  assert.equal(p2.phase, "publish"); assert.equal(p2.error.code, "conflict"); assert.deepEqual(calls, []);
});

test("a throwing display callback can't turn a confirmed publish into a failure", async () => {
  const out = await runPublishPhases({ prepare: async () => 1, publish: async () => ({ rev: 2 }), onPublished: () => { throw new Error("render"); }, refresh: async () => {} });
  assert.equal(out.ok, true);
});
