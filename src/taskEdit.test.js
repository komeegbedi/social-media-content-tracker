/* Task editor saves write only what the admin changed, against the CURRENT document,
   and report conflicts instead of overwriting other people's work (finding 1.1).
   Run: node --test src/taskEdit.test.js */
import { test } from "node:test";
import assert from "node:assert/strict";
import { editorSnapshot, changedTaskFields, planTaskEdit, deepEqual, acceptTheirs, EDITOR_KEYS } from "./taskEdit.js";
import { DEFAULT_REMINDERS, isTaskAssignee } from "./data.js";

const users = [
  { id: "u-own", name: "Otis Owner", role: "member", status: "approved" },
  { id: "u-new", name: "Nia New", role: "member", status: "approved" },
  { id: "u-sho", name: "Sam Shooter", role: "member", status: "approved" },
  { id: "u-edt", name: "Ed Editor", role: "member", status: "approved" },
];
const REM = [{ id: "r1", offsetDays: 1 }];
const task = (over = {}) => ({
  title: "sunday reel", type: "Reel", status: "In Progress", priority: "Medium", brief: "b", location: "479",
  shootDate: "2027-01-05", postDate: "2027-01-10", relatedEvent: "", link: "", reminders: REM,
  owner: "Otis Owner", ownerUid: "u-own", ownerSuggested: "",
  support: [{ name: "Sam Shooter", uid: "u-sho", role: "shoot" }], assigneeUids: ["u-own", "u-sho"],
  links: {}, blockedOn: "", reactions: {}, activity: [{ type: "created" }, { type: "started" }],
  createdAt: { seconds: 1 }, updatedAt: { seconds: 2 }, ...over,
});
const open = (t) => { const b = editorSnapshot(t); return { baseline: b, form: structuredClone(b) }; };

test("different fields: only the admin's field is written; concurrent links/blocker/reactions survive", () => {
  const t0 = task();
  const { baseline, form } = open(t0);
  form.postDate = "2027-01-12";
  const now = task({ links: { video: "https://vimeo.com/1" }, blockedOn: "waiting on music", reactions: { "🔥": ["Cy"] } });
  const plan = planTaskEdit(now, baseline, form, users);
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.update, { postDate: "2027-01-12" });
});

test("same field changed by both: a conflict, never a silent overwrite; force keeps mine", () => {
  const { baseline, form } = open(task({ brief: "x" }));
  form.brief = "y";
  const now = task({ brief: "z" });
  const plan = planTaskEdit(now, baseline, form, users);
  assert.deepEqual(plan, { ok: false, reason: "conflict", conflicts: [{ key: "brief", mine: "y", theirs: "z" }] });
  assert.deepEqual(planTaskEdit(now, baseline, form, users, { force: ["brief"] }).update, { brief: "y" });
  // both arrived at the same value: nothing to write
  assert.deepEqual(planTaskEdit(task({ brief: "y" }), baseline, form, users), { ok: true, noop: true });
});

test("status moved on while the editor was open: the save never writes status or activity", () => {
  const { baseline, form } = open(task());
  form.title = "Sunday reel v2";
  const now = task({ status: "In Review", activity: [{ type: "created" }, { type: "started" }, { type: "qa_sent" }] });
  const plan = planTaskEdit(now, baseline, form, users);
  assert.deepEqual(plan.update, { title: "Sunday reel v2" });
});

test("the editor never writes workflow, server-managed or display-only fields", () => {
  const { baseline, form } = open(task({ _rawTitle: "sunday reel" }));
  Object.assign(form, { status: "Posted", activity: [], createdAt: null, updatedAt: null, archivedAt: 1, deletedAt: 1,
    links: { video: "x" }, blockedOn: "y", reactions: {}, comments: [], caption: "c", postLink: "p", assigneeUids: ["evil"], id: "t9", _rawTitle: "z" });
  assert.deepEqual(planTaskEdit(task(), baseline, form, users), { ok: true, noop: true });
  assert.deepEqual(changedTaskFields(baseline, form), []);
  for (const k of ["status", "activity", "links", "blockedOn", "assigneeUids", "createdAt"]) assert.ok(!EDITOR_KEYS.includes(k), k);
});

test("legacy task without assigneeUids: an unrelated edit keeps the owner-name fallback", () => {
  const dupUsers = [...users, { id: "u-dup", name: "Otis Owner", role: "member", status: "approved" }];
  const legacy = task({ ownerUid: undefined, assigneeUids: undefined, support: [] });
  delete legacy.ownerUid; delete legacy.assigneeUids;
  const { baseline, form } = open(legacy);
  form.brief = "new brief";
  const plan = planTaskEdit(legacy, baseline, form, dupUsers);
  assert.deepEqual(plan.update, { brief: "new brief" });
  const after = { ...legacy, ...plan.update };
  assert.equal(isTaskAssignee(after, users[0]), true, "owner keeps production authority by name");
});

test("an explicit empty assigneeUids is not refilled by an unrelated edit", () => {
  const t0 = task({ assigneeUids: [] });
  const { baseline, form } = open(t0);
  form.priority = "High";
  assert.deepEqual(planTaskEdit(t0, baseline, form, users).update, { priority: "High" });
});

test("owner change while the crew changed elsewhere: identity comes from the CURRENT crew", () => {
  const { baseline, form } = open(task());
  Object.assign(form, { owner: "Nia New", ownerUid: "u-new" });
  const now = task({ support: [{ name: "Ed Editor", uid: "u-edt", role: "edit" }], assigneeUids: ["u-own", "u-edt"] });   // bulk-assigned meanwhile
  const plan = planTaskEdit(now, baseline, form, users);
  assert.equal(plan.ok, true);
  assert.equal(plan.update.ownerUid, "u-new");
  assert.equal(plan.update.owner, "Nia New");
  assert.deepEqual([...plan.update.assigneeUids].sort(), ["u-edt", "u-new"]);
  assert.ok(!("support" in plan.update), "the concurrently changed crew is not rewritten");
});

test("crew change: support and assigneeUids are stamped; a renamed owner keeps its uid", () => {
  const renamed = users.map((u) => u.id === "u-own" ? { ...u, name: "Otis Renamed" } : u);
  const { baseline, form } = open(task());
  form.support = [...form.support, { name: "Ed Editor", role: "edit" }];
  const plan = planTaskEdit(task(), baseline, form, renamed);
  assert.deepEqual(plan.update.support.map((s) => s.uid), ["u-sho", "u-edt"]);
  assert.deepEqual([...plan.update.assigneeUids].sort(), ["u-edt", "u-own", "u-sho"]);
  assert.equal(plan.update.ownerUid, "u-own");
  assert.equal(plan.update.owner, "Otis Renamed", "display name refreshed from the uid");
});

test("assignment conflicts are detected as a group", () => {
  const { baseline, form } = open(task());
  Object.assign(form, { owner: "Nia New", ownerUid: "u-new" });
  const now = task({ owner: "Ed Editor", ownerUid: "u-edt" });
  const plan = planTaskEdit(now, baseline, form, users);
  assert.equal(plan.reason, "conflict");
  assert.deepEqual(plan.conflicts[0], { key: "owner", mine: { owner: "Nia New", ownerUid: "u-new", ownerSuggested: "" }, theirs: { owner: "Ed Editor", ownerUid: "u-edt", ownerSuggested: "" } });
  const r = acceptTheirs(form, baseline, plan.conflicts[0]);
  assert.equal(r.form.ownerUid, "u-edt");
  assert.deepEqual(planTaskEdit(now, r.baseline, r.form, users), { ok: true, noop: true });
});

test("trashed, deleted, no-op and intentionally cleared fields", () => {
  const { baseline, form } = open(task({ relatedEvent: "Easter" }));
  assert.deepEqual(planTaskEdit(task({ deletedAt: 1 }), baseline, form, users), { ok: false, reason: "trashed" });
  assert.deepEqual(planTaskEdit(null, baseline, form, users), { ok: false, reason: "gone" });
  assert.deepEqual(planTaskEdit(task({ relatedEvent: "Easter" }), baseline, form, users), { ok: true, noop: true });
  form.relatedEvent = "";
  assert.deepEqual(planTaskEdit(task({ relatedEvent: "Easter" }), baseline, form, users).update, { relatedEvent: "" });
});

test("display defaults are never written: absent reminders and legacy notes stay as they are", () => {
  const legacy = task({ notes: "old notes", brief: "b" }); delete legacy.reminders;
  const { baseline, form } = open(legacy);
  assert.deepEqual(form.reminders, DEFAULT_REMINDERS);
  assert.equal(form.brief, "b\n\nold notes");
  form.postDate = "2027-02-01";
  assert.deepEqual(planTaskEdit(legacy, baseline, form, users).update, { postDate: "2027-02-01" });
  form.brief = "b\n\nold notes\n\nmore";
  assert.deepEqual(planTaskEdit(legacy, baseline, form, users).update, { postDate: "2027-02-01", brief: "b\n\nold notes\n\nmore", notes: "" });
  // the global defaults changing while the editor is open is not a conflict
  const plan = planTaskEdit(legacy, baseline, { ...form, reminders: [{ id: "mine" }] }, users, { defaultReminders: [{ id: "other" }] });
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.update.reminders, [{ id: "mine" }]);
});

test("the raw stored title is edited, never the display title", () => {
  const t0 = { ...task(), title: "Sunday Reel", _rawTitle: "sunday reel" };
  const { baseline, form } = open(t0);
  assert.equal(form.title, "sunday reel");
  assert.deepEqual(planTaskEdit(task(), baseline, form, users), { ok: true, noop: true });
});

test("deepEqual ignores key order and treats missing/null/undefined alike", () => {
  assert.ok(deepEqual({ a: 1, b: { c: [1, { d: 2, e: 3 }] } }, { b: { c: [1, { e: 3, d: 2 }] }, a: 1 }));
  assert.ok(deepEqual({ a: undefined }, {}));
  assert.ok(!deepEqual([1, 2], [2, 1]));
  assert.ok(!deepEqual({ a: "" }, {}));
});
