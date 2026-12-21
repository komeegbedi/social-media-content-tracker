/* Admin → People: the REAL pending-registration row and its decisions (synthetic data;
   the callables are fakes, nothing is contacted).
   • Three distinct actions: Review & approve · Reject application · Reject and block.
   • Every confirmation describes what its action really does (rejecting keeps sign-in
     and allows another review; blocking disables sign-in, no undo).
   • A failed decision keeps the dialog open with a message in words, can be retried,
     and can't be submitted twice.
   • Reject and block needs an explicit tick before it can be confirmed.
   • Rejected applications can be returned to the review queue.
   Run: npm run test:ui */
import { describe, test, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor, act, within } from "@testing-library/react";

vi.mock("./firebase", () => ({ auth: {}, db: {}, googleProvider: {}, callFunction: vi.fn() }));
vi.mock("firebase/firestore", async (orig) => ({ ...(await orig()), onSnapshot: () => () => {}, doc: () => ({}), collection: () => ({}), query: (q) => q }));
vi.mock("./push", () => ({ pushState: () => "unsupported", enablePush: vi.fn(), listenForeground: () => () => {}, refreshPushToken: vi.fn() }));

import { AdminPeople } from "./AdminScreen.jsx";
import { makeRegistrationActions } from "./registration.js";

Element.prototype.scrollIntoView ||= function () {};
const PAT = { id: "p1", name: "Pat Pending", email: "pat@example.test", status: "pending", role: "member" };
const RAY = { id: "r1", name: "Ray Rejected", email: "ray@example.test", status: "rejected", role: "member",
  rejectedAt: { toMillis: () => Date.UTC(2026, 11, 18) }, reapplyAfter: { toMillis: () => Date.UTC(2026, 11, 25) } };
function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }

function setup(call, users = [PAT]) {
  const flash = vi.fn();
  const a = makeRegistrationActions({ call, flash });
  const reg = { reject: vi.fn(a.reject), block: vi.fn(a.block), reconsider: vi.fn(a.reconsider) };
  const onEditUser = vi.fn();
  render(<AdminPeople users={users} tasks={[]} onEditUser={onEditUser} reg={reg} onRemoveUser={vi.fn()} onAssignSuggested={vi.fn()} />);
  return { reg, flash, onEditUser };
}
const openMenu = () => fireEvent.click(screen.getAllByRole("button", { name: /more|actions|options/i })[0]);
const dialog = () => screen.getByRole("alertdialog");

describe("a pending registration's decisions", () => {
  test("offers Review & approve, Reject application and Reject and block as separate actions", () => {
    setup(vi.fn());
    openMenu();
    for (const name of ["Review & approve", "Reject application", "Reject and block"])
      expect(screen.getByRole("menuitem", { name })).toBeInTheDocument();
  });

  test("Reject application says exactly what happens and sends the optional message and private note", async () => {
    const call = vi.fn(async () => ({ data: { ok: true } }));
    const { reg, flash } = setup(call);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Reject application" }));
    const d = dialog();
    expect(d.textContent).toMatch(/can still sign in/);
    expect(d.textContent).toMatch(/ask for another review after 7 days/);
    expect(d.textContent).not.toMatch(/register again|removed/i);
    fireEvent.change(within(d).getByLabelText(/Message to the applicant/), { target: { value: "Please speak to your lead." } });
    fireEvent.change(within(d).getByLabelText(/Private note for admins/), { target: { value: "Not on the volunteer list." } });
    await act(async () => { fireEvent.click(within(d).getByRole("button", { name: "Reject application" })); });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(call).toHaveBeenCalledWith("rejectRegistration", { targetUid: "p1", mode: "reject", expectedRound: 1, applicantMessage: "Please speak to your lead.", privateNote: "Not on the volunteer list." });
    expect(reg.reject).toHaveBeenCalledTimes(1);
    expect(flash).toHaveBeenCalledWith("Application rejected");
  });

  test("a failed rejection keeps the dialog open with the reason in words; it can't be sent twice; Retry works", async () => {
    const first = deferred();
    const call = vi.fn().mockImplementationOnce(() => first.promise).mockImplementation(async () => ({ data: { ok: true } }));
    setup(call);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Reject application" }));
    const confirm = within(dialog()).getByRole("button", { name: "Reject application" });
    fireEvent.click(confirm);
    fireEvent.click(within(dialog()).getByRole("button", { name: "Rejecting…" }));   // a second click while busy
    expect(call).toHaveBeenCalledTimes(1);
    await act(async () => { first.reject(Object.assign(new Error("Another admin has already approved this person. Refresh to see their account."), { code: "functions/failed-precondition" })); });
    const alert = await within(dialog()).findByRole("alert");
    expect(alert.textContent).toMatch(/already approved/);
    await act(async () => { fireEvent.click(within(dialog()).getByRole("button", { name: "Reject application" })); });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(call).toHaveBeenCalledTimes(2);
  });

  test("an unexpected failure is never shown raw", async () => {
    const call = vi.fn(async () => { throw Object.assign(new Error("13 INTERNAL: stack at registration.js:88"), { code: "functions/internal" }); });
    setup(call);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Reject application" }));
    await act(async () => { fireEvent.click(within(dialog()).getByRole("button", { name: "Reject application" })); });
    const alert = await within(dialog()).findByRole("alert");
    expect(alert.textContent).toBe("Couldn't reject this application. Nothing was changed — try again.");
  });

  test("Reject and block explains the consequences and needs an explicit tick before it can be confirmed", async () => {
    const call = vi.fn(async () => ({ data: { ok: true } }));
    const { flash } = setup(call);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Reject and block" }));
    const d = dialog();
    expect(d.textContent).toMatch(/can't sign in again/);
    expect(d.textContent).toMatch(/can't ask for another review/);
    expect(d.textContent).toMatch(/no undo/);
    const confirm = within(d).getByRole("button", { name: "Reject and block" });
    expect(confirm).toBeDisabled();
    fireEvent.click(confirm);
    expect(call).not.toHaveBeenCalled();
    fireEvent.click(within(d).getByRole("checkbox"));
    expect(confirm).not.toBeDisabled();
    await act(async () => { fireEvent.click(confirm); });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(call).toHaveBeenCalledWith("rejectRegistration", expect.objectContaining({ targetUid: "p1", mode: "block" }));
    expect(flash).toHaveBeenCalledWith("Application rejected and account blocked");
  });
});

describe("rejected applications", () => {
  test("are listed apart from the queue and can be returned to it", async () => {
    const call = vi.fn(async () => ({ data: { ok: true } }));
    const { reg } = setup(call, [PAT, RAY]);
    expect(screen.getByRole("heading", { name: "Rejected applications" })).toBeInTheDocument();
    expect(screen.getByText(/Can ask again after/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Return to review queue" }));
    await act(async () => { fireEvent.click(within(dialog()).getByRole("button", { name: "Return to queue" })); });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(reg.reconsider).toHaveBeenCalledWith(RAY);
    expect(call).toHaveBeenCalledWith("reconsiderRegistration", { targetUid: "r1" });
  });
});
