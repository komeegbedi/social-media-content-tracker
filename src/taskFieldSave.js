/* Per-field saves for a task's production fields (content links + "Waiting on") —
   pure, framework-free (Node-tested in taskFieldSave.test.js). Finding 1.2.

   Each field has its own state:
     { value, status: "clean" | "dirty" | "saving" | "failed", seq, error }
   • A CLEAN field follows the server: a newer value written by someone else replaces it
     (so focusing and leaving a field never writes an old value back).
   • An edited field keeps the local text until its save is acknowledged; a failed save
     keeps the text so it can be retried.
   • Each save gets a sequence number; a response for an older save is ignored, so an
     earlier response can never overwrite newer input or state.
   • Links are written per key (links.<key>), never as a whole map from client state. */
import { LINK_FIELDS, isValidUrl } from "./data.js";

export const LINK_KEYS = Object.keys(LINK_FIELDS);
export const FIELD_KEYS = [...LINK_KEYS.map((k) => `links.${k}`), "blockedOn"];

const isLinkField = (field) => field.startsWith("links.");
const linkKey = (field) => field.slice("links.".length);
const trim = (v) => String(v ?? "").trim();

export function liveValue(task, field) {
  if (!task) return "";
  if (isLinkField(field)) return String(((task.links || {})[linkKey(field)]) ?? "");
  return String(task[field] ?? "");
}

export function initFieldState(task) {
  return Object.fromEntries(FIELD_KEYS.map((f) => [f, { value: liveValue(task, f), status: "clean", seq: 0, error: null }]));
}

// Fold in a new server snapshot.
export function reconcileFieldState(state, task) {
  let changed = false;
  const next = {};
  for (const f of FIELD_KEYS) {
    const s = state[f] || { value: "", status: "clean", seq: 0, error: null };
    const live = liveValue(task, f);
    let n = s;
    if (s.status === "clean") { if (s.value !== live) n = { ...s, value: live }; }
    else if ((s.status === "dirty" || s.status === "failed") && trim(s.value) === trim(live)) n = { ...s, value: live, status: "clean", error: null };
    if (n !== s) changed = true;
    next[f] = n;
  }
  return changed ? next : state;
}

export function editField(state, field, raw) {
  const s = state[field];
  return { ...state, [field]: { ...s, value: raw, status: "dirty", error: null } };
}

/* Decide what a blur should do. Returns
     { skip:"unchanged", state }  — equal to the server value: nothing to write (field becomes clean)
     { skip:"invalid" }           — a link that isn't a valid URL: never persisted
     { field, value, seq, state } — write `value`; `state` marks the field saving */
export function planFieldSave(state, field, task) {
  const s = state[field];
  const value = trim(s.value);
  if (value === trim(liveValue(task, field))) {
    return { skip: "unchanged", state: s.status === "saving" ? state : { ...state, [field]: { ...s, value, status: "clean", error: null } } };
  }
  if (isLinkField(field) && value && !isValidUrl(value)) return { skip: "invalid" };
  const seq = s.seq + 1;
  return { field, value, seq, state: { ...state, [field]: { ...s, value, status: "saving", seq, error: null } } };
}

// Record a save's outcome — ignored unless it is the field's LATEST save.
export function settleFieldSave(state, field, seq, ok, error = null) {
  const s = state[field];
  if (!s || s.seq !== seq || s.status !== "saving") return state;
  return { ...state, [field]: ok ? { ...s, status: "clean", error: null } : { ...s, status: "failed", error: error || "other" } };
}

/* Whether a save's success may be shown: the field's LATEST save (`seq`) was acknowledged
   and the field still holds exactly the value that was written. Typing after the save
   started leaves the field dirty, so an older acknowledgement never shows "Saved". */
export function saveConfirmed(state, field, seq, value) {
  const s = state && state[field];
  return !!s && s.seq === seq && s.status === "clean" && trim(s.value) === trim(value);
}

/* Edits that would be lost if the drawer closed now: typed and not yet sent (dirty), or
   refused by the server (failed), and different from the live value. A save in flight is
   not counted: it carries on after the drawer closes and a failure is still reported. */
export function hasUnsavedFieldEdits(state, task) {
  return FIELD_KEYS.some((f) => {
    const s = state && state[f];
    return !!s && (s.status === "dirty" || s.status === "failed") && trim(s.value) !== trim(liveValue(task, f));
  });
}

// The link view to display / validate: the local value of every link field.
export function linkView(state) {
  return Object.fromEntries(LINK_KEYS.map((k) => [k, state[`links.${k}`].value]));
}

// Link edits not yet known to be on the server (dirty, saving or failed), trimmed.
export function pendingLinkEdits(state) {
  const out = {};
  for (const k of LINK_KEYS) { const s = state[`links.${k}`]; if (s.status !== "clean") out[k] = trim(s.value); }
  return out;
}

// After a transition wrote these link values, those fields are on the server.
export function markLinksSaved(state, edits) {
  let next = state;
  for (const [k, v] of Object.entries(edits || {})) {
    const f = `links.${k}`; const s = next[f];
    if (s && trim(s.value) === v) next = { ...next, [f]: { ...s, value: v, status: "clean", seq: s.seq + 1, error: null } };
  }
  return next;
}

export function classifySaveError(e) {
  const code = String((e && e.code) || "");
  if (code.includes("permission-denied")) return "permission";
  if (code.includes("unavailable") || code.includes("deadline-exceeded")) return "unavailable";
  return "other";
}

export const SAVE_ERROR_TEXT = {
  permission: "You don't have permission to change this any more.",
  unavailable: "Couldn't reach the server.",
  other: "Couldn't save.",
};

/* Validate link edits carried by a workflow transition (planTransition). Returns
   { ok:true, edits } with trimmed values, or { ok:false, key } for the first bad one. */
export function normalizeLinkEdits(linkEdits) {
  const edits = {};
  for (const [k, raw] of Object.entries(linkEdits || {})) {
    if (!LINK_KEYS.includes(k)) return { ok: false, key: k };
    const v = trim(raw);
    if (v && !isValidUrl(v)) return { ok: false, key: k };
    edits[k] = v;
  }
  return { ok: true, edits };
}
