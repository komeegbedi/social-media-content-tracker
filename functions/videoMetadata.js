/* IFC Creative Academy — fetchVideoMetadata (callable).

   Editors paste a video LINK; the client parses/normalises it (src/academyVideo.js)
   and asks the server for display metadata (title, creator, thumbnail) so the
   editor can see a preview before saving and so the lesson can attribute the
   external creator. The browser can't call YouTube's oEmbed endpoint directly
   (no CORS), so this runs server-side. It only ever requests the official oEmbed
   endpoints listed in the oEmbed provider registry (https://oembed.com/providers.json):
   https://www.youtube.com/oembed and https://vimeo.com/api/oembed.json —
   with a URL BUILT from the validated provider + id. A user-supplied URL is never
   fetched. No API keys are involved. Google Drive exposes no public metadata
   endpoint; the client falls back to "no preview".

   Returned: { provider, id, title, author, authorUrl, thumbnailUrl, sourceUrl,
               available: true } or { available: false, reason } */
const { onCall, HttpsError } = require("firebase-functions/v2/https");

const YT_ID = /^[A-Za-z0-9_-]{11}$/;
const VIMEO_ID = /^\d{6,12}$/;
const VIMEO_HASH = /^[a-f0-9]{6,16}$/i;

/* Build the oEmbed request for a validated reference, or null if unsupported. */
function oembedRequest({ provider, id, hash }) {
  if (provider === "youtube" && YT_ID.test(String(id || ""))) {
    const sourceUrl = `https://www.youtube.com/watch?v=${id}`;
    return { sourceUrl, url: `https://www.youtube.com/oembed?url=${encodeURIComponent(sourceUrl)}&format=json`, fallbackThumb: null };
  }
  if (provider === "vimeo" && VIMEO_ID.test(String(id || ""))) {
    const h = hash && VIMEO_HASH.test(hash) ? `/${String(hash).toLowerCase()}` : "";
    const sourceUrl = `https://vimeo.com/${id}${h}`;
    return { sourceUrl, url: `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(sourceUrl)}`, fallbackThumb: null };
  }
  return null;
}

/* Normalise an oEmbed payload into the small shape we store on a lesson. */
function normalizeOembed(provider, id, sourceUrl, body, fallbackThumb) {
  const str = (v, n) => (typeof v === "string" ? v.trim().slice(0, n) : "");
  const httpsOnly = (u) => (/^https:\/\/[^\s"'<>]+$/.test(u) ? u : "");
  const thumb = httpsOnly(str(body && body.thumbnail_url, 500)) || fallbackThumb || "";
  return {
    provider, id, sourceUrl, available: true,
    title: str(body && body.title, 200),
    author: str(body && body.author_name, 120),
    authorUrl: httpsOnly(str(body && body.author_url, 300)),
    thumbnailUrl: thumb,
    // Vimeo's oEmbed includes `duration` (seconds); YouTube's does not — its
    // duration is measured in the editor with the IFrame Player API instead.
    durationSec: body && Number.isFinite(Number(body.duration)) && Number(body.duration) > 0 ? Math.round(Number(body.duration)) : null,
  };
}

/* One oEmbed request with a single deadline covering the WHOLE exchange —
   connecting, headers and reading the body — and a size cap enforced while
   reading (with or without Content-Length). Never throws; never retries (the
   editor can ask again). The provider's body is never logged.
   → { ok: true, body } | { ok: false, kind: "timeout"|"network"|"status"|"too-large"|"bad-response", status? } */
const OEMBED_TIMEOUT_MS = 8000;
const OEMBED_MAX_BYTES = 64 * 1024;      // oEmbed answers are ~1–2 KB
async function fetchOembed(url, { fetchImpl = fetch, timeoutMs = OEMBED_TIMEOUT_MS, maxBytes = OEMBED_MAX_BYTES } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  let reader = null;
  const stop = () => { if (reader) reader.cancel().catch(() => {}); };
  ctl.signal.addEventListener("abort", stop);
  try {
    let res;
    try { res = await fetchImpl(url, { signal: ctl.signal, headers: { "User-Agent": "ifc-creatives-board/academy" } }); }
    catch { return { ok: false, kind: ctl.signal.aborted ? "timeout" : "network" }; }
    if (!res.ok) { if (res.body) res.body.cancel().catch(() => {}); return { ok: false, kind: "status", status: res.status }; }
    const declared = Number(res.headers && res.headers.get && res.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > maxBytes) { if (res.body) res.body.cancel().catch(() => {}); return { ok: false, kind: "too-large" }; }
    if (!res.body || typeof res.body.getReader !== "function") return { ok: false, kind: "bad-response" };
    reader = res.body.getReader();
    const chunks = []; let size = 0;
    try {
      for (;;) {
        if (ctl.signal.aborted) return { ok: false, kind: "timeout" };
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) { stop(); return { ok: false, kind: "too-large" }; }
        chunks.push(value);
      }
    } catch { return { ok: false, kind: ctl.signal.aborted ? "timeout" : "network" }; }
    if (ctl.signal.aborted) return { ok: false, kind: "timeout" };   // cancelled mid-read: never a partial body
    let body;
    try { body = JSON.parse(Buffer.concat(chunks.map((c) => Buffer.from(c))).toString("utf8")); }
    catch { return { ok: false, kind: "bad-response" }; }
    // an oEmbed answer is an object with at least a title or a thumbnail
    if (!body || typeof body !== "object" || Array.isArray(body)
      || (typeof body.title !== "string" && typeof body.thumbnail_url !== "string")) return { ok: false, kind: "bad-response" };
    return { ok: true, body };
  } finally {
    clearTimeout(timer);
    ctl.signal.removeEventListener("abort", stop);
  }
}

/* What an editor is told when there's no preview. */
function unavailable(r) {
  if (r.kind === "timeout" || r.kind === "network") return { available: false, reason: "Couldn't reach the video provider. Try again.", retryable: true };
  if (r.kind === "status" && (r.status === 401 || r.status === 403)) return { available: false, reason: "This video is private or embedding is restricted." };
  if (r.kind === "status" && r.status === 404) return { available: false, reason: "We couldn't find this video. Check the link." };
  if (r.kind === "status") return { available: false, reason: "The provider didn't return a preview.", retryable: true };
  return { available: false, reason: "The provider sent a preview we couldn't use." };
}

async function videoMetadataFor(d, opts = {}) {
  const reqd = oembedRequest({ provider: d.provider, id: d.id, hash: d.hash });
  if (!reqd) return { available: false, reason: "No preview is available for this provider." };
  const r = await fetchOembed(reqd.url, opts);
  if (!r.ok) return unavailable(r);
  return normalizeOembed(d.provider, d.id, reqd.sourceUrl, r.body, reqd.fallbackThumb);
}

const fetchVideoMetadata = onCall({ memory: "256MiB", timeoutSeconds: 15 }, async (req) => {
  if (!req.auth) throw new HttpsError("unauthenticated", "Sign in to continue.");
  // Only Academy editors author lessons; learners never need this endpoint.
  const { db } = require("./lib");
  const { isEditorProfile } = require("./linkMetadata");
  const prof = await db.collection("users").doc(req.auth.uid).get();
  if (!isEditorProfile(prof.exists ? prof.data() : null)) throw new HttpsError("permission-denied", "Only Academy editors can fetch video previews.");
  return videoMetadataFor(req.data || {});
});

module.exports = { fetchVideoMetadata, oembedRequest, normalizeOembed, fetchOembed, videoMetadataFor, OEMBED_MAX_BYTES, OEMBED_TIMEOUT_MS };
