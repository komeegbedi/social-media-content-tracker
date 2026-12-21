/* AC-02 follow-up — the category editor's baseline while a save is still running
   (synthetic data). Same live in-memory "server" as academyCategoryConcurrency.ui.test.jsx:
   another admin's write re-renders the editor as a snapshot would, and the editor's save
   runs the REAL planner against that server, as the transaction does. Here a save can be
   HELD, either before its transaction reads the category ("before": the commit hasn't
   happened yet) or after it has committed but before the editor hears back ("after": the
   editor's own write is already in the snapshot), so other admins' writes, this admin's
   typing and navigation can land while it is in flight.
   Run: npm run test:ui */
import { test, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { useSyncExternalStore } from "react";
import { dataMock, ME } from "./test-support/courseWorkspaceHarness.jsx";
import { planCategoryEdit } from "./academyCategoryEdit.js";

const srv = vi.hoisted(() => {
  const s = { docs: new Map(), listeners: new Set(), snap: null, saves: [], saveImpl: null };
  s.emit = () => { s.snap = { docs: [...s.docs.entries()].map(([id, d]) => ({ id, ...d })), loaded: true, error: null }; s.listeners.forEach((l) => l()); };
  s.patch = (id, p) => { const d = s.docs.get(id); if (!d) throw Object.assign(new Error("No document to update"), { code: "not-found" }); s.docs.set(id, { ...d, ...p }); s.emit(); };
  return s;
});
vi.mock("./academyData.js", async (orig) => {
  const { planCategoryEdit: plan } = await import("./academyCategoryEdit.js");
  return {
    ...(await dataMock(orig)),
    useCategoryRecords: () => useSyncExternalStore((l) => { srv.listeners.add(l); return () => srv.listeners.delete(l); }, () => srv.snap),
    saveCategoryText: async (me, id, args) => {
      srv.saves.push({ id, base: { ...args.base }, values: { ...args.values } });
      if (srv.saveImpl) return srv.saveImpl(me, id, args);
      const p = plan(srv.docs.get(id) || null, args.base, args.values);
      if (p.ok && !p.noop) srv.patch(id, { ...p.update, updatedBy: me.id });
      return p;
    },
    updateCategory: async () => { throw new Error("no blind writes in these tests"); },
    createCategoryDraft: async () => {},
    setCategoryCourseOrder: vi.fn(async () => {}), setCategoryGuideOrder: vi.fn(async () => {}),
  };
});
vi.mock("./appUpdate.js", async (orig) => ({ ...(await orig()), registerUnsaved: () => () => {} }));

import { CategoryWorkspace } from "./AcademyWorkspace.jsx";

beforeEach(() => {
  srv.docs = new Map([["c1", { name: "Lighting", description: "All about light", short: "Light", hidden: false, order: 0, courseOrder: [] }]]);
  srv.saves = []; srv.saveImpl = null;
  srv.emit();
});
const other = (p) => act(() => { srv.patch("c1", { ...p, updatedBy: "al" }); });     // another admin's write arriving
const field = (id) => { const el = document.querySelector(id); if (!el) throw new Error(`${id} not rendered`); return el; };
const type = (id, value) => fireEvent.change(field(id), { target: { value } });
const statusText = () => screen.queryAllByRole("status").map((s) => s.textContent).join(" ");
const tick = (ms) => act(() => new Promise((r) => setTimeout(r, ms)));
const SAVE_DELAY = 900;                                                         // past the editor's 700 ms save delay

/* Hold the listed saves (1-based) until released. "before": the hold is before the
   transaction reads the category; "after": the save has already committed. */
function holdSaves(which, when = "before") {
  const gates = {};
  srv.saveImpl = async (me, id, args) => {
    const n = srv.saves.length;
    const held = which.includes(n);
    const run = () => { const p = planCategoryEdit(srv.docs.get(id) || null, args.base, args.values); if (p.ok && !p.noop) srv.patch(id, { ...p.update, updatedBy: me.id }); return p; };
    if (!held) return run();
    if (when === "after") { const p = run(); await new Promise((r) => { gates[n] = r; }); return p; }
    await new Promise((r) => { gates[n] = r; });
    return run();
  };
  return {
    started: (n) => waitFor(() => expect(gates[n]).toBeTypeOf("function"), { timeout: 3000 }),
    release: (n) => act(async () => { gates[n](); }),
  };
}

function renderCategory() {
  const R = { navigate: vi.fn(), replace: vi.fn() };
  const router = createMemoryRouter([{ path: "*", element: <CategoryWorkspace me={ME} id="c1" R={R} /> }], { initialEntries: ["/learn/manage/category/c1"] });
  render(<RouterProvider router={router} />);
  return { router, path: () => router.state.location.pathname };
}

for (const when of ["before", "after"]) {
  test(`another admin's description lands while this admin's name save is running (${when} its commit): it stays adopted, and later updates still follow`, async () => {
    const h = holdSaves([1], when);
    renderCategory();
    await waitFor(() => field("#cw-name"));
    type("#cw-name", "Lighting 101");
    await h.started(1);
    await other({ description: "Light and shadow" });                          // B, while A's save is in flight
    await waitFor(() => expect(field("#cw-desc").value).toBe("Light and shadow"));
    await h.release(1);
    await waitFor(() => expect(statusText()).toMatch(/Saved/), { timeout: 3000 });
    expect(srv.docs.get("c1")).toMatchObject({ name: "Lighting 101", description: "Light and shadow" });
    expect(field("#cw-desc").value).toBe("Light and shadow");

    // a SECOND remote description update after A's save: the untouched field follows it
    await other({ description: "Light, shadow and colour" });
    await waitFor(() => expect(field("#cw-desc").value).toBe("Light, shadow and colour"));
    // and A's next name edit saves cleanly: no spurious conflict on a field A never touched
    type("#cw-name", "Lighting 102");
    await waitFor(() => expect(srv.docs.get("c1").name).toBe("Lighting 102"), { timeout: 3000 });
    await waitFor(() => expect(statusText()).toMatch(/Saved/));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(srv.docs.get("c1").description).toBe("Light, shadow and colour");
    expect(srv.saves.at(-1).base).toMatchObject({ name: "Lighting 101", description: "Light, shadow and colour" });
  });
}

test("navigating away while a name save runs and another admin's description lands: held until saved, then carried on, nothing lost", async () => {
  const h = holdSaves([1]);
  const { router, path } = renderCategory();
  await waitFor(() => field("#cw-name"));
  type("#cw-name", "Lighting 101");
  await h.started(1);
  await other({ description: "Light and shadow" });
  await act(async () => { router.navigate("/learn/manage"); });
  await waitFor(() => expect(statusText()).toMatch(/Saving your changes before leaving/));
  expect(path()).toBe("/learn/manage/category/c1");
  await h.release(1);
  await waitFor(() => expect(path()).toBe("/learn/manage"), { timeout: 3000 });
  expect(srv.docs.get("c1")).toMatchObject({ name: "Lighting 101", description: "Light and shadow" });
  expect(screen.queryByRole("alert")).toBeNull();
});

for (const when of ["before", "after"]) {
  test(`reverting a field while its save is running (${when} its commit): the revert is kept and saved, never replaced by the save's own value`, async () => {
    const h = holdSaves([1], when);
    renderCategory();
    await waitFor(() => field("#cw-name"));
    type("#cw-name", "Lighting 101");
    await h.started(1);
    type("#cw-name", "Lighting");                                              // back to the original
    await tick(SAVE_DELAY);                                                    // its own save is queued behind the first
    expect(field("#cw-name").value).toBe("Lighting");
    await h.release(1);
    await waitFor(() => expect(srv.saves.length).toBe(2), { timeout: 3000 });
    await waitFor(() => expect(statusText()).toMatch(/Saved/), { timeout: 3000 });
    expect(field("#cw-name").value).toBe("Lighting");
    expect(srv.docs.get("c1").name).toBe("Lighting");
    expect(screen.queryByRole("alert")).toBeNull();
  });
}

test("navigating away after reverting a field during its save: the revert is saved before leaving", async () => {
  const h = holdSaves([1]);
  const { router, path } = renderCategory();
  await waitFor(() => field("#cw-name"));
  type("#cw-name", "Lighting 101");
  await h.started(1);
  type("#cw-name", "Lighting");
  await act(async () => { router.navigate("/learn/manage"); });
  await waitFor(() => expect(statusText()).toMatch(/Saving your changes before leaving/));
  await h.release(1);
  await waitFor(() => expect(path()).toBe("/learn/manage"), { timeout: 3000 });
  expect(srv.docs.get("c1").name).toBe("Lighting");
});

test("typing while a save runs: the first save's success never shows Saved while newer edits are unsaved; a queued save carries them, with the remote change in its baseline", async () => {
  const h = holdSaves([1, 2]);
  renderCategory();
  await waitFor(() => field("#cw-name"));
  type("#cw-name", "Lighting 101");
  await h.started(1);
  type("#cw-short", "L101");                                                   // A keeps typing
  await other({ description: "Light and shadow" });                            // B meanwhile
  await tick(SAVE_DELAY);                                                      // the short-name save is queued
  expect(srv.saves.length).toBe(1);
  await h.release(1);
  await h.started(2);
  expect(statusText()).not.toMatch(/Saved/);
  expect(srv.saves[1].base).toMatchObject({ name: "Lighting 101", description: "Light and shadow", short: "Light" });
  expect(srv.saves[1].values).toMatchObject({ name: "Lighting 101", description: "Light and shadow", short: "L101" });
  await h.release(2);
  await waitFor(() => expect(statusText()).toMatch(/Saved/), { timeout: 3000 });
  expect(srv.docs.get("c1")).toMatchObject({ name: "Lighting 101", description: "Light and shadow", short: "L101" });
  expect(screen.queryByRole("alert")).toBeNull();
});

test("typing while a save runs, edit still in its save delay: the status stays unsaved until it is saved", async () => {
  const h = holdSaves([1]);
  renderCategory();
  await waitFor(() => field("#cw-name"));
  type("#cw-name", "Lighting 101");
  await h.started(1);
  type("#cw-short", "L101");
  await h.release(1);                                                          // the short-name timer has not fired yet
  expect(statusText()).not.toMatch(/Saved/);
  await waitFor(() => expect(srv.docs.get("c1").short).toBe("L101"), { timeout: 3000 });
  await waitFor(() => expect(statusText()).toMatch(/Saved/));
});

test("navigating away while a first save runs and a second is queued: held until BOTH are saved", async () => {
  const h = holdSaves([1, 2]);
  const { router, path } = renderCategory();
  await waitFor(() => field("#cw-name"));
  type("#cw-name", "Lighting 101");
  await h.started(1);
  type("#cw-short", "L101");
  await tick(SAVE_DELAY);
  await act(async () => { router.navigate("/learn/manage"); });
  await h.release(1);
  await h.started(2);
  expect(path()).toBe("/learn/manage/category/c1");
  await h.release(2);
  await waitFor(() => expect(path()).toBe("/learn/manage"), { timeout: 3000 });
  expect(srv.docs.get("c1")).toMatchObject({ name: "Lighting 101", short: "L101" });
});

test("another admin renames AFTER this admin's rename committed but before it returned: their newer name is shown", async () => {
  const h = holdSaves([1], "after");
  renderCategory();
  await waitFor(() => field("#cw-name"));
  type("#cw-name", "Lighting 101");
  await h.started(1);
  await other({ name: "Lighting by Al" });                                    // lands after A's commit
  await h.release(1);
  await waitFor(() => expect(field("#cw-name").value).toBe("Lighting by Al"), { timeout: 3000 });
  await waitFor(() => expect(statusText()).toMatch(/Saved/));
  expect(srv.docs.get("c1").name).toBe("Lighting by Al");
  // editing again is planned from their name: no conflict, no stale overwrite
  type("#cw-desc", "Edited after");
  await waitFor(() => expect(srv.docs.get("c1").description).toBe("Edited after"), { timeout: 3000 });
  expect(srv.docs.get("c1").name).toBe("Lighting by Al");
  expect(screen.queryByRole("alert")).toBeNull();
});

test("another admin renames AFTER this admin's commit while this admin is still typing the name: a real conflict is reported, not hidden", async () => {
  const h = holdSaves([1], "after");
  renderCategory();
  await waitFor(() => field("#cw-name"));
  type("#cw-name", "Lighting 101");
  await h.started(1);
  type("#cw-name", "Lighting 102");
  await other({ name: "Lighting by Al" });
  await h.release(1);
  const alert = await screen.findByRole("alert", {}, { timeout: 3000 });
  expect(alert.textContent).toMatch(/Their name: “Lighting by Al”/);
  expect(field("#cw-name").value).toBe("Lighting 102");
  expect(srv.docs.get("c1").name).toBe("Lighting by Al");
});

test("the same field changed by another admin before this admin's in-flight save commits: conflict; Keep mine and save writes mine", async () => {
  const h = holdSaves([1]);
  renderCategory();
  await waitFor(() => field("#cw-name"));
  type("#cw-name", "Lighting by Ada");
  await h.started(1);
  await other({ name: "Lighting by Al", description: "Theirs too" });
  await h.release(1);
  const alert = await screen.findByRole("alert", {}, { timeout: 3000 });
  expect(alert.textContent).toMatch(/Their name: “Lighting by Al”/);
  expect(field("#cw-name").value).toBe("Lighting by Ada");
  expect(field("#cw-desc").value).toBe("Theirs too");                          // untouched field still follows
  expect(srv.docs.get("c1").name).toBe("Lighting by Al");
  fireEvent.click(screen.getByRole("button", { name: "Keep mine and save" }));
  await waitFor(() => expect(srv.docs.get("c1").name).toBe("Lighting by Ada"));
  await waitFor(() => expect(statusText()).toMatch(/Saved/));
  expect(srv.docs.get("c1").description).toBe("Theirs too");
});

test("the same field changed by another admin during an in-flight save: Use theirs adopts it and writes nothing more", async () => {
  const h = holdSaves([1]);
  const { router, path } = renderCategory();
  await waitFor(() => field("#cw-name"));
  type("#cw-name", "Lighting by Ada");
  await h.started(1);
  await other({ name: "Lighting by Al" });
  await act(async () => { router.navigate("/learn/manage"); });                // leaving while it runs
  await h.release(1);
  await screen.findByRole("alertdialog", {}, { timeout: 3000 });                // can't save: asks before leaving
  expect(path()).toBe("/learn/manage/category/c1");
  fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
  const writes = srv.saves.length;
  fireEvent.click(screen.getByRole("button", { name: "Use theirs" }));
  await waitFor(() => expect(field("#cw-name").value).toBe("Lighting by Al"));
  expect(srv.saves.length).toBe(writes);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(srv.docs.get("c1").name).toBe("Lighting by Al");
});
