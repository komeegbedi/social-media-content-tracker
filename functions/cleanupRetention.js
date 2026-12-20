/* Daily retention cleanup so the notification collections don't grow forever.

   Retention windows:
     reminderInstances (terminal)  90 days   (by processedAt; failed instances
                                   written before processedAt was stamped on
                                   failure: by fireAt)
     notifications (read)          180 days  (unread are kept regardless of age)
     emailDeliveries (sent/suppr.) 90 days ; everything else 180 days
     fcmTokens (not seen)          180 days
     systemUsage/emailDaily-*      90 days   (monthly usage kept)
   Runs at 03:00 America/Winnipeg.

   Every query selects ONLY deletable docs (the filter is in the query, never
   applied after a limit), and pages are read with a cursor (startAfter the
   last doc read), so docs that are skipped — kept by a check after the read,
   or changed since — never fill a page and stall the run. Work is bounded per
   run (MAX_PAGES × PAGE per query); a backlog is finished by later runs.

   Nothing is deleted that changed after it was read: each delete carries a
   lastUpdateTime precondition, so a token refreshed, a notification marked
   unread, a delivery retried or a reminder processed between the query and
   the delete is kept (and judged again on the next run). Deletes go through a
   BulkWriter, so one changed doc never blocks the others.

   Sections are independent: one failing (e.g. an index not deployed yet)
   doesn't stop the others; the run still fails at the end so the error is
   visible. Indexes: firestore.indexes.json (notifications read+createdAt,
   emailDeliveries status+createdAt, reminderInstances status+fireAt,
   fcmTokens.lastSeen collection group). */
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { logger } = require("firebase-functions/v2");
const { FieldPath } = require("firebase-admin/firestore");
const { db, Timestamp, TZ } = require("./lib");

const DAY = 86400000;
const PAGE = 400;
const MAX_PAGES = 10;      // per query per run

// A delete refused because the doc changed since it was read (or is already gone).
const CHANGED = new Set([5 /* NOT_FOUND */, 9 /* FAILED_PRECONDITION */]);
/* Delete each doc only if it is unchanged since it was read. → { deleted, kept } */
async function deleteUnchanged(docs) {
  if (!docs.length) return { deleted: 0, kept: 0 };
  const bw = db.bulkWriter();
  bw.onWriteError((err) => !CHANGED.has(err.code) && err.failedAttempts < 3);   // retry transient errors only
  let deleted = 0, kept = 0;
  const ops = docs.map((d) => bw.delete(d.ref, { lastUpdateTime: d.updateTime })
    .then(() => { deleted++; }, (e) => { if (CHANGED.has(e.code)) kept++; else throw e; }));
  await bw.close();
  const failed = (await Promise.allSettled(ops)).find((r) => r.status === "rejected");
  if (failed) throw failed.reason;
  return { deleted, kept };
}
/* Delete what `makeQuery()` matches, a page at a time (cursor-paged), up to
   `maxPages`. `keep(data)` spares docs the query can't exclude; `beforeDelete`
   is a test seam (runs between the read and the delete). */
async function drain(makeQuery, { pageSize = PAGE, maxPages = MAX_PAGES, keep = null, beforeDelete = null, stats = null } = {}) {
  let n = 0, after = null;
  for (let i = 0; i < maxPages; i++) {
    let q = makeQuery();
    if (after) q = q.startAfter(after);
    const snap = await q.limit(pageSize).get();
    if (snap.empty) break;
    const del = keep ? snap.docs.filter((d) => !keep(d.data())) : snap.docs;
    if (beforeDelete) await beforeDelete(del);
    const r = await deleteUnchanged(del);
    n += r.deleted;
    if (stats) stats.kept = (stats.kept || 0) + r.kept + (snap.size - del.length);
    after = snap.docs[snap.docs.length - 1];
    if (snap.size < pageSize) break;
  }
  return n;
}

async function runCleanup({ now = Date.now(), pageSize = PAGE, maxPages = MAX_PAGES, hooks = {} } = {}) {
  const c90 = now - 90 * DAY, c180 = now - 180 * DAY;
  const t90 = Timestamp.fromMillis(c90), t180 = Timestamp.fromMillis(c180);
  const out = {}, errors = {}, kept = {};
  const lim = (name, extra = {}) => ({ pageSize, maxPages, stats: (kept[name] ||= {}),
    beforeDelete: hooks.beforeDelete ? (docs) => hooks.beforeDelete(name, docs) : null, ...extra });
  const section = async (name, fn) => {
    try { out[name] = await fn(); }
    catch (e) { errors[name] = String((e && e.message) || e); logger.error("retention cleanup section failed", { section: name, error: errors[name] }); }
  };

  // Reminder instances in a terminal state, processed/failed > 90d ago.
  await section("reminderInstances", async () =>
    (await drain(() => db.collection("reminderInstances").where("processedAt", "<", t90), lim("reminderInstances")))
    // Failed before processedAt was stamped on failure (processedAt missing or null):
    // by fireAt. One that HAS processedAt is kept until the query above takes it.
    + (await drain(() => db.collection("reminderInstances").where("status", "==", "failed").where("fireAt", "<", t90),
      lim("reminderInstances", { keep: (x) => x.processedAt != null }))));
  // Read notifications older than 180d (unread are kept regardless of age).
  await section("notifications", () =>
    drain(() => db.collection("notifications").where("read", "==", true).where("createdAt", "<", t180), lim("notifications")));
  // Email delivery log: sent/suppressed/skipped > 90d; anything else > 180d.
  await section("emailDeliveries", async () =>
    (await drain(() => db.collection("emailDeliveries").where("status", "in", ["sent", "suppressed_quota_limit", "skipped"]).where("createdAt", "<", t90), lim("emailDeliveries")))
    + (await drain(() => db.collection("emailDeliveries").where("createdAt", "<", t180), lim("emailDeliveries"))));
  // FCM tokens not seen in 180d (collection group across all users).
  await section("fcmTokens", () =>
    drain(() => db.collectionGroup("fcmTokens").where("lastSeen", "<", t180), lim("fcmTokens")));
  // Old daily usage docs (>90d), by id range. Monthly usage is retained.
  await section("dailyUsage", () => {
    const cutDay = new Date(c90).toISOString().slice(0, 10);
    return drain(() => db.collection("systemUsage")
      .where(FieldPath.documentId(), ">=", "emailDaily-")
      .where(FieldPath.documentId(), "<", `emailDaily-${cutDay}`), lim("dailyUsage"));
  });

  if (Object.keys(errors).length) {
    logger.error("retention cleanup finished with errors", { out, kept, errors });
    throw new Error(`retention cleanup failed for: ${Object.keys(errors).join(", ")}`);
  }
  logger.info("retention cleanup complete", { ...out, kept });
  return out;
}

exports.cleanupRetention = onSchedule(
  { schedule: "0 3 * * *", timeZone: TZ, memory: "256MiB", timeoutSeconds: 300, maxInstances: 1 },
  () => runCleanup(),
);
exports.runCleanup = runCleanup; // exposed for tests / manual runs
