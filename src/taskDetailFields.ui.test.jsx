/* The REAL TaskDetail drawer: per-field saves of the production fields ("Waiting on" and
   content links). Synthetic data; Firebase is stubbed (nothing is contacted).
   • "Saved" is shown only for the field's latest save, and only while the field still
     holds the value that was written: typing during a save keeps the new text unsaved.
   • Unsaved or refused input is protected on every way out (Escape, ✕, navigation) by the
     existing "Leave without saving?" guard; a save already in flight doesn't block.
   Run: npm run test:ui */
import { describe, test, expect, vi } from "vitest";
import { render, screen, fireEvent, act, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider, useLocation } from "react-router-dom";

vi.mock("./firebase", () => ({ auth: {}, db: {}, googleProvider: {}, callFunction: vi.fn() }));
vi.mock("firebase/firestore", async (orig) => ({ ...(await orig()), onSnapshot: () => () => {}, doc: () => ({}), collection: () => ({}), query: (q) => q }));
vi.mock("./push", () => ({ pushState: () => "unsupported", enablePush: vi.fn(), listenForeground: () => () => {}, refreshPushToken: vi.fn() }));

import { TaskDetail } from "./App.jsx";

const ME = { id: "u-admin", uid: "u-admin", name: "Ada Admin", role: "admin", status: "approved" };
const TASK = { id: "t1", title: "Launch reel", type: "Reel", status: "In Progress", owner: "Ada Admin", assigneeUids: ["u-admin"], links: {}, blockedOn: "", activity: [], comments: [] };
function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }

function setup({ onBlocked }) {
  const onSaved = vi.fn();
  let router;
  const element = () => (
    <TaskDetail task={TASK} me={ME} isAdmin isQA={false} users={[ME]}
      onClose={() => router.navigate("/content")} onBlocked={onBlocked} onLinkField={vi.fn()} onAction={vi.fn()}
      onSaved={onSaved} onSaveError={vi.fn()} onStatus={vi.fn()} onApprove={vi.fn()} onComment={vi.fn()} onReact={vi.fn()} onEdit={vi.fn()} />
  );
  router = createMemoryRouter([{ path: "*", element: element() }], { initialEntries: ["/content?task=t1"] });
  render(<RouterProvider router={router} />);
  return { onSaved, router, input: () => document.querySelector("#td-blocked") };
}

describe("TaskDetail field saves", () => {
  test("save A starts, the user types B, A completes: B stays unsaved and no success is shown; saving B confirms", async () => {
    const saves = [];
    const onBlocked = vi.fn(() => { const d = deferred(); saves.push(d); return d.promise; });
    const { onSaved, input } = setup({ onBlocked });
    fireEvent.change(input(), { target: { value: "Pastor's approval" } });
    fireEvent.blur(input());
    expect(onBlocked).toHaveBeenLastCalledWith("Pastor's approval");
    // While A is in flight, the user keeps typing.
    fireEvent.change(input(), { target: { value: "David's graphics" } });
    await act(async () => { saves[0].resolve(); await saves[0].promise; });
    expect(onSaved).not.toHaveBeenCalled();                       // A's success is not shown for B
    expect(input().value).toBe("David's graphics");               // B is kept
    // Saving B shows the confirmation.
    fireEvent.blur(input());
    expect(onBlocked).toHaveBeenLastCalledWith("David's graphics");
    await act(async () => { saves[1].resolve(); await saves[1].promise; });
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  test("an older save finishing after a newer one never shows success for the older value", async () => {
    const saves = [];
    const onBlocked = vi.fn(() => { const d = deferred(); saves.push(d); return d.promise; });
    const { onSaved, input } = setup({ onBlocked });
    fireEvent.change(input(), { target: { value: "first" } }); fireEvent.blur(input());
    fireEvent.change(input(), { target: { value: "second" } }); fireEvent.blur(input());
    await act(async () => { saves[1].resolve(); await saves[1].promise; });
    expect(onSaved).toHaveBeenCalledTimes(1);
    await act(async () => { saves[0].resolve(); await saves[0].promise; });
    expect(onSaved).toHaveBeenCalledTimes(1);                     // the late, older response adds nothing
    expect(input().value).toBe("second");
  });
});

describe("TaskDetail keeps unsaved field input", () => {
  test("Escape with an unsaved edit asks first; Keep editing keeps the text", async () => {
    const { input } = setup({ onBlocked: vi.fn(async () => {}) });
    fireEvent.change(input(), { target: { value: "Waiting on the venue" } });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(await screen.findByText("Leave without saving?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByText("Leave without saving?")).toBeNull());
    expect(input().value).toBe("Waiting on the venue");
  });

  test("a refused save keeps the text, and closing asks first", async () => {
    const onBlocked = vi.fn(async () => { throw Object.assign(new Error("denied"), { code: "permission-denied" }); });
    const { input, router } = setup({ onBlocked });
    fireEvent.change(input(), { target: { value: "Needs sign-off" } });
    await act(async () => { fireEvent.blur(input()); });
    expect(await screen.findByText(/Your text is kept/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(await screen.findByText("Leave without saving?")).toBeTruthy();
    expect(router.state.location.search).toBe("?task=t1");        // still on the task
    expect(input().value).toBe("Needs sign-off");
  });

  test("a save in flight doesn't block closing (it carries on, and a failure is still reported)", async () => {
    const d = deferred();
    const { input, router } = setup({ onBlocked: vi.fn(() => d.promise) });
    fireEvent.change(input(), { target: { value: "Final cut" } });
    fireEvent.blur(input());
    await act(async () => { await router.navigate("/content"); });
    expect(screen.queryByText("Leave without saving?")).toBeNull();
    expect(router.state.location.search).toBe("");
    await act(async () => { d.resolve(); await d.promise; });
  });

  test("an edit typed back to the saved value is not treated as unsaved", async () => {
    const { input, router } = setup({ onBlocked: vi.fn(async () => {}) });
    fireEvent.change(input(), { target: { value: "x" } });
    fireEvent.change(input(), { target: { value: "" } });
    await act(async () => { await router.navigate("/content"); });
    expect(screen.queryByText("Leave without saving?")).toBeNull();
  });
});

/* The ways out the guard must cover beyond ✕ and Escape: browser/Android Back,
   opening another task, and working offline. */
function setupAt(entries, index, { onBlocked, onSaveError = vi.fn() }) {
  let router;
  // As in the app: the drawer is open while ?task= is in the URL, and closes (unmounts) when it isn't.
  function Drawer() {
    const loc = useLocation();
    if (!new URLSearchParams(loc.search).get("task")) return null;
    return (
      <TaskDetail task={TASK} me={ME} isAdmin isQA={false} users={[ME]}
        onClose={() => router.navigate("/content")} onBlocked={onBlocked} onLinkField={vi.fn()} onAction={vi.fn()}
        onSaved={vi.fn()} onSaveError={onSaveError} onStatus={vi.fn()} onApprove={vi.fn()} onComment={vi.fn()} onReact={vi.fn()} onEdit={vi.fn()} />
    );
  }
  router = createMemoryRouter([{ path: "*", element: <Drawer /> }], { initialEntries: entries, initialIndex: index });
  render(<RouterProvider router={router} />);
  return { router, onSaveError, input: () => document.querySelector("#td-blocked") };
}
const goOffline = (v) => { Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => !v }); window.dispatchEvent(new Event(v ? "offline" : "online")); };

describe("TaskDetail: every way out with unsaved field input", () => {
  test("Back with an unsaved edit asks first: Keep editing stays; Leave goes back exactly one step", async () => {
    const { input, router } = setupAt(["/content", "/content?task=t1"], 1, { onBlocked: vi.fn(async () => {}) });
    fireEvent.change(input(), { target: { value: "Waiting on the venue" } });
    await act(async () => { router.navigate(-1); });
    expect(await screen.findByText("Leave without saving?")).toBeTruthy();
    expect(router.state.location.search).toBe("?task=t1");
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByText("Leave without saving?")).toBeNull());
    expect(input().value).toBe("Waiting on the venue");
    await act(async () => { router.navigate(-1); });
    fireEvent.click(await screen.findByRole("button", { name: "Leave without saving" }));
    await waitFor(() => expect(router.state.location.search).toBe(""));
    expect(router.state.location.pathname).toBe("/content");
  });

  test("opening another task with an unsaved edit asks first and keeps the text", async () => {
    const { input, router } = setupAt(["/content?task=t1"], 0, { onBlocked: vi.fn(async () => {}) });
    fireEvent.change(input(), { target: { value: "Needs the final logo" } });
    await act(async () => { router.navigate("/content?task=t2"); });
    expect(await screen.findByText("Leave without saving?")).toBeTruthy();
    expect(router.state.location.search).toBe("?task=t1");
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByText("Leave without saving?")).toBeNull());
    expect(input().value).toBe("Needs the final logo");
  });

  test("offline: a save the device has queued shows 'will sync', never 'Saved'; closing is allowed and a later refusal is still reported", async () => {
    goOffline(true);
    try {
      const d = deferred();
      const onSaveError = vi.fn();
      const { input, router } = setupAt(["/content?task=t1"], 0, { onBlocked: vi.fn(() => d.promise), onSaveError });
      fireEvent.change(input(), { target: { value: "Waiting on the pastor" } });
      fireEvent.blur(input());
      expect(await screen.findByText(/will sync when you're back online/)).toBeTruthy();
      expect(screen.queryByText(/Saved/)).toBeNull();
      await act(async () => { await router.navigate("/content"); });          // the write is queued on the device
      expect(screen.queryByText("Leave without saving?")).toBeNull();
      await act(async () => { d.reject(Object.assign(new Error("denied"), { code: "permission-denied" })); await d.promise.catch(() => {}); });
      await waitFor(() => expect(onSaveError).toHaveBeenCalledTimes(1));     // reported after the drawer closed
    } finally { goOffline(false); }
  });

  test("offline: a save the server couldn't be reached for keeps the text, offers Retry, and closing asks first", async () => {
    goOffline(true);
    try {
      const onBlocked = vi.fn(async () => { throw Object.assign(new Error("Failed to get document because the client is offline."), { code: "unavailable" }); });
      const { input, router } = setupAt(["/content?task=t1"], 0, { onBlocked });
      fireEvent.change(input(), { target: { value: "Sound check" } });
      await act(async () => { fireEvent.blur(input()); });
      expect(await screen.findByText(/Couldn't reach the server/)).toBeTruthy();
      expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
      await act(async () => { router.navigate("/content"); });
      expect(await screen.findByText("Leave without saving?")).toBeTruthy();
      expect(input().value).toBe("Sound check");
    } finally { goOffline(false); }
  });
});
