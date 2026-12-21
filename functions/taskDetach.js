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
   src/data.js (an approved production member — never QA, Admin+QA included — who
   is available) plus the server's kill switch (`disabled`). */
function reassignTargetIssue(u) {
  if (!u) return ["invalid-argument", "The person to reassign work to wasn't found."];
  if (u.disabled === true || !(u.status === "approved" || u.role === "admin"))
    return ["failed-precondition", "You can only reassign work to an active team member."];
  if (u.qa === true) return ["failed-precondition", "QA reviewers can't take production work. Choose a production team member."];
  if (u.available === false) return ["failed-precondition", "That person is marked unavailable. Choose someone available, or keep the tasks unassigned."];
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
  if (uid === removedUid) return { error: ["failed-precondition", "You can't reassign work to the person being removed."] };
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
   older copy. `hooks.afterChunk` / `hooks.beforeCommit` are test seams.
   `verifyOp(opData, expectedCursor)` (the removal saga's ownership check): when
   given, each chunk commits in a transaction that first re-reads the op and calls
   it — it throws if this worker no longer owns the op or the cursor has moved, so a
   stale worker can't write tasks or move the cursor backwards — and returns extra
   op fields to write (the lease renewal). */
const MAX_CHUNK_ATTEMPTS = 5;
const isConflict = (e) => e && !e.removalSuperseded && (e.code === 9 || e.code === 10 || e.code === "failed-precondition" || e.code === "aborted");
async function detachTasks({ db, opRef, userName, mode, resolvedTargetName, removedUid, resolvedTargetUid, page = 400, hooks = {}, verifyOp = null }) {
  let cursor = (await opRef.get()).data().taskCursor || null;
  for (;;) {
    let snap;
    for (let attempt = 1; ; attempt++) {
      let q = db.collection("tasks").orderBy("__name__").limit(page);
      if (cursor) q = q.startAfter(cursor);
      snap = await q.get();
      if (snap.empty) break;

      const writes = [];
      for (const doc of snap.docs) {
        const t = doc.data();
        if (t.status === "Posted") continue;              // history — never touched
        // A trashed task is inactive and its data is preserved AS-IS while in Trash —
        // detachment leaves its owner/crew untouched. Consequence (documented): if the
        // content is later RESTORED after this user was removed, it re-enters active
        // views still showing the removed (disabled) person; the admin then reassigns
        // it through the normal owner/crew flow, exactly like any restored content.
        if (t.deletedAt) continue;
        const patch = detachPatch(t, userName, mode, resolvedTargetName, removedUid, resolvedTargetUid);
        if (patch) { patch.updatedAt = FieldValue.serverTimestamp(); writes.push({ ref: doc.ref, patch, time: doc.updateTime }); }
      }
      const next = snap.docs[snap.docs.length - 1].id;
      if (hooks.beforeCommit) await hooks.beforeCommit(attempt);
      const from = cursor;
      try {
        if (verifyOp) {
          await db.runTransaction(async (tx) => {
            const cur = (await tx.get(opRef)).data();
            const extra = verifyOp(cur, from) || {};
            for (const w of writes) tx.update(w.ref, w.patch, { lastUpdateTime: w.time });
            tx.update(opRef, { taskCursor: next, ...extra, updatedAt: FieldValue.serverTimestamp() });
          });
        } else {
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

module.exports = { validatePolicy, reassignTargetIssue, detachPatch, detachTasks };
