/* Registration notifications (onUserWrite). Pure planner + the handler with fake
   delivery. A first sign-up and each applicant-requested review notify admins under
   DIFFERENT deterministic keys (so a reapplication is a new notification, and a
   redelivered trigger reuses the same key); an admin's reconsideration notifies nobody.
   Run: npm run test:functions */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { planUserWriteNotices, handleUserWrite } = require("./onUserWrite");

const pending = { name: "Pat Pending", status: "pending", role: "member" };
const rejected = { name: "Pat Pending", status: "rejected", role: "member" };

test("a first sign-up notifies admins under pending_<uid> (unchanged key)", () => {
  const [n, ...rest] = planUserWriteNotices("p1", null, pending);
  assert.equal(rest.length, 0);
  assert.equal(n.to, "admins");
  assert.equal(n.type, "account_pending");
  assert.equal(n.keyBase, "pending_p1");
});

test("an applicant asking for another review notifies admins under a per-round key", () => {
  const after = { ...pending, pendingSource: "reapplication", applicationRound: 2 };
  const [n] = planUserWriteNotices("p1", rejected, after);
  assert.equal(n.keyBase, "pending_p1_round2");
  assert.match(n.title, /reviewed? again|review again/i);
  const [n3] = planUserWriteNotices("p1", { ...rejected, applicationRound: 2 }, { ...after, applicationRound: 3 });
  assert.equal(n3.keyBase, "pending_p1_round3");              // each new request is its own notification
  assert.notEqual(n3.keyBase, n.keyBase);
});

test("nothing for: an admin's reconsideration, a rejection, unrelated edits, a deletion", () => {
  assert.deepEqual(planUserWriteNotices("p1", rejected, { ...pending, pendingSource: "reconsidered", applicationRound: 2 }), []);
  assert.deepEqual(planUserWriteNotices("p1", pending, rejected), []);
  assert.deepEqual(planUserWriteNotices("p1", pending, { ...pending, department: "Media" }), []);
  assert.deepEqual(planUserWriteNotices("p1", pending, null), []);
  // A redelivered "pending → pending" write (e.g. the reapplication event seen twice) after the fact:
  assert.deepEqual(planUserWriteNotices("p1", { ...pending, pendingSource: "reapplication", applicationRound: 2 },
    { ...pending, pendingSource: "reapplication", applicationRound: 2 }), []);
});

test("approval still welcomes the user once (same key as before)", () => {
  const [n] = planUserWriteNotices("p1", pending, { ...pending, status: "approved" });
  assert.equal(n.to, "self");
  assert.equal(n.keyBase, "account_approved_p1");
  assert.deepEqual(planUserWriteNotices("a1", pending, { ...pending, status: "approved", role: "admin" }), []);
});

test("the handler sends to admins (never the applicant) with the planned key; a redelivery uses the same key", async () => {
  const sent = [];
  const deps = {
    loadUsers: async () => ({ list: [
      { uid: "a1", role: "admin", status: "approved" }, { uid: "a2", role: "admin", status: "approved" },
      { uid: "m1", role: "member", status: "approved" }, { uid: "p1", role: "member", status: "pending" },
    ] }),
    notifyUsers: async (recips, opts) => { sent.push({ to: recips.map((u) => u.uid), key: opts.keyBase, type: opts.type, required: opts.required }); return {}; },
  };
  const after = { ...pending, pendingSource: "reapplication", applicationRound: 2 };
  await handleUserWrite({ uid: "p1", before: rejected, after, deps });
  await handleUserWrite({ uid: "p1", before: rejected, after, deps });       // duplicate trigger delivery
  assert.deepEqual(sent[0], { to: ["a1", "a2"], key: "pending_p1_round2", type: "account_pending", required: true });
  assert.equal(sent[1].key, sent[0].key);                                     // same id → deduplicated by notifyUsers
});
