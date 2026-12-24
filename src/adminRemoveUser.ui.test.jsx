/* RemoveUserModal (rendered): a failed removal must leave the dialog usable —
   not stuck on "Removing…" — show the reason, and allow a retry. The reassign
   picker offers only people who can take production work.
   Run: npm run test:ui */
import { describe, test, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("./firebase", () => ({ db: {} }));
vi.mock("firebase/firestore", () => ({
  collection: () => ({}), doc: () => ({}), addDoc: vi.fn(), serverTimestamp: () => "ts", updateDoc: vi.fn(),
}));

const { RemoveUserModal } = await import("./AdminScreen.jsx");

const leaving = { id: "u1", name: "Ada", status: "approved" };
const team = [
  leaving,
  { id: "u2", name: "Ben", status: "approved" },
  { id: "u3", name: "Quinn QA", status: "approved", qa: true },
  { id: "u4", name: "Away", status: "approved", available: false },
  { id: "u5", name: "Gone", status: "approved", disabled: true },
  { id: "u6", name: "Pending", status: "pending" },
];
const tasks = [{ id: "t1", status: "In Progress", ownerUid: "u1", assigneeUids: ["u1"], owner: "Ada" }];

const removeButton = () => screen.getByRole("button", { name: /Remove from team|Removing/ });
const fnError = (code, message) => Object.assign(new Error(message), { code });

afterEach(() => vi.restoreAllMocks());

describe("RemoveUserModal failure handling", () => {
  test("a rejected removal re-enables the button, shows the server's reason and can be retried", async () => {
    const onConfirm = vi.fn()
      .mockRejectedValueOnce(fnError("functions/failed-precondition", "You can't remove the last active admin."))
      .mockResolvedValueOnce(undefined);
    render(<RemoveUserModal user={leaving} tasks={tasks} team={team} onClose={() => {}} onConfirm={onConfirm} />);

    fireEvent.click(removeButton());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("You can't remove the last active admin.");
    await waitFor(() => expect(removeButton()).not.toBeDisabled());
    expect(removeButton().textContent).toMatch(/Remove from team/);

    fireEvent.click(removeButton());
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  test("an unexpected failure says the removal can be retried, without leaking internals", async () => {
    const onConfirm = vi.fn().mockRejectedValueOnce(fnError("functions/internal", "INTERNAL stack detail"));
    render(<RemoveUserModal user={leaving} tasks={tasks} team={team} onClose={() => {}} onConfirm={onConfirm} />);
    fireEvent.click(removeButton());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/Try again/);
    expect(alert.textContent).not.toMatch(/INTERNAL/);
    await waitFor(() => expect(removeButton()).not.toBeDisabled());
  });

  test("offline failures say so", async () => {
    vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
    const onConfirm = vi.fn().mockRejectedValueOnce(fnError("functions/unavailable", "unavailable"));
    render(<RemoveUserModal user={leaving} tasks={tasks} team={team} onClose={() => {}} onConfirm={onConfirm} />);
    fireEvent.click(removeButton());
    expect((await screen.findByRole("alert")).textContent).toMatch(/offline/i);
  });
});

describe("RemoveUserModal reassign candidates", () => {
  test("offers only active, approved, available non-QA people (never the person leaving)", () => {
    render(<RemoveUserModal user={leaving} tasks={tasks} team={team} onClose={() => {}} onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByRole("radio", { name: /Reassign their active tasks/ }));
    const options = [...screen.getByRole("combobox", { name: /Reassign their active tasks to/ }).querySelectorAll("option")]
      .map(o => o.textContent);
    expect(options).toEqual(["Ben"]);
  });
});

describe("RemoveUserModal submission lifecycle", () => {
  test("a successful removal reports no error and is submitted once, with the chosen reassignment", async () => {
    let resolve;
    const onConfirm = vi.fn(() => new Promise(r => { resolve = r; }));
    render(<RemoveUserModal user={leaving} tasks={tasks} team={team} onClose={() => {}} onConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole("radio", { name: /Reassign their active tasks/ }));
    const btn = removeButton();
    fireEvent.click(btn); fireEvent.click(btn);              // a fast double-click
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledWith({ mode: "reassign", target: "u2" });
    resolve();
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("a failed reassignment keeps the admin's choice for the retry", async () => {
    const onConfirm = vi.fn()
      .mockRejectedValueOnce(fnError("functions/unavailable", "unavailable"))
      .mockResolvedValueOnce(undefined);
    render(<RemoveUserModal user={leaving} tasks={tasks} team={team} onClose={() => {}} onConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole("radio", { name: /Reassign their active tasks/ }));
    fireEvent.click(removeButton());
    await screen.findByRole("alert");
    expect(screen.getByRole("radio", { name: /Reassign their active tasks/ })).toBeChecked();
    fireEvent.click(removeButton());
    await waitFor(() => expect(onConfirm).toHaveBeenLastCalledWith({ mode: "reassign", target: "u2" }));
  });

  test("closing the dialog while a removal is pending, then a failure, does not throw or update state", async () => {
    let reject;
    const onConfirm = vi.fn(() => new Promise((_, r) => { reject = r; }));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { unmount } = render(<RemoveUserModal user={leaving} tasks={tasks} team={team} onClose={() => {}} onConfirm={onConfirm} />);
    fireEvent.click(removeButton());
    unmount();
    reject(fnError("functions/internal", "x"));
    await new Promise(r => setTimeout(r, 0));
    expect(errors).not.toHaveBeenCalled();
  });

  test("the server's self-removal refusal is shown as written", async () => {
    const onConfirm = vi.fn().mockRejectedValueOnce(fnError("functions/failed-precondition", "You can't remove your own account."));
    render(<RemoveUserModal user={leaving} tasks={[]} team={team} onClose={() => {}} onConfirm={onConfirm} />);
    fireEvent.click(removeButton());
    expect((await screen.findByRole("alert")).textContent).toBe("You can't remove your own account.");
  });
});

/* RM-02: the chosen person stops being eligible while the dialog is open (the team list
   is live), or the server refuses them. The picker must show what will actually be sent. */
describe("RemoveUserModal when the chosen person can no longer take the work", () => {
  const live = (benOver = {}) => [
    leaving,
    { id: "u2", name: "Ben", status: "approved", ...benOver },
    { id: "u7", name: "Cara", status: "approved" },
    { id: "u3", name: "Quinn QA", status: "approved", qa: true },
  ];
  const picker = () => screen.getByRole("combobox", { name: /Reassign their active tasks to/ });
  const shown = (sel) => sel.options[sel.selectedIndex]?.textContent;

  test.each([
    ["made a QA reviewer", { qa: true }],
    ["marked unavailable", { available: false }],
    ["disabled", { disabled: true }],
    ["removed", { status: "removed", disabled: true }],
  ])("%s: the picker says so instead of showing someone else, and Remove waits for a new choice", async (_why, over) => {
    const onConfirm = vi.fn(async () => {});
    const { rerender } = render(<RemoveUserModal user={leaving} tasks={tasks} team={live()} onClose={() => {}} onConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole("radio", { name: /Reassign their active tasks/ }));
    expect(shown(picker())).toBe("Ben");
    rerender(<RemoveUserModal user={leaving} tasks={tasks} team={live(over)} onClose={() => {}} onConfirm={onConfirm} />);
    expect(picker().value).toBe("");
    expect(shown(picker())).toBe("Choose a person");
    expect(screen.getByText("Ben can't take this work any more. Choose someone else, or keep the tasks unassigned.")).toBeInTheDocument();
    expect(picker().getAttribute("aria-describedby")).toBe("rm-target-lost");
    expect(removeButton()).toBeDisabled();
    fireEvent.click(removeButton());
    expect(onConfirm).not.toHaveBeenCalled();
    // the first listed person can now be chosen (a real change, not the displayed default)
    fireEvent.change(picker(), { target: { value: "u7" } });
    expect(shown(picker())).toBe("Cara");
    expect(screen.queryByText(/can't take this work any more/)).toBeNull();
    fireEvent.click(removeButton());
    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith({ mode: "reassign", target: "u7" }));
  });

  // The server's structured refusal of the chosen person (functions/taskDetach.js
  // reassignTargetIssue): the stable `details.reason`, never the message, is what the
  // dialog acts on.
  const QA_MSG = "QA reviewers can't take production work. Choose a production team member.";
  const targetRefused = (why = "qa", message = QA_MSG) =>
    Object.assign(fnError("functions/failed-precondition", message), { details: { reason: "reassign_target_ineligible", why } });
  const refuseThenRemove = async (rejection, { team: t = live() } = {}) => {
    const onConfirm = vi.fn().mockRejectedValueOnce(rejection).mockResolvedValue(undefined);
    const view = render(<RemoveUserModal user={leaving} tasks={tasks} team={t} onClose={() => {}} onConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole("radio", { name: /Reassign their active tasks/ }));
    expect(shown(picker())).toBe("Ben");
    fireEvent.click(removeButton());
    await screen.findByRole("alert");
    await waitFor(() => expect(removeButton()).toHaveTextContent("Remove from team"));
    return { onConfirm, ...view };
  };

  test("a server refusal of the chosen person clears the choice AT ONCE, before the team list catches up: the reason stays, Remove waits for a new choice", async () => {
    const { onConfirm } = await refuseThenRemove(targetRefused());
    expect(onConfirm).toHaveBeenLastCalledWith({ mode: "reassign", target: "u2" });
    expect(screen.getByRole("alert").textContent).toBe(QA_MSG);               // the reason, as the server wrote it
    expect(picker().value).toBe("");
    expect(shown(picker())).toBe("Choose a person");
    expect(removeButton()).toBeDisabled();
    fireEvent.click(removeButton());
    expect(onConfirm).toHaveBeenCalledTimes(1);
    // the refused person can't be picked again from the stale list
    expect([...picker().options].map((o) => o.textContent)).not.toContain("Ben");
    fireEvent.change(picker(), { target: { value: "u7" } });
    expect(shown(picker())).toBe("Cara");
    expect(removeButton()).not.toBeDisabled();
    fireEvent.click(removeButton());
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(2));
    expect(onConfirm).toHaveBeenLastCalledWith({ mode: "reassign", target: "u7" });
  });

  test("the team list never catching up (no listener update at all): the refused person stays out of the picker", async () => {
    const { rerender } = await refuseThenRemove(targetRefused("unavailable", "That person is marked unavailable. Choose someone available, or keep the tasks unassigned."));
    // unrelated snapshots arrive (a new team array, Ben's record unchanged)
    rerender(<RemoveUserModal user={leaving} tasks={tasks} team={[...live(), { id: "u8", name: "Dan", status: "approved" }]} onClose={() => {}} onConfirm={() => {}} />);
    rerender(<RemoveUserModal user={leaving} tasks={tasks} team={live({ name: "Ben" })} onClose={() => {}} onConfirm={() => {}} />);
    expect(shown(picker())).toBe("Choose a person");
    expect([...picker().options].map((o) => o.textContent)).not.toContain("Ben");
    expect(removeButton()).toBeDisabled();
    expect(screen.getByRole("alert").textContent).toMatch(/marked unavailable/);
  });

  test("the team list catching up later (delayed listener update): still cleared, nothing re-selected", async () => {
    const { rerender } = await refuseThenRemove(targetRefused());
    rerender(<RemoveUserModal user={leaving} tasks={tasks} team={live({ qa: true })} onClose={() => {}} onConfirm={() => {}} />);
    expect(picker().value).toBe("");
    expect(shown(picker())).toBe("Choose a person");
    expect(removeButton()).toBeDisabled();
    expect(screen.getByRole("alert").textContent).toBe(QA_MSG);
  });

  test("a connection failure keeps the chosen person (nothing was refused), and the retry sends them again", async () => {
    const { onConfirm } = await refuseThenRemove(fnError("functions/unavailable", "Failed to fetch"));
    expect(shown(picker())).toBe("Ben");
    expect(picker().value).toBe("u2");
    expect(removeButton()).not.toBeDisabled();
    fireEvent.click(removeButton());
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(2));
    expect(onConfirm).toHaveBeenLastCalledWith({ mode: "reassign", target: "u2" });
  });

  test("an unrelated server refusal shows its own reason and keeps the chosen person", async () => {
    await refuseThenRemove(fnError("functions/failed-precondition", "This account changed while you were deciding. Refresh and try again."));
    expect(screen.getByRole("alert").textContent).toBe("This account changed while you were deciding. Refresh and try again.");
    expect(shown(picker())).toBe("Ben");
    expect(removeButton()).not.toBeDisabled();
  });

  test("a refusal from a server without the structured reason (older Functions) falls back to the live list: the message shows, and the choice clears once the list catches up", async () => {
    const { rerender } = await refuseThenRemove(fnError("functions/failed-precondition", QA_MSG));
    expect(screen.getByRole("alert").textContent).toBe(QA_MSG);
    expect(shown(picker())).toBe("Ben");                                     // no text matching: what is shown is what is held
    rerender(<RemoveUserModal user={leaving} tasks={tasks} team={live({ qa: true })} onClose={() => {}} onConfirm={() => {}} />);
    expect(shown(picker())).toBe("Choose a person");
    expect(removeButton()).toBeDisabled();
  });

  test("after a refusal, keeping the tasks unassigned is still possible", async () => {
    const { onConfirm } = await refuseThenRemove(targetRefused());
    fireEvent.click(screen.getByRole("radio", { name: /Keep the tasks unassigned/ }));
    expect(removeButton()).not.toBeDisabled();
    fireEvent.click(removeButton());
    await waitFor(() => expect(onConfirm).toHaveBeenLastCalledWith({ mode: "unassign", target: undefined }));
  });

  test("keeping the tasks unassigned is still possible after the chosen person drops out", async () => {
    const onConfirm = vi.fn(async () => {});
    const { rerender } = render(<RemoveUserModal user={leaving} tasks={tasks} team={live()} onClose={() => {}} onConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole("radio", { name: /Reassign their active tasks/ }));
    rerender(<RemoveUserModal user={leaving} tasks={tasks} team={live({ qa: true })} onClose={() => {}} onConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole("radio", { name: /Keep the tasks unassigned/ }));
    expect(removeButton()).not.toBeDisabled();
    fireEvent.click(removeButton());
    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith({ mode: "unassign", target: undefined }));
  });
});
