/* Video metadata callable — pure parts. Run: node --test functions/videoMetadata.test.js */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { oembedRequest, normalizeOembed } = require("./videoMetadata");

test("oEmbed requests are built from the validated provider + id only (official endpoints, no user URL)", () => {
  const yt = oembedRequest({ provider: "youtube", id: "dQw4w9WgXcQ" });
  assert.equal(yt.url, "https://www.youtube.com/oembed?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DdQw4w9WgXcQ&format=json");
  assert.equal(yt.fallbackThumb, null, "no undocumented thumbnail URL patterns — only oEmbed's thumbnail_url");
  const v = oembedRequest({ provider: "vimeo", id: "76979871", hash: "ABCDEF12" });
  assert.equal(v.url, "https://vimeo.com/api/oembed.json?url=https%3A%2F%2Fvimeo.com%2F76979871%2Fabcdef12");
  assert.equal(oembedRequest({ provider: "gdrive", id: "1aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456" }), null);
  assert.equal(oembedRequest({ provider: "youtube", id: "../evil" }), null);
  assert.equal(oembedRequest({ provider: "youtube", id: "https://evil.example/x" }), null);
});

test("normalizeOembed keeps only safe, bounded fields; non-https thumbnails are dropped; fallback thumb used", () => {
  const m = normalizeOembed("youtube", "dQw4w9WgXcQ", "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    { title: "T", author_name: "A", author_url: "javascript:alert(1)", thumbnail_url: "http://insecure/x.jpg", html: "<iframe>" }, null);
  assert.deepEqual(m, { provider: "youtube", id: "dQw4w9WgXcQ", sourceUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", available: true, title: "T", author: "A", authorUrl: "", thumbnailUrl: "", durationSec: null });
  const ok = normalizeOembed("youtube", "dQw4w9WgXcQ", "s", { thumbnail_url: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg" }, null);
  assert.equal(ok.thumbnailUrl, "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg", "the provider's own https thumbnail_url is kept");
  assert.equal(normalizeOembed("vimeo", "1", "https://vimeo.com/1", null, null).thumbnailUrl, "");
  assert.equal(normalizeOembed("vimeo", "1", "https://vimeo.com/1", { title: "x".repeat(500) }, null).title.length, 200);
});

test("duration: taken from a provider-supplied positive number only (Vimeo); never invented", () => {
  assert.equal(normalizeOembed("vimeo", "1", "s", { duration: 62 }, null).durationSec, 62);
  assert.equal(normalizeOembed("vimeo", "1", "s", { duration: 0 }, null).durationSec, null);
  assert.equal(normalizeOembed("vimeo", "1", "s", { duration: "abc" }, null).durationSec, null);
  assert.equal(normalizeOembed("youtube", "x", "s", { title: "no duration in YouTube oEmbed" }, null).durationSec, null);
});

/* ---- the oEmbed fetch: one deadline for the whole exchange, a size cap while
   reading, controlled answers for anything unexpected (mocked providers only) ---- */
const { fetchOembed, videoMetadataFor, OEMBED_MAX_BYTES } = require("./videoMetadata");
const enc = (s) => new TextEncoder().encode(s);
// A provider response whose body arrives in chunks; `delays[i]` ms before chunk i.
// Honours the request's abort signal like fetch does (the read fails once aborted).
function provider({ status = 200, chunks = [JSON.stringify({ title: "T", author_name: "A", thumbnail_url: "https://i.example/t.jpg" })], headers = {}, delays = [], headerDelay = 0, fail = null } = {}) {
  const calls = { cancelled: false };
  const impl = async (url, { signal }) => {
    calls.url = url;
    if (fail) throw fail;
    if (headerDelay) await new Promise((res, rej) => { const t = setTimeout(res, headerDelay); signal.addEventListener("abort", () => { clearTimeout(t); rej(Object.assign(new Error("aborted"), { name: "AbortError" })); }); });
    let i = 0;
    const body = new ReadableStream({
      async pull(c) {
        if (i >= chunks.length) { c.close(); return; }
        const d = delays[i] || 0;
        if (d) await new Promise((res) => setTimeout(res, d));
        if (signal.aborted) { c.error(Object.assign(new Error("aborted"), { name: "AbortError" })); return; }
        c.enqueue(enc(chunks[i++]));
      },
      cancel() { calls.cancelled = true; },
    });
    const h = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
    return { ok: status >= 200 && status < 300, status, headers: { get: (k) => h.get(k.toLowerCase()) ?? null }, body };
  };
  return { impl, calls };
}
const timersLeft = () => process.getActiveResourcesInfo().filter((r) => r === "Timeout").length;

test("normal metadata response", async () => {
  const p = provider();
  const r = await videoMetadataFor({ provider: "vimeo", id: "76979871", hash: "abcdef12" }, { fetchImpl: p.impl });
  assert.equal(r.available, true); assert.equal(r.title, "T"); assert.equal(r.author, "A");
  assert.equal(p.calls.url, "https://vimeo.com/api/oembed.json?url=https%3A%2F%2Fvimeo.com%2F76979871%2Fabcdef12");
});

test("unsupported providers are never fetched", async () => {
  const p = provider();
  const r = await videoMetadataFor({ provider: "gdrive", id: "1aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456" }, { fetchImpl: p.impl });
  assert.equal(r.available, false); assert.equal(p.calls.url, undefined);
});

test("delayed headers past the deadline → timeout (retryable)", async () => {
  const r = await fetchOembed("https://vimeo.com/api/oembed.json?x", { fetchImpl: provider({ headerDelay: 200 }).impl, timeoutMs: 40 });
  assert.deepEqual(r, { ok: false, kind: "timeout" });
  const v = await videoMetadataFor({ provider: "youtube", id: "dQw4w9WgXcQ" }, { fetchImpl: provider({ headerDelay: 200 }).impl, timeoutMs: 40 });
  assert.equal(v.available, false); assert.equal(v.retryable, true);
});

test("a body that arrives slowly (within the deadline) is read in full", async () => {
  const json = JSON.stringify({ title: "Slow but fine" });
  const r = await fetchOembed("u", { fetchImpl: provider({ chunks: [json.slice(0, 5), json.slice(5)], delays: [10, 10] }).impl, timeoutMs: 500 });
  assert.equal(r.ok, true); assert.equal(r.body.title, "Slow but fine");
});

test("the deadline still applies while the body is being read", async () => {
  const json = JSON.stringify({ title: "Too slow" });
  const p = provider({ chunks: [json.slice(0, 5), json.slice(5)], delays: [0, 300] });
  const started = Date.now();
  const r = await fetchOembed("u", { fetchImpl: p.impl, timeoutMs: 50 });
  assert.deepEqual(r, { ok: false, kind: "timeout" });
  assert.ok(Date.now() - started < 290, "gave up at the deadline, not after the body");
});

test("oversized response: refused from Content-Length before reading", async () => {
  const p = provider({ headers: { "content-length": OEMBED_MAX_BYTES + 1 } });
  assert.deepEqual(await fetchOembed("u", { fetchImpl: p.impl }), { ok: false, kind: "too-large" });
  assert.equal(p.calls.cancelled, true);
});

test("oversized response without Content-Length: reading stops at the cap", async () => {
  const big = "x".repeat(16 * 1024);
  const p = provider({ chunks: Array.from({ length: 50 }, () => big) });
  assert.deepEqual(await fetchOembed("u", { fetchImpl: p.impl }), { ok: false, kind: "too-large" });
  assert.equal(p.calls.cancelled, true);
  const v = await videoMetadataFor({ provider: "youtube", id: "dQw4w9WgXcQ" }, { fetchImpl: provider({ chunks: Array.from({ length: 50 }, () => big) }).impl });
  assert.equal(v.available, false); assert.match(v.reason, /couldn't use/);
});

test("invalid JSON and unexpected structures are controlled answers, never a blank 'available' preview", async () => {
  for (const chunks of [["{not json"], ["[1,2,3]"], ["null"], ['{"type":"video"}'], ["<html>sign in</html>"]]) {
    assert.deepEqual(await fetchOembed("u", { fetchImpl: provider({ chunks }).impl }), { ok: false, kind: "bad-response" }, chunks[0]);
    const v = await videoMetadataFor({ provider: "youtube", id: "dQw4w9WgXcQ" }, { fetchImpl: provider({ chunks }).impl });
    assert.equal(v.available, false);
  }
});

test("provider errors keep their meaning", async () => {
  const at = async (status) => videoMetadataFor({ provider: "youtube", id: "dQw4w9WgXcQ" }, { fetchImpl: provider({ status }).impl });
  assert.match((await at(401)).reason, /private or embedding is restricted/);
  assert.match((await at(403)).reason, /private or embedding is restricted/);
  assert.match((await at(404)).reason, /couldn't find this video/);
  const e = await at(500); assert.equal(e.available, false); assert.equal(e.retryable, true);
});

test("a failed or aborted request is a controlled, retryable answer", async () => {
  const net = await fetchOembed("u", { fetchImpl: provider({ fail: new TypeError("fetch failed") }).impl });
  assert.deepEqual(net, { ok: false, kind: "network" });
  const ab = await fetchOembed("u", { fetchImpl: provider({ fail: Object.assign(new Error("aborted"), { name: "AbortError" }) }).impl });
  assert.equal(ab.ok, false);
});

test("no timers are left running after any outcome", async () => {
  const before = timersLeft();
  await fetchOembed("u", { fetchImpl: provider().impl, timeoutMs: 5000 });
  await fetchOembed("u", { fetchImpl: provider({ status: 500 }).impl, timeoutMs: 5000 });
  await fetchOembed("u", { fetchImpl: provider({ chunks: ["{bad"] }).impl, timeoutMs: 5000 });
  await fetchOembed("u", { fetchImpl: provider({ fail: new TypeError("x") }).impl, timeoutMs: 5000 });
  assert.equal(timersLeft(), before);
});
