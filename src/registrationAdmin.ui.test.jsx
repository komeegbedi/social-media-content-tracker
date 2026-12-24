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
  const reg = { reject: vi.fn(a.reject), block: vi.fn(a.block), reconsider: vi.fn(a.reconsider), finishRemoval: vi.fn(a.finishRemoval) };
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
    expect(reg.reconsider).toHaveBeenCalledWith(RAY, { expectedRound: 1 });
    expect(call).toHaveBeenCalledWith("reconsiderRegistration", { targetUid: "r1", expectedRound: 1 });
  });
});

/* A decision dialog keeps the application round it was opened on, even if the row's
   live data moves on while it is open (the server refuses a mismatch). */
describe("decision dialogs and the application round", () => {
  function renderPeople(call, users) {
    const a = makeRegistrationActions({ call, flash: vi.fn() });
    const reg = { reject: vi.fn(a.reject), block: vi.fn(a.block), reconsider: vi.fn(a.reconsider), finishRemoval: vi.fn(a.finishRemoval) };
    const props = { tasks: [], onEditUser: vi.fn(), reg, onRemoveUser: vi.fn(), onAssignSuggested: vi.fn() };
    const r = render(<AdminPeople users={users} {...props} />);
    return { reg, rerender: (next) => r.rerender(<AdminPeople users={next} {...props} />) };
  }

  test("Reject application sends the round seen when the dialog opened", async () => {
    const call = vi.fn(async () => ({ data: { ok: true } }));
    const { rerender } = renderPeople(call, [{ ...PAT, applicationRound: 1 }]);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Reject application" }));
    rerender([{ ...PAT, applicationRound: 2, pendingSource: "reapplication" }]);    // live update while open
    await act(async () => { fireEvent.click(within(dialog()).getByRole("button", { name: "Reject application" })); });
    expect(call).toHaveBeenCalledWith("rejectRegistration", expect.objectContaining({ targetUid: "p1", mode: "reject", expectedRound: 1 }));
  });

  test("a refused stale decision keeps the dialog and what the admin typed", async () => {
    const call = vi.fn(async () => { throw Object.assign(new Error("This person asked for another review after you opened this page. Refresh, then decide again."), { code: "functions/failed-precondition" }); });
    renderPeople(call, [{ ...PAT, applicationRound: 1 }]);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Reject application" }));
    fireEvent.change(within(dialog()).getByLabelText(/Message to the applicant/), { target: { value: "Thanks for applying." } });
    await act(async () => { fireEvent.click(within(dialog()).getByRole("button", { name: "Reject application" })); });
    expect(within(dialog()).getByRole("alert")).toHaveTextContent(/asked for another review after you opened this page/);
    expect(within(dialog()).getByLabelText(/Message to the applicant/).value).toBe("Thanks for applying.");
  });

  test("Return to review queue sends the round seen when the dialog opened", async () => {
    const call = vi.fn(async () => ({ data: { ok: true } }));
    const { rerender } = renderPeople(call, [{ ...RAY, applicationRound: 1 }]);
    fireEvent.click(screen.getByRole("button", { name: "Return to review queue" }));
    rerender([{ ...RAY, applicationRound: 2 }]);
    await act(async () => { fireEvent.click(within(dialog()).getByRole("button", { name: "Return to queue" })); });
    expect(call).toHaveBeenCalledWith("reconsiderRegistration", { targetUid: "r1", expectedRound: 1 });
  });
});

/* Removals and blocks that stopped part-way: listed from the profile marker alone (so
   they survive a reload), finished with "Finish removal" (removeUser, resumeOnly). */
describe("unfinished removals", () => {
  const STUCK = { id: "x1", name: "Sam Stuck", status: "removed", disabled: true, role: "member", removalState: "failed", removalFailedPhase: "validating" };
  const RUNNING = { id: "x2", name: "Rae Running", status: "removed", disabled: true, role: "member", removalState: "in_progress" };
  const FINISHED = { id: "x3", name: "Fin Done", status: "removed", disabled: true, role: "member", removalState: "done" };
  const OLD = { id: "x4", name: "Old Removed", status: "removed", disabled: true, role: "member" };   // before the marker existed

  test("are listed with what's left to do; finished and older removals aren't", () => {
    setup(vi.fn(), [STUCK, RUNNING, FINISHED, OLD]);
    expect(screen.getByRole("heading", { name: "Unfinished removals" })).toBeInTheDocument();
    expect(screen.getByText("Stopped while turning off their sign-in.")).toBeInTheDocument();
    expect(screen.getByText(/Started but not finished/)).toBeInTheDocument();
    expect(screen.queryByText("Fin Done")).toBeNull();
    expect(screen.queryByText("Old Removed")).toBeNull();
    expect(screen.getAllByRole("button", { name: "Finish removal" })).toHaveLength(2);
  });

  test("Finish removal resumes only (never starts a removal); a failure stays visible and can be retried", async () => {
    let fail = true;
    const call = vi.fn(async () => { if (fail) throw Object.assign(new Error("boom"), { code: "functions/internal" }); return { data: { ok: true, phase: "done" } }; });
    const flash = vi.fn();
    const reg = { reject: vi.fn(), block: vi.fn(), reconsider: vi.fn(), finishRemoval: vi.fn(makeRegistrationActions({ call, flash }).finishRemoval) };
    render(<AdminPeople users={[STUCK]} tasks={[]} onEditUser={vi.fn()} reg={reg} onRemoveUser={vi.fn()} onAssignSuggested={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Finish removal" }));
    expect(dialog().textContent).toMatch(/already restricted/);
    await act(async () => { fireEvent.click(within(dialog()).getByRole("button", { name: "Finish removal" })); });
    expect(call).toHaveBeenCalledWith("removeUser", { targetUid: "x1", resumeOnly: true });
    expect(within(dialog()).getByRole("alert")).toHaveTextContent("Couldn't finish this removal. Try again — it continues from where it stopped.");
    expect(within(dialog()).queryByText(/boom/)).toBeNull();
    fail = false;
    await act(async () => { fireEvent.click(within(dialog()).getByRole("button", { name: "Finish removal" })); });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(call).toHaveBeenCalledTimes(2);
    expect(flash).toHaveBeenCalledWith("Removal finished");
  });
});

/* The decision commits before the call returns (a block then finishes the removal in
   the same call), so the person leaves the queue while the dialog is still waiting.
   The dialog must outlive the row: it reports the result, success or failure. */
describe("a decision whose person leaves the queue before the call settles", () => {
  function live(call, users = [PAT]) {
    const flash = vi.fn();
    const a = makeRegistrationActions({ call, flash });
    const reg = { reject: vi.fn(a.reject), block: vi.fn(a.block), reconsider: vi.fn(a.reconsider), finishRemoval: vi.fn(a.finishRemoval) };
    const ui = (list) => <AdminPeople users={list} tasks={[]} onEditUser={vi.fn()} reg={reg} onRemoveUser={vi.fn()} onAssignSuggested={vi.fn()} />;
    const r = render(ui(users));
    return { flash, reg, show: (list) => r.rerender(ui(list)) };
  }
  const blocked = { ...PAT, status: "removed", disabled: true, removalState: "in_progress" };

  test("Reject and block: a failure after the person left the queue is still shown, with a retry", async () => {
    const d = deferred();
    const call = vi.fn(() => d.promise);
    const { show, flash } = live(call);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Reject and block" }));
    fireEvent.click(within(dialog()).getByRole("checkbox"));
    await act(async () => { fireEvent.click(within(dialog()).getByRole("button", { name: "Reject and block" })); });
    show([blocked]);                                                  // the decision committed: no longer pending
    expect(screen.queryByText("Waiting for approval")).toBeNull();
    expect(dialog()).toBeInTheDocument();                             // still waiting for the call
    expect(within(dialog()).getByRole("button", { name: "Blocking…" })).toBeDisabled();
    await act(async () => { d.reject(Object.assign(new Error("internal"), { code: "functions/internal" })); });
    expect(within(dialog()).getByRole("alert").textContent).toMatch(/\w/);   // told it failed
    expect(flash).not.toHaveBeenCalled();
    call.mockImplementation(async () => ({ data: { ok: true } }));
    await act(async () => { fireEvent.click(within(dialog()).getByRole("button", { name: "Reject and block" })); });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(call).toHaveBeenCalledTimes(2);
    expect(call.mock.calls[1][1]).toEqual(call.mock.calls[0][1]);     // the same decision, same round
    expect(flash).toHaveBeenCalledWith("Application rejected and account blocked");
  });

  test("Reject and block: success after the person left the queue closes the dialog and confirms", async () => {
    const d = deferred();
    const { show, flash } = live(vi.fn(() => d.promise));
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Reject and block" }));
    fireEvent.click(within(dialog()).getByRole("checkbox"));
    await act(async () => { fireEvent.click(within(dialog()).getByRole("button", { name: "Reject and block" })); });
    show([blocked]);
    expect(dialog()).toBeInTheDocument();
    await act(async () => { d.resolve({ data: { ok: true, phase: "done" } }); });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(flash).toHaveBeenCalledWith("Application rejected and account blocked");
  });

  test("Reject application: if another admin decided first, the open dialog stays and shows the server's reason", async () => {
    const call = vi.fn(async () => { throw Object.assign(new Error("This person is no longer waiting for approval. Refresh to see their account."), { code: "functions/failed-precondition" }); });
    const { show } = live(call);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Reject application" }));
    fireEvent.change(within(dialog()).getByLabelText(/Message to the applicant/), { target: { value: "typed before the other admin acted" } });
    show([{ ...PAT, status: "rejected" }]);                           // admin 2 rejected meanwhile
    expect(dialog()).toBeInTheDocument();                             // typed text not silently thrown away
    expect(within(dialog()).getByLabelText(/Message to the applicant/).value).toBe("typed before the other admin acted");
    await act(async () => { fireEvent.click(within(dialog()).getByRole("button", { name: "Reject application" })); });
    expect(within(dialog()).getByRole("alert").textContent).toMatch(/no longer waiting for approval/);
  });
});
