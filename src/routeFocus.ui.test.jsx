/* KB-02: closing the task drawer returns keyboard focus to the card that opened
   it; a genuine page navigation still moves focus to the main region.
   The harness mirrors the Board: a list of cards, a <main> region, the drawer in a
   real Portal, and the same route effect (focusAfterRouteChange on a path change).
   Run: npm run test:ui */
import { describe, test, expect, beforeEach } from "vitest";
import { render, screen, waitFor, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useRef, useState } from "react";
import { Portal } from "./overlay.jsx";
import { focusAfterRouteChange } from "./routeFocus.js";

beforeEach(() => {
  document.body.innerHTML = "";
  const root = document.createElement("div");
  root.id = "root";
  document.body.appendChild(root);
});

let go = () => {};
let setTasks = () => {};
function Board({ initial = ["t1", "t2", "t3"], start = "/workflow", stayPut = false }) {
  const [path, setPath] = useState(start);
  const [tasks, _setTasks] = useState(initial);
  go = setPath; setTasks = _setTasks;
  const main = useRef(null);
  const last = useRef(path);
  useEffect(() => {
    const prev = last.current;
    if (prev === path) return;
    last.current = path;
    // As in the Board: the drawer route is the "content" screen, which never moves focus.
    focusAfterRouteChange(prev, { stayPut: stayPut || path.startsWith("/content/"), main: main.current });
  }, [path]);
  const open = path.match(/^\/content\/(.+)$/)?.[1];
  return (
    <>
      <nav><a href="#cal" onClick={(e) => { e.preventDefault(); setPath("/calendar"); }}>Calendar</a></nav>
      <main ref={main} tabIndex={-1} aria-label="Main">
        {tasks.map((id) => (
          <div key={id} role="button" tabIndex={0} data-task-id={id}
            onKeyDown={(e) => { if (e.key === "Enter") setPath(`/content/${id}`); }}>Task {id}</div>
        ))}
      </main>
      {open && (
        <Portal>
          <div role="dialog" aria-modal="true" aria-label={`Task ${open}`}>
            <button onClick={() => setPath("/workflow")}>Close</button>
          </div>
        </Portal>
      )}
    </>
  );
}
const mount = (props) => { const root = document.getElementById("root"); return render(<Board {...props} />, { container: root, baseElement: document.body }); };
const card = (id) => document.querySelector(`[data-task-id="${id}"]`);

describe("KB-02 — focus after the task drawer closes", () => {
  test("returns to the card that opened the drawer", async () => {
    mount();
    const user = userEvent.setup();
    card("t2").focus();
    await user.keyboard("{Enter}");
    const close = await screen.findByRole("button", { name: "Close" });
    await waitFor(() => expect(close).toHaveFocus());
    await user.click(close);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(card("t2")).toHaveFocus();
    expect(screen.getByRole("main")).not.toHaveFocus();
  });

  test("falls back to the task's card when the original element was replaced", async () => {
    mount();
    const user = userEvent.setup();
    card("t2").focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("dialog");
    // The list re-renders with new elements (e.g. the task moved to another column).
    const old = card("t2");
    act(() => setTasks(["t3", "t1"]));
    act(() => setTasks(["t2", "t3", "t1"]));
    expect(card("t2")).not.toBe(old);
    act(() => go("/workflow"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(card("t2")).toHaveFocus();
  });

  test("falls back to the main region when the task is no longer listed", async () => {
    mount();
    const user = userEvent.setup();
    card("t2").focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("dialog");
    act(() => setTasks(["t1", "t3"]));
    act(() => go("/workflow"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("main")).toHaveFocus();
  });

  test("a drawer opened by deep link (nothing to restore) focuses the task's card", async () => {
    mount({ start: "/content/t3" });
    await screen.findByRole("dialog");
    act(() => go("/workflow"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(card("t3")).toHaveFocus();
  });
});

describe("page navigation is unchanged", () => {
  test("moves focus to the main region", async () => {
    mount();
    const user = userEvent.setup();
    await user.click(screen.getByRole("link", { name: "Calendar" }));
    expect(screen.getByRole("main")).toHaveFocus();
  });

  test("leaves focus alone when the screen asks to stay put", async () => {
    mount({ stayPut: true });
    const user = userEvent.setup();
    const link = screen.getByRole("link", { name: "Calendar" });
    await user.click(link);
    expect(link).toHaveFocus();
  });
});
