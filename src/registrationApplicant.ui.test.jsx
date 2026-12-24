/* The applicant's side of the registration lifecycle, rendered (synthetic data; the
   callable is a fake). The REAL Rejected screen:
   • says the application wasn't approved, when they can ask again, and how to sign out;
   • shows only the applicant-visible message;
   • keeps "Request review again" off until the server's date, then sends ONE request
     (busy state, success state), shows a failure in words and allows a retry;
   • turns the button on by itself when the date passes while the screen is open.
   And the content editor (?compose / ?edit) renders nothing for a non-admin.
   Run: npm run test:ui */
import { StrictMode } from "react";
import { describe, test, expect, vi } from "vitest";
import { render, screen, fireEvent, act, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";

vi.mock("./firebase", () => ({ auth: {}, db: {}, googleProvider: {}, callFunction: vi.fn() }));
vi.mock("firebase/firestore", async (orig) => ({ ...(await orig()), onSnapshot: () => () => {}, doc: () => ({}), collection: () => ({}), query: (q) => q }));
vi.mock("./push", () => ({ pushState: () => "unsupported", enablePush: vi.fn(), listenForeground: () => () => {}, refreshPushToken: vi.fn() }));

import { Rejected, NoAccess, TaskEditorOverlay } from "./App.jsx";

const AFTER = Date.UTC(2026, 11, 27, 15, 0);
const ts = (ms) => ({ toMillis: () => ms });
const profile = (extra = {}) => ({ id: "p1", name: "Pat Pending", status: "rejected", role: "member", reapplyAfter: ts(AFTER), ...extra });
function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }

describe("the rejected-application screen", () => {
  test("before the date: says why there's no access, when they can ask again, and the button waits", () => {
    const request = vi.fn();
    render(<Rejected profile={profile({ rejectionMessage: "Please speak to your lead." })} request={request} now={() => AFTER - 60000} />);
    expect(screen.getByRole("heading", { name: /Your application wasn't approved/ })).toBeInTheDocument();
    expect(screen.getByText(/You don't currently have access to IFC Creatives Board/)).toBeInTheDocument();
    expect(screen.getByText(/You can request another review after/)).toBeInTheDocument();
    expect(screen.getByText(/contact your creative team lead/)).toBeInTheDocument();
    expect(screen.getByText("Please speak to your lead.")).toBeInTheDocument();
    const btn = screen.getByRole("button", { name: "Request review again" });
    expect(btn).toBeDisabled();
    expect(btn.getAttribute("aria-describedby")).toBeTruthy();
    expect(document.getElementById(btn.getAttribute("aria-describedby")).textContent).toMatch(/Available after/);
    fireEvent.click(btn);
    expect(request).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
  });

  test("never shows anything but the applicant-visible message", () => {
    render(<Rejected profile={profile({ privateNote: "INTERNAL NOTE" })} request={vi.fn()} now={() => AFTER} />);
    expect(screen.queryByText(/INTERNAL NOTE/)).toBeNull();
    expect(screen.queryByText(/Message from the team/)).toBeNull();
  });

  test("after the date: one request (busy, then success); a double click sends once", async () => {
    const d = deferred();
    const request = vi.fn(() => d.promise);
    render(<Rejected profile={profile()} request={request} now={() => AFTER + 1} />);
    expect(screen.getByText(/You can request another review now/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Request review again" }));
    fireEvent.click(screen.getByRole("button", { name: "Sending…" }));
    expect(request).toHaveBeenCalledTimes(1);
    await act(async () => { d.resolve({ data: { ok: true } }); await d.promise; });
    expect(await screen.findByRole("status")).toHaveTextContent(/Request sent/);
    expect(screen.getByRole("button", { name: "Request review again" })).toBeDisabled();
  });

  test("a refused request shows the reason in words and can be retried", async () => {
    const request = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error("You can't request another review yet."), { code: "functions/failed-precondition" }))
      .mockRejectedValueOnce(Object.assign(new Error("INTERNAL stack trace"), { code: "functions/internal" }))
      .mockResolvedValue({ data: { ok: true } });
    render(<Rejected profile={profile()} request={request} now={() => AFTER + 1} />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Request review again" })); });
    expect((await screen.findByRole("alert")).textContent).toBe("You can't request another review yet.");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Request review again" })); });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Couldn't send your request. Please try again."));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Request review again" })); });
    expect(await screen.findByRole("status")).toHaveTextContent(/Request sent/);
    expect(request).toHaveBeenCalledTimes(3);
  });

  test("the button turns on by itself when the date passes", async () => {
    vi.useFakeTimers();
    try {
      let now = AFTER - 2000;
      render(<Rejected profile={profile()} request={vi.fn()} now={() => now} />);
      expect(screen.getByRole("button", { name: "Request review again" })).toBeDisabled();
      now = AFTER + 1;
      await act(async () => { vi.advanceTimersByTime(3000); });
      expect(screen.getByRole("button", { name: "Request review again" })).not.toBeDisabled();
    } finally { vi.useRealTimers(); }
  });

  test("a removed or disabled account sees that it has no access, with sign-out", () => {
    render(<NoAccess />);
    expect(screen.getByRole("heading", { name: "This account no longer has access" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
  });
});

describe("the content editor (?compose / ?edit) for a non-admin", () => {
  const TASK = { id: "t1", title: "Launch reel", type: "Reel", status: "Planned", owner: "Pending", links: {}, activity: [] };
  const common = { users: [], activeTasks: [TASK], prefill: null, defaultReminders: [], onClose: vi.fn(), onSave: vi.fn(), onAuto: vi.fn() };
  // Rendered inside a data router, as in the app (the editor guards unsaved changes on navigation).
  const inRouter = (el) => render(<RouterProvider router={createMemoryRouter([{ path: "*", element: el }], { initialEntries: ["/content?edit=t1"] })} />);
  test("renders nothing for ?compose or ?edit=<id> when the viewer isn't an admin", () => {
    const a = inRouter(<TaskEditorOverlay {...common} isAdmin={false} editTask="new" />);
    expect(a.container.innerHTML).toBe("");
    expect(screen.queryByRole("dialog")).toBeNull();
    a.unmount();
    const b = inRouter(<TaskEditorOverlay {...common} isAdmin={false} editTask="t1" editTaskObj={TASK} />);
    expect(b.container.innerHTML).toBe("");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  test("opens the editor for an admin (control), and nothing for a trashed or missing id", () => {
    const a = inRouter(<TaskEditorOverlay {...common} isAdmin editTask="t1" editTaskObj={null} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    a.unmount();
    inRouter(<TaskEditorOverlay {...common} isAdmin editTask="new" />);
    expect(screen.getAllByRole("dialog").length).toBeGreaterThan(0);
  });
});

/* main.jsx renders the app inside <React.StrictMode>, which mounts, unmounts and
   mounts every component again in development. The screen must still finish a request. */
describe("the rejected-application screen under React.StrictMode", () => {
  const strict = (ui) => render(<StrictMode>{ui}</StrictMode>);

  test("success: the busy state clears and the success message shows", async () => {
    const d = deferred();
    const request = vi.fn(() => d.promise);
    strict(<Rejected profile={profile()} request={request} now={() => AFTER + 1} />);
    fireEvent.click(screen.getByRole("button", { name: "Request review again" }));
    expect(screen.getByRole("button", { name: "Sending…" })).toBeDisabled();
    await act(async () => { d.resolve({ data: { ok: true } }); await d.promise; });
    expect(await screen.findByRole("status")).toHaveTextContent(/Request sent/);
    expect(screen.queryByRole("button", { name: "Sending…" })).toBeNull();
    expect(request).toHaveBeenCalledTimes(1);
  });

  test("failure shows the message in words; retry works and then succeeds", async () => {
    const first = deferred();
    const request = vi.fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => Promise.resolve({ data: { ok: true } }));
    strict(<Rejected profile={profile()} request={request} now={() => AFTER + 1} />);
    fireEvent.click(screen.getByRole("button", { name: "Request review again" }));
    await act(async () => { first.reject(Object.assign(new Error("internal stack text"), { code: "functions/internal" })); await first.promise.catch(() => {}); });
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't send your request. Please try again.");
    expect(screen.queryByText(/internal stack text/)).toBeNull();
    const retry = screen.getByRole("button", { name: "Request review again" });
    expect(retry).toBeEnabled();
    fireEvent.click(retry);
    expect(await screen.findByRole("status")).toHaveTextContent(/Request sent/);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(request).toHaveBeenCalledTimes(2);
  });

  test("pressing twice while a request is in flight sends one request", async () => {
    const d = deferred();
    const request = vi.fn(() => d.promise);
    strict(<Rejected profile={profile()} request={request} now={() => AFTER + 1} />);
    const btn = screen.getByRole("button", { name: "Request review again" });
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(request).toHaveBeenCalledTimes(1);
    await act(async () => { d.resolve({ data: { ok: true } }); await d.promise; });
    expect(await screen.findByRole("status")).toHaveTextContent(/Request sent/);
  });

  test("leaving the screen while the request is in flight: the late reply is ignored", async () => {
    const d = deferred();
    const request = vi.fn(() => d.promise);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { unmount } = strict(<Rejected profile={profile()} request={request} now={() => AFTER + 1} />);
    fireEvent.click(screen.getByRole("button", { name: "Request review again" }));
    unmount();
    await act(async () => { d.resolve({ data: { ok: true } }); await d.promise; });
    expect(request).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("status")).toBeNull();
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});
