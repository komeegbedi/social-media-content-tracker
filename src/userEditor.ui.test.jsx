/* The REAL UserEditor (edit + approve a team member). Synthetic data; Firebase stubbed.
   • One submit at a time: the button is busy and a second click does nothing.
   • A failed save keeps the editor open with everything typed and a plain-language reason.
   • The save sends the baseline (as opened) and the payload, so the parent can write only
     the changed fields and detect conflicts (src/userEdit.js).
   Run: npm run test:ui */
import { useState } from "react";
import { describe, test, expect, vi } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";

vi.mock("./firebase", () => ({ auth: {}, db: {}, googleProvider: {}, callFunction: vi.fn() }));
vi.mock("firebase/firestore", async (orig) => ({ ...(await orig()), onSnapshot: () => () => {}, doc: () => ({}), collection: () => ({}) }));
vi.mock("./push", () => ({ pushState: () => "unsupported", enablePush: vi.fn(), listenForeground: () => () => {}, refreshPushToken: vi.fn() }));

import { UserEditor } from "./App.jsx";
import { planUserSave, userSaveErrorText } from "./userEdit.js";

const PENDING = { id: "u-new", name: "Nia New", email: "nia@example.test", status: "pending", role: "member" };
const MEMBER = { id: "u-mel", name: "Mel Member", email: "mel@example.test", status: "approved", role: "member", skills: ["edit"], location: ["479"], departments: ["Video"] };
function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
function show(user, props) {
  const router = createMemoryRouter([{ path: "*", element: <UserEditor user={user} onClose={vi.fn()} {...props} /> }], { initialEntries: ["/admin"] });
  render(<RouterProvider router={router} />);
}

describe("UserEditor", () => {
  test("approving is one submit at a time, with a busy state", async () => {
    const d = deferred();
    const onApprove = vi.fn(() => d.promise);
    show(PENDING, { onApprove, onSave: vi.fn() });
    fireEvent.click(screen.getByRole("button", { name: /^Edit/ }));
    fireEvent.click(screen.getByRole("button", { name: "479" }));
    const btn = screen.getByRole("button", { name: /Approve/ });
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Approving…" }).disabled).toBe(true);
    const arg = onApprove.mock.calls[0][0];
    expect(arg.baseline.skills).toEqual([]);                      // the form as opened
    expect(arg.payload.skills).toEqual(["edit"]);                 // what the admin set
    await act(async () => { d.resolve(); await d.promise; });
  });

  test("a failed save keeps the editor and the input, and says why in plain words", async () => {
    const onSave = vi.fn(async () => { throw Object.assign(new Error("Missing or insufficient permissions."), { code: "permission-denied" }); });
    show(MEMBER, { onSave, onApprove: vi.fn() });
    fireEvent.change(document.querySelector("#ue-name"), { target: { value: "Mel M." } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save changes" })); });
    expect(screen.getByRole("alert").textContent).toMatch(/don't have permission to change this person's details/);
    expect(screen.getByRole("alert").textContent).not.toMatch(/insufficient/);
    expect(document.querySelector("#ue-name").value).toBe("Mel M.");
    expect(screen.getByRole("button", { name: "Save changes" }).disabled).toBe(false);   // can retry
  });

  test("a conflict found by the save is shown as its message", async () => {
    const onSave = vi.fn(async () => { throw Object.assign(new Error("Someone else changed this person's details while you were editing. Nothing was saved."), { code: "conflict" }); });
    show(MEMBER, { onSave, onApprove: vi.fn() });
    fireEvent.click(screen.getByRole("switch", { name: /Department lead/ }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save changes" })); });
    expect(screen.getByRole("alert").textContent).toMatch(/Someone else changed this person's details/);
    expect(onSave.mock.calls[0][0].payload.lead).toBe(true);
  });
});

/* An approval is for the application round the editor was opened on (src/userEdit.js). */
describe("UserEditor and the application round", () => {
  function showHeld(initial, props) {
    const held = {};
    function Holder() { const [u, setU] = useState(initial); held.set = setU; return <UserEditor user={u} onClose={vi.fn()} {...props} />; }
    const router = createMemoryRouter([{ path: "*", element: <Holder /> }], { initialEntries: ["/admin"] });
    render(<RouterProvider router={router} />);
    return held;
  }
  const fillAndApprove = async () => {
    fireEvent.click(screen.getByRole("button", { name: /^Edit/ }));
    fireEvent.click(screen.getByRole("button", { name: "479" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Approve/ })); });
  };

  test("the round captured on opening is sent, even if the profile updates while the editor is open", async () => {
    const onApprove = vi.fn(async () => {});
    const held = showHeld({ ...PENDING, applicationRound: 1 }, { onApprove, onSave: vi.fn() });
    act(() => held.set({ ...PENDING, applicationRound: 2, pendingSource: "reapplication" }));
    await fillAndApprove();
    expect(onApprove.mock.calls[0][0].expectedRound).toBe(1);
  });

  test("a legacy profile (no round) is round 1", async () => {
    const onApprove = vi.fn(async () => {});
    showHeld(PENDING, { onApprove, onSave: vi.fn() });
    await fillAndApprove();
    expect(onApprove.mock.calls[0][0].expectedRound).toBe(1);
  });

  test("a stale approval is refused with a clear message and the admin's input is kept", async () => {
    // The parent's transaction, with the real planner, against a profile now on round 2.
    const current = { ...PENDING, applicationRound: 2, pendingSource: "reapplication" };
    const onApprove = vi.fn(async ({ baseline, payload, expectedRound }) => {
      const plan = planUserSave({ current, baseline, payload, approve: true, expectedRound });
      if (!plan.ok) throw Object.assign(new Error(plan.message), { code: plan.code });
    });
    showHeld({ ...PENDING, applicationRound: 1 }, { onApprove, onSave: vi.fn() });
    await fillAndApprove();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe(userSaveErrorText(Object.assign(new Error(planUserSave({ current, baseline: {}, payload: {}, approve: true, expectedRound: 1 }).message), { code: "stale-round" })));
    expect(alert.textContent).toMatch(/asked for another review/);
    expect(screen.getByRole("button", { name: "479" }).getAttribute("aria-pressed")).toBe("true");   // input kept
    expect(screen.getByRole("button", { name: /Approve/ }).disabled).toBe(false);
  });
});
