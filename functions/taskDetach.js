/* ===================================================================
   Task detachment for user removal — the tasks_detached saga phase.

   Identity: UID first. An entry that carries a uid (ownerUid, support[].uid)
   matches by uid only, so a namesake is never touched. A name-only entry matches
   by DISPLAY NAME only on a legacy task (no assigneeUids) — the removed user's
   name is preserved on the tombstone precisely so legacy tasks still resolve.
   Same rule as the removal dialog's task count (RemoveUserModal). detachPatch
   keeps ownerUid and the authoritative assigneeUids set in step.

   Posted tasks are HISTORY and are never touched — the removed user stays in the
   record of what shipped. Only active staffing is changed.

   Writes are processed in bounded, resumable chunks (<= ~400 tasks + the cursor,
   well under Firestore's 500-op limit), with the cursor advanced ATOMICALLY with
   each chunk's writes, so a crash between chunks resumes with no duplicate effect.
   =================================================================== */
const { FieldValue } = require("./lib");

/* Why `u` can't take over production work, or null. Mirrors isAssignable in
   src/data.js: an active (not `disabled`), approved production member — never QA,
   Admin+QA included — who is available.
   Returns [httpsCode, message, details]. `details` is the stable, structured reason the
   removal dialog acts on (it never parses the message): reason
   REASSIGN_TARGET_REFUSED, plus `why` for the record. Clients that predate it ignore it. */
const REASSIGN_TARGET_REFUSED = "reassign_target_ineligible";
const refused = (code, message, why) => [code, message, { reason: REASSIGN_TARGET_REFUSED, why }];
function reassignTargetIssue(u) {
  if (!u) return refused("invalid-argument", "The person to reassign work to wasn't found.", "not_found");
  if (u.disabled === true || !(u.status === "approved" || u.role === "admin"))
    return refused("failed-precondition", "You can only reassign work to an active team member.", "inactive");
  if (u.qa === true) return refused("failed-precondition", "QA reviewers can't take production work. Choose a production team member.", "qa");
  if (u.available === false) return refused("failed-precondition", "That person is marked unavailable. Choose someone available, or keep the tasks unassigned.", "unavailable");
  return null;
}

/* Pure policy validation. policy = { mode:"reassign"|"unassign", reassignToUid? }.
   Returns { ok, resolvedTargetName } | { error:[httpsCode,message] }. Absent →
   the safe default (unassign). Server-resolves the reassignment target's NAME
   (the legacy task key) from its uid, and refuses a target who can't take
   production work (reassignTargetIssue). */
function validatePolicy(policy, byUid, removedUid) {
  const mode = (policy && policy.mode) || "unassign";
  if (mode !== "reassign" && mode !== "unassign")
    return { error: ["invalid-argument", "Choose whether to reassign or unassign this person's active work."] };
  if (mode === "unassign") return { ok: true, resolvedTargetName: null };
  const uid = policy && policy.reassignToUid;
  if (!uid) return { error: ["invalid-argument", "The person to reassign work to wasn't found."] };
  if (uid === removedUid) return { error: refused("failed-precondition", "You can't reassign work to the person being removed.", "self") };
  const u = byUid ? byUid[uid] : null;
  const issue = reassignTargetIssue(u);
  if (issue) return { error: issue };
  return { ok: true, resolvedTargetName: u.name || "" };
}

/* Pure per-task patch. Returns null when the user isn't on the task (→ idempotent
   no-op on a re-run). Owner → reassigned or set Pending; crew → removed. Never
   called for Posted tasks. Matches by uid where the entry has one (rename-safe,
   namesake-safe), by name only for name-only entries on legacy tasks, and
   MAINTAINS the stable identity fields: ownerUid + the authoritative
   assigneeUids set (so a removed user's uid is dropped and a reassignment target's
   uid is added — keeping production access correct after removal/reassignment). */
function detachPatch(task, userName, mode, resolvedTargetName, removedUid, resolvedTargetUid) {
  const support = Array.isArray(task.support) ? task.support : [];
  const legacy = !Array.isArray(task.assigneeUids);
  const matches = (val, uid) => (uid ? !!removedUid && uid === removedUid : legacy && val === userName);
  const isOwner = matches(task.owner, task.ownerUid);
  const crewHas = support.some((s) => s && matches(s.name, s.uid));
  if (!isOwner && !crewHas) return null;
  const patch = {};
  let ownerUid = task.ownerUid || "";
  let newSupport = support;
  if (isOwner) {
    if (mode === "reassign") { patch.owner = resolvedTargetName || "Pending"; ownerUid = resolvedTargetUid || ""; }
    else { patch.owner = "Pending"; ownerUid = ""; }
    patch.ownerSuggested = "";
    patch.ownerUid = ownerUid;
  }
  if (crewHas) {
    newSupport = support.filter((s) => s && !matches(s.name, s.uid));
    patch.support = newSupport;
  }
  patch.assigneeUids = [...new Set([ownerUid, ...newSupport.map((s) => s && s.uid)].filter(Boolean))];
  return patch;
}

/* Chunked, resumable detach. Cursor is persisted on the op doc and advanced in the
   same batch as the chunk's task writes. Each task write is conditional on the
   task not having changed since this chunk read it (lastUpdateTime): if an admin
   edits one of the tasks meanwhile, the whole chunk (cursor included) is refused
   and re-read, so their edit is never overwritten by a patch computed from the
   older copy. `hooks.afterChunk` / `hooks.beforeCommit` / `hooks.inChunk` are test
   seams.
   `verifyOp(opData, expectedCursor)` (the removal saga's ownership check): when
   given, each chunk commits in a transaction that first re-reads the op and calls
   it — it throws if this worker no longer owns the op or the cursor has moved, so a
   stale worker can't write tasks or move the cursor backwards — and returns extra
   op fields to write (the lease renewal).
   Reassignment (transactional path): the same transaction also re-reads the
   reassignment target and checks it can still take production work
   (reassignTargetIssue), so the check and the chunk's task writes commit together —
   a profile change racing the chunk either lands first (and is seen) or makes the
   transaction retry. Once the target is found ineligible, the op records
   `reassignStopped` (and `reassignFallback`) and this and every later chunk, by any
   worker, leave the work unassigned. Tasks already reassigned are kept. Owner
   slots moved are counted per chunk in `detachCounts` (committed with the cursor,
   so exactly once). */
const MAX_CHUNK_ATTEMPTS = 5;
const isConflict = (e) => e && !e.removalSuperseded && (e.code === 9 || e.code === 10 || e.code === "failed-precondition" || e.code === "aborted");
// Patches for one chunk, plus how many owner slots were reassigned / left unassigned.
function chunkWrites(docs, userName, mode, resolvedTargetName, removedUid, resolvedTargetUid) {
  const writes = [];
  const counts = { reassigned: 0, unassigned: 0 };
  for (const doc of docs) {
    const t = doc.data();
    if (t.status === "Posted") continue;              // history — never touched
    // A trashed task is inactive and its data is preserved AS-IS while in Trash —
    // detachment leaves its owner/crew untouched. Consequence (documented): if the
    // content is later RESTORED after this user was removed, it re-enters active
    // views still showing the removed (disabled) person; the admin then reassigns
    // it through the normal owner/crew flow, exactly like any restored content.
    if (t.deletedAt) continue;
    const patch = detachPatch(t, userName, mode, resolvedTargetName, removedUid, resolvedTargetUid);
    if (!patch) continue;
    if ("owner" in patch) counts[patch.ownerUid && mode === "reassign" ? "reassigned" : "unassigned"]++;
    patch.updatedAt = FieldValue.serverTimestamp();
    writes.push({ ref: doc.ref, patch, time: doc.updateTime });
  }
  return { writes, counts };
}
async function detachTasks({ db, opRef, userName, mode, resolvedTargetName, removedUid, resolvedTargetUid, page = 400, hooks = {}, verifyOp = null }) {
  let cursor = (await opRef.get()).data().taskCursor || null;
  const reassigning = mode === "reassign" && !!resolvedTargetUid;
  for (;;) {
    let snap;
    for (let attempt = 1; ; attempt++) {
      let q = db.collection("tasks").orderBy("__name__").limit(page);
      if (cursor) q = q.startAfter(cursor);
      snap = await q.get();
      if (snap.empty) break;

      const next = snap.docs[snap.docs.length - 1].id;
      if (hooks.beforeCommit) await hooks.beforeCommit(attempt);
      const from = cursor;
      try {
        if (verifyOp) {
          await db.runTransaction(async (tx) => {
            const [os, ts] = await Promise.all([
              tx.get(opRef),
              reassigning ? tx.get(db.doc(`users/${resolvedTargetUid}`)) : Promise.resolve(null),
            ]);
            const cur = os.data();
            const extra = verifyOp(cur, from) || {};
            let effective = mode, stop = null;
            if (reassigning) {
              if (cur.reassignStopped) effective = "unassign";
              else {
                const issue = reassignTargetIssue(ts.exists ? ts.data() : null);
                // Recorded only when this chunk has work it would have reassigned, so
                // the stop always means something was left unassigned.
                if (issue && chunkWrites(snap.docs, userName, mode, resolvedTargetName, removedUid, resolvedTargetUid).counts.reassigned > 0) {
                  effective = "unassign"; stop = issue[1];
                }
              }
            }
            if (hooks.inChunk) await hooks.inChunk({ attempt, effective, stop });
            const { writes, counts } = chunkWrites(snap.docs, userName, effective, resolvedTargetName, removedUid, resolvedTargetUid);
            for (const w of writes) tx.update(w.ref, w.patch, { lastUpdateTime: w.time });
            tx.update(opRef, {
              taskCursor: next, ...extra,
              ...(stop ? { reassignStopped: { reason: stop, afterCursor: from || null, at: FieldValue.serverTimestamp() }, reassignFallback: stop } : {}),
              ...(counts.reassigned ? { "detachCounts.reassigned": FieldValue.increment(counts.reassigned) } : {}),
              ...(counts.unassigned ? { "detachCounts.unassigned": FieldValue.increment(counts.unassigned) } : {}),
              updatedAt: FieldValue.serverTimestamp(),
            });
          });
        } else {
          const { writes } = chunkWrites(snap.docs, userName, mode, resolvedTargetName, removedUid, resolvedTargetUid);
          const batch = db.batch();
          for (const w of writes) batch.update(w.ref, w.patch, { lastUpdateTime: w.time });
          batch.update(opRef, { taskCursor: next, updatedAt: FieldValue.serverTimestamp() });
          await batch.commit();
        }
        break;                                             // writes + cursor advance are atomic
      }
      catch (e) { if (!isConflict(e) || attempt >= MAX_CHUNK_ATTEMPTS) throw e; }   // a task changed → re-read this chunk
    }
    if (snap.empty) break;
    cursor = snap.docs[snap.docs.length - 1].id;
    if (hooks.afterChunk) await hooks.afterChunk();
    if (snap.size < page) break;                           // last page
  }
}

module.exports = { validatePolicy, reassignTargetIssue, detachPatch, detachTasks, REASSIGN_TARGET_REFUSED };
