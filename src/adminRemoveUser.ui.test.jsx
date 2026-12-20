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
