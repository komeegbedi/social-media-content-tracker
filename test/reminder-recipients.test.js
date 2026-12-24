/* Finding 4.2 — reminder recipients follow the task's assignment IDENTITY
   (uids; the legacy owner-name fallback only when unique and eligible), never
   a display-name lookup (emulator; synthetic users, in-app only).

     npm run test:emulator                     (throwaway emulator) */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.GCLOUD_PROJECT = "demo-reminder-recipients";
process.env.FIRESTORE_EMULATOR_HOST ||= "127.0.0.1:8080";
process.env.FUNCTIONS_EMULATOR = "true";

const { db, Timestamp } = await import("../functions/lib.js");
const { runDispatch } = await import("../functions/dispatchReminders.js");

const user = (uid, name, over = {}) => db.collection("users").doc(uid).set({ uid, name, status: "approved", role: "member", ...over });
async function wipe(coll) { const s = await db.collection(coll).get(); await Promise.all(s.docs.map((d) => d.ref.delete())); }
beforeEach(async () => {
  await Promise.all(["tasks", "reminderInstances", "notifications", "reminderDigests", "users", "settings"].map(wipe));
  await db.collection("settings").doc("notifications").set({ reminderHourLocal: 25, leadershipAlertRoles: ["admin"] });
});
async function remind(taskId, task, recipients) {
  await db.collection("tasks").doc(taskId).set({ title: "Reel", status: "In Progress", postDate: "2027-01-15", ...task });
  await db.collection("reminderInstances").doc(`${taskId}_r`).set({
    taskId, reminderId: "r", scheduleRev: "1", fireAt: Timestamp.fromMillis(Date.now() - 60_000),
    recipients, channels: ["in-app"], status: "pending", attempts: 0, leaseUntil: null, claimedBy: null, lastError: "",
  });
  await runDispatch();
  const snap = await db.collection("notifications").where("taskId", "==", taskId).get();
  return snap.docs.map((d) => d.data().uid).sort();
}

test("4.2: a renamed owner is reminded by uid; whoever now has the old name is not", async () => {
  await user("u-owner", "Ada Lovelace");                 // renamed from "Ada"
  await user("u-other", "Ada");                          // a different person, now called "Ada"
  const got = await remind("t1", { owner: "Ada", ownerUid: "u-owner", assigneeUids: ["u-owner"] }, ["owner"]);
  assert.deepEqual(got, ["u-owner"]);
});

test("4.2: duplicate display names never decide who is reminded (uid identity)", async () => {
  await user("u-a", "Sam"); await user("u-b", "Sam"); await user("u-crew", "Kim");
  const got = await remind("t2", { owner: "Sam", ownerUid: "u-b", assigneeUids: ["u-b", "u-crew"], support: [{ name: "Kim", uid: "u-crew" }] }, ["owner", "crew"]);
  assert.deepEqual(got, ["u-b", "u-crew"]);
});

test("4.2: an authoritative empty assigneeUids reminds nobody, even if the names match people", async () => {
  await user("u-a", "Sam"); await user("u-crew", "Kim");
  const got = await remind("t3", { owner: "Sam", assigneeUids: [], support: [{ name: "Kim" }] }, ["owner", "crew"]);
  assert.deepEqual(got, []);
});

test("4.2: a QA user named as owner by uid is not reminded (production-only type)", async () => {
  await user("u-qa", "Quinn", { qa: true });
  const got = await remind("t4", { owner: "Quinn", ownerUid: "u-qa", assigneeUids: ["u-qa"] }, ["owner"]);
  assert.deepEqual(got, []);
});

test("4.2: legacy task (no uids): a unique eligible owner name is reminded; a duplicate name and name-only crew are not", async () => {
  await user("u-cara", "Cara"); await user("u-kim", "Kim");
  assert.deepEqual(await remind("t5", { owner: "Cara", support: [{ name: "Kim" }] }, ["owner", "crew"]), ["u-cara"]);
  await user("u-cara2", "Cara");
  assert.deepEqual(await remind("t6", { owner: "Cara" }, ["owner"]), [], "ambiguous legacy name → nobody");
});
