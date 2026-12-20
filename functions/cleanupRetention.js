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
   applied after a limit), so each page makes progress however many kept docs
   sit in the same range. Work is bounded per run (MAX_PAGES × PAGE per
   query); a backlog is finished by later runs. Sections are independent: one
   failing (e.g. an index not deployed yet) doesn't stop the others; the run
   still fails at the end so the error is visible. Indexes:
   firestore.indexes.json (notifications read+createdAt, emailDeliveries
   status+createdAt, reminderInstances status+fireAt, fcmTokens.lastSeen
   collection group). */
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { logger } = require("firebase-functions/v2");
const { FieldPath } = require("firebase-admin/firestore");
const { db, Timestamp, TZ } = require("./lib");

const DAY = 86400000;
const PAGE = 400;          // also the batch size (under the 500-write limit)
const MAX_PAGES = 10;      // per query per run

async function deleteDocs(docs) {
  let n = 0;
  for (let i = 0; i < docs.length; i += PAGE) {
    const batch = db.batch();
    docs.slice(i, i + PAGE).forEach((d) => batch.delete(d.ref));
    await batch.commit();
    n += Math.min(PAGE, docs.length - i);
  }
  return n;
}
/* Delete everything `makeQuery()` matches, a page at a time, up to `maxPages`. */
async function drain(makeQuery, { pageSize = PAGE, maxPages = MAX_PAGES } = {}) {
  let n = 0;
  for (let i = 0; i < maxPages; i++) {
    const snap = await makeQuery().limit(pageSize).get();
    if (snap.empty) break;
    n += await deleteDocs(snap.docs);
    if (snap.size < pageSize) break;
  }
  return n;
}

async function runCleanup({ now = Date.now(), pageSize = PAGE, maxPages = MAX_PAGES } = {}) {
  const c90 = now - 90 * DAY, c180 = now - 180 * DAY;
  const t90 = Timestamp.fromMillis(c90), t180 = Timestamp.fromMillis(c180);
  const lim = { pageSize, maxPages };
  const out = {}, errors = {};
  const section = async (name, fn) => {
    try { out[name] = await fn(); }
    catch (e) { errors[name] = String((e && e.message) || e); logger.error("retention cleanup section failed", { section: name, error: errors[name] }); }
  };

  // Reminder instances in a terminal state, processed/failed > 90d ago.
  await section("reminderInstances", async () =>
    (await drain(() => db.collection("reminderInstances").where("processedAt", "<", t90), lim))
    // failed before processedAt was stamped on failure (no processedAt): by fireAt
    + (await drain(() => db.collection("reminderInstances").where("status", "==", "failed").where("fireAt", "<", t90), lim)));
  // Read notifications older than 180d (unread are kept regardless of age).
  await section("notifications", () =>
    drain(() => db.collection("notifications").where("read", "==", true).where("createdAt", "<", t180), lim));
  // Email delivery log: sent/suppressed/skipped > 90d; anything else > 180d.
  await section("emailDeliveries", async () =>
    (await drain(() => db.collection("emailDeliveries").where("status", "in", ["sent", "suppressed_quota_limit", "skipped"]).where("createdAt", "<", t90), lim))
    + (await drain(() => db.collection("emailDeliveries").where("createdAt", "<", t180), lim)));
  // FCM tokens not seen in 180d (collection group across all users).
  await section("fcmTokens", () =>
    drain(() => db.collectionGroup("fcmTokens").where("lastSeen", "<", t180), lim));
  // Old daily usage docs (>90d), by id range. Monthly usage is retained.
  await section("dailyUsage", () => {
    const cutDay = new Date(c90).toISOString().slice(0, 10);
    return drain(() => db.collection("systemUsage")
      .where(FieldPath.documentId(), ">=", "emailDaily-")
      .where(FieldPath.documentId(), "<", `emailDaily-${cutDay}`), lim);
  });

  if (Object.keys(errors).length) {
    logger.error("retention cleanup finished with errors", { out, errors });
    throw new Error(`retention cleanup failed for: ${Object.keys(errors).join(", ")}`);
  }
  logger.info("retention cleanup complete", out);
  return out;
}

exports.cleanupRetention = onSchedule(
  { schedule: "0 3 * * *", timeZone: TZ, memory: "256MiB", timeoutSeconds: 300, maxInstances: 1 },
  () => runCleanup(),
);
exports.runCleanup = runCleanup; // exposed for tests / manual runs
