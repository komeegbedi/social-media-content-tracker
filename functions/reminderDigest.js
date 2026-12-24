/* ===================================================================
   Durable reminder-email digest.

   Reminder in-app/push delivery is durable (it goes through notifyUsers, which
   writes a notification doc with per-channel delivery state that the retry sweep
   re-attempts). The EMAIL digest used to be accumulated in memory and sent only
   after every instance was marked "processed" — so a crash between the mark and
   the send silently lost the email.

   Now each due reminder's email requirement is written to a durable
   reminderDigests/{uid}_{day} doc BEFORE its instance is marked processed. A
   separate flush sends every pending digest (across runs, so a crash never loses
   one) idempotently — sendDigestEmail is keyed by `reminderdigest_{uid}_{day}`
   and the emailDeliveries ledger, so it can never send twice.

   Lifecycle of reminderDigests/{uid}_{day}: "pending" (items enqueued) → the
   flush re-checks the recipient (eligible, email on, reminders on) and drops
   tasks trashed or Posted since, and tasks the person is no longer a reminder
   recipient of (taken off the task after the item was queued) → "skipped" (with a note: nothing to send or not
   allowed) or "sent" (a terminal send outcome); a retryable outcome stays
   "pending" for the next run.
   =================================================================== */
const { db, FieldValue, prefsAllow, emailAllow } = require("./lib");
const { recipientEligible } = require("./notificationPolicy");

const digestId = (uid, day) => `${uid}_${day}`;

// One line per task per day (dedupe by taskId — several reminders for the same
// task collapse to one digest row). The flush applies this AFTER each item has been
// checked (activeItems), so a reminder that still applies is never dropped because
// an earlier one for the same task (queued for another role) no longer does.
function dedupeDigestItems(items) {
  const byTask = new Map();
  for (const it of items || []) if (it && it.taskId && !byTask.has(it.taskId)) byTask.set(it.taskId, it);
  return [...byTask.values()];
}

// Durably record a reminder's email requirement. Idempotent via arrayUnion, so a
// reclaimed instance re-enqueuing the identical item is a no-op. There is one
// digest email per person per day: an item added after that day's digest was sent
// sets the doc back to "pending", but the next flush's send is de-duplicated by the
// digest's idempotency key (already-sent), so the late item is NOT emailed (it was
// still delivered in-app / by push) and the doc returns to "sent".
async function enqueueDigestItem(uid, day, item) {
  const ref = db.collection("reminderDigests").doc(digestId(uid, day));
  await ref.set({
    uid, day, notificationId: `reminderdigest_${uid}_${day}`,
    items: FieldValue.arrayUnion(item),
    status: "pending",
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });
}

// The digest rows still worth emailing to `uid` (one read for all of them): the
// task hasn't been trashed or Posted since, AND the person is still one of the
// task's reminder recipients for the roles the reminder was queued for (`roles`,
// e.g. ["owner","crew"]) — resolved the same way the dispatcher resolves them
// (resolveTaskRecipients: uid identity, legacy owner name). Someone taken off the
// task after the item was queued is not emailed about it. Items queued before
// `roles` was recorded (only possible for digests pending across the release; they
// are flushed within the day) keep the previous behaviour: no assignment check.
// A task doc that's missing — clients never hard-delete tasks — is kept.
// Each item is judged on its own roles; every task is read once (one getAll for the
// digest's distinct tasks), however many items name it.
async function activeItems(items, { uid = null, users = null, byUid = null } = {}) {
  const list = (items || []).filter((it) => it && it.taskId);
  if (!list.length) return [];
  const ids = [...new Set(list.map((it) => it.taskId))];
  const snaps = await db.getAll(...ids.map((id) => db.doc(`tasks/${id}`)));
  const taskById = new Map(ids.map((id, i) => [id, snaps[i].exists ? snaps[i].data() : null]));
  const { resolveTaskRecipients } = require("./lib");
  return list.filter((it) => {
    const t = taskById.get(it.taskId);
    if (!t) return true;
    if (t.deletedAt || t.status === "Posted") return false;
    if (!uid || !users || !Array.isArray(it.roles) || !it.roles.length) return true;
    return resolveTaskRecipients(it.roles, t, users, { byUid, taskId: it.taskId }).includes(uid);
  });
}

// Send every pending digest idempotently. Terminal outcomes mark the digest done;
// retryable ones (temporary / uncertain) are left pending for the next run.
// `send` is injected in tests; defaults to the real sendDigestEmail.
async function flushDigests({ byUid, send } = {}) {
  const sendFn = send || require("./emailService").sendDigestEmail;
  const snap = await db.collection("reminderDigests").where("status", "==", "pending").limit(200).get();
  let sent = 0, retry = 0;
  for (const doc of snap.docs) {
    const d = doc.data();
    const user = byUid[d.uid];
    if (!user) { await doc.ref.update({ status: "sent", note: "orphan-recipient" }); continue; }
    // Re-checked at SEND time (a digest from a crashed run can be flushed much
    // later): the recipient must still be eligible for reminders and have email and
    // reminders on, and tasks trashed or Posted since are left out. Nothing left →
    // no email.
    const why = !recipientEligible("reminder", user) ? "ineligible-recipient"
      : !emailAllow(user) ? "email-off" : !prefsAllow(user, "reminder") ? "type-off" : null;
    if (why) { await doc.ref.update({ status: "skipped", note: why }); continue; }
    // Check every queued item first, then keep one row per task among those that
    // still apply.
    const items = dedupeDigestItems(await activeItems(d.items || [], { uid: d.uid, users: Object.values(byUid), byUid }));
    if (!items.length) { await doc.ref.update({ status: "skipped", note: "no-active-items" }); continue; }
    const r = await sendFn({ user, items, notificationId: d.notificationId });
    const terminal = ["sent", "already-sent", "skipped", "suppressed"].includes(r && r.status)
      || (r && r.status === "failed" && r.permanent);
    if (terminal) { await doc.ref.update({ status: "sent", sentAt: FieldValue.serverTimestamp() }); sent++; }
    else retry++; // unknown / temporary → stays pending; retried next run (see 3C-3)
  }
  return { sent, retry };
}

module.exports = { digestId, dedupeDigestItems, enqueueDigestItem, flushDigests, activeItems };
