/* Finding 4.3 — the retry sweep re-checks the recipient's CURRENT eligibility
   and preferences before every external attempt (emulator; injected senders,
   synthetic users — nothing is really sent).

     npm run test:emulator                     (throwaway emulator) */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.GCLOUD_PROJECT = "demo-delivery-eligibility";
process.env.FIRESTORE_EMULATOR_HOST ||= "127.0.0.1:8080";
process.env.FUNCTIONS_EMULATOR = "true";

const { db, ensureNotification } = await import("../functions/lib.js");
const { runRetry } = await import("../functions/retryDeliveries.js");

const BASE = { name: "Ada", status: "approved", role: "member", email: "ada@example.com" };
const get = (id) => db.collection("notifications").doc(id).get().then((s) => s.data());
const counting = () => { const c = { push: 0, email: 0 }; return { c, senders: { push: async () => { c.push++; return { ok: true }; }, email: async () => { c.email++; return { ok: true }; } } }; };

beforeEach(async () => {
  for (const coll of ["notifications", "users"]) {
    const snap = await db.collection(coll).get();
    await Promise.all(snap.docs.map((d) => d.ref.delete()));
  }
});

// A notification created while the user was eligible, still pending delivery
// (e.g. its first attempt crashed), then the account changes before the retry.
async function pendingFor(uid, type = "assigned") {
  const id = `${type}_x_${uid}`;
  await ensureNotification({ id, uid, type, title: "Synthetic", channels: ["in-app", "push", "email"] });
  return id;
}

test("4.3: a retry never reaches an account that was disabled, removed, or became QA since", async () => {
  const cases = {
    disabled: { ...BASE, disabled: true },
    removed: { name: "Removed user", status: "removed", disabled: true, role: "member" },
    nowQa: { ...BASE, qa: true },              // "assigned" is a production type
  };
  for (const [uid, u] of Object.entries(cases)) { await db.collection("users").doc(uid).set(u); await pendingFor(uid); }
  const { c, senders } = counting();
  await runRetry({ senders });
  assert.deepEqual(c, { push: 0, email: 0 }, "no external send");
  for (const uid of Object.keys(cases)) {
    const d = await get(`assigned_x_${uid}`);
    assert.equal(d.delivery.push.status, "skipped", uid);
    assert.equal(d.delivery.push.reason, "ineligible", uid);
    assert.equal(d.delivery.email.status, "skipped", uid);
    assert.equal(d.deliveryPending, false, `${uid}: nothing left for the sweep`);
  }
});

test("4.3: a retry honours a per-type opt-out made after the notification was created", async () => {
  await db.collection("users").doc("optout").set({ ...BASE, notifPrefs: { perType: { assigned: false } } });
  await pendingFor("optout");
  const { c, senders } = counting();
  await runRetry({ senders });
  assert.deepEqual(c, { push: 0, email: 0 });
  assert.equal((await get("assigned_x_optout")).delivery.email.reason, "type-off");
});

test("4.3: a required type still bypasses the per-type opt-out on retry", async () => {
  await db.collection("users").doc("adm").set({ ...BASE, role: "admin", notifPrefs: { perType: { admin_delivery_health: false } } });
  await pendingFor("adm", "admin_delivery_health");
  const { c, senders } = counting();
  await runRetry({ senders });
  assert.deepEqual(c, { push: 1, email: 1 }, "required: delivered despite the opt-out");
});

test("4.3: an eligible recipient is still delivered on retry (control)", async () => {
  await db.collection("users").doc("ok").set({ ...BASE });
  await pendingFor("ok");
  const { c, senders } = counting();
  await runRetry({ senders });
  assert.deepEqual(c, { push: 1, email: 1 });
});
