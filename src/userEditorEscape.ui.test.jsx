/* A11Y-01 / KB-04: Escape closes the person editor (UserEditor) the way ✕ does.
   • Clean form: Escape closes it.
   • Unsaved changes: Escape asks "Leave without saving?" first; Escape on that
     dialog means Keep editing (only the dialog closes, the typing is kept).
   • A key another control already handled is left alone.
   Synthetic data; Firebase stubbed. Run: npm run test:ui */
import { describe, test, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";

vi.mock("./firebase", () => ({ auth: {}, db: {}, googleProvider: {}, callFunction: vi.fn() }));
vi.mock("firebase/firestore", async (orig) => ({ ...(await orig()), onSnapshot: () => () => {}, doc: () => ({}), collection: () => ({}) }));
vi.mock("./push", () => ({ pushState: () => "unsupported", enablePush: vi.fn(), listenForeground: () => () => {}, refreshPushToken: vi.fn() }));

import { UserEditor } from "./App.jsx";

const PENDING = { id: "u-new", name: "Nia New", email: "nia@example.test", status: "pending", role: "member" };
const MEMBER = { id: "u-mel", name: "Mel Member", email: "mel@example.test", status: "approved", role: "member", skills: ["edit"], location: ["479"], departments: ["Video"] };
const ADMIN_QA = { id: "u-aq", name: "Aqua AdminQA", email: "aq@example.test", status: "approved", role: "admin", qa: true, departments: ["QA"] };
function show(user) {
  const onClose = vi.fn();
  const router = createMemoryRouter([{ path: "*", element: <UserEditor user={user} onClose={onClose} onSave={vi.fn()} onApprove={vi.fn()} /> }], { initialEntries: ["/admin"] });
  render(<RouterProvider router={router} />);
  return { onClose };
}
const leaveDialog = () => screen.queryByText("Leave without saving?");

describe("Escape in the person editor", () => {
  for (const [label, user] of [["an approved member", MEMBER], ["a pending applicant", PENDING], ["an Admin+QA person", ADMIN_QA]]) {
    test(`closes a clean editor (${label})`, async () => {
      const { onClose } = show(user);
      await userEvent.keyboard("{Escape}");
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(leaveDialog()).toBeNull();
    });
  }

  test("with unsaved changes, asks first; Escape on that question keeps editing", async () => {
    const { onClose } = show(MEMBER);
    const user = userEvent.setup();
    const name = document.querySelector("#ue-name");
    await user.clear(name);
    await user.type(name, "Mel M.");
    await user.keyboard("{Escape}");
    expect(leaveDialog()).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    await user.keyboard("{Escape}");                 // = Keep editing
    expect(leaveDialog()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(document.querySelector("#ue-name").value).toBe("Mel M.");
    expect(screen.getByRole("dialog", { name: "Edit Mel Member" })).toBeInTheDocument();

    await user.keyboard("{Escape}");                 // asks again
    expect(leaveDialog()).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "Leave without saving" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("Keep editing by button, then Escape asks again (the listener is back)", async () => {
    const { onClose } = show(MEMBER);
    const user = userEvent.setup();
    await user.click(screen.getByRole("switch", { name: /Department lead/ }));
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(leaveDialog()).toBeNull();
    await user.keyboard("{Escape}");
    expect(leaveDialog()).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  test("an Escape another control already handled does not close the editor", () => {
    const { onClose } = show(MEMBER);
    const name = document.querySelector("#ue-name");
    name.addEventListener("keydown", (e) => { if (e.key === "Escape") e.preventDefault(); });
    fireEvent.keyDown(name, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("other keys do nothing", () => {
    const { onClose } = show(MEMBER);
    fireEvent.keyDown(document.body, { key: "Enter" });
    fireEvent.keyDown(document.body, { key: "Esc" });
    expect(onClose).not.toHaveBeenCalled();
  });
});
