/* User trigger: notify admins of a registration waiting for review, and notify a
   user when their account is approved. Both are "required" messages — they bypass
   per-type preferences (the user can't have set prefs before being let in),
   but still respect the master email toggle and go out on in-app + email.

   Which events notify (planUserWriteNotices, pure):
     • a NEW pending profile (first sign-up)             → admins, key pending_<uid>
     • a rejected applicant asking for another review    → admins, key pending_<uid>_round<n>
       (rejected → pending with pendingSource "reapplication"; one notification per
       application round, so it never repeats the first sign-up's notification and a
       redelivered trigger finds the same key and sends nothing new)
     • an admin returning an application to the queue    → nobody (the admin did it)
     • any status → approved (non-admin)                 → the user, key account_approved_<uid>
   Notification ids are deterministic (keyBase + recipient), so duplicate or
   out-of-order trigger delivery can't send twice. */
const { onDocumentWritten } = require("firebase-functions/v2/firestore");

function planUserWriteNotices(uid, before, after) {
  if (!after) return [];
  const name = after.name || "Someone";
  if (!before && after.status === "pending") {
    return [{ to: "admins", type: "account_pending", keyBase: `pending_${uid}`,
      title: "New team member awaiting approval",
      body: `${name} is waiting for account approval.` }];
  }
  if (before && before.status === "rejected" && after.status === "pending" && after.pendingSource === "reapplication") {
    const round = Number.isInteger(after.applicationRound) && after.applicationRound > 1 ? after.applicationRound : 2;
    return [{ to: "admins", type: "account_pending", keyBase: `pending_${uid}_round${round}`,
      title: "Application sent for review again",
      body: `${name} has asked for their application to be reviewed again.` }];
  }
  const justApproved = before && before.status !== "approved" && after.status === "approved" && after.role !== "admin";
  if (justApproved) {
    return [{ to: "self", type: "account_approved", keyBase: `account_approved_${uid}`,
      title: "Your IFC Creatives Board account has been approved",
      body: "Welcome aboard! You can now access the board." }];
  }
  return [];
}

async function handleUserWrite({ uid, before, after, deps = {} }) {
  const lib = deps.loadUsers && deps.notifyUsers ? null : require("./lib");
  const loadUsers = deps.loadUsers || lib.loadUsers;
  const notifyUsers = deps.notifyUsers || lib.notifyUsers;
  const out = [];
  for (const n of planUserWriteNotices(uid, before, after)) {
    if (n.to === "admins") {
      // Every admin except the applicant; notifyUsers re-checks eligibility
      // (active admin) for each recipient.
      const { list } = await loadUsers();
      const admins = list.filter((u) => u.role === "admin" && u.uid !== uid);
      out.push(await notifyUsers(admins, {
        type: n.type, userId: uid, required: true, priority: "critical",
        channels: ["in-app", "push", "email"], keyBase: n.keyBase, title: n.title, body: n.body,
      }));
    } else {
      out.push(await notifyUsers([{ uid, ...after }], {
        type: n.type, required: true, keyBase: n.keyBase, title: n.title, body: n.body,
      }));
    }
  }
  return out;
}

exports.onUserWrite = onDocumentWritten(
  { document: "users/{uid}", memory: "256MiB", timeoutSeconds: 30, secrets: [require("./emailService").resendApiKey] },
  async (event) => {
    const before = event.data.before.exists ? event.data.before.data() : null;
    const after = event.data.after.exists ? event.data.after.data() : null;
    await handleUserWrite({ uid: event.params.uid, before, after });
  },
);
exports.planUserWriteNotices = planUserWriteNotices;
exports.handleUserWrite = handleUserWrite;
