/* AC-02 — the category editor while another admin changes the same category
   (synthetic data). The category records are a live in-memory "server": another admin's
   change re-renders the editor as a snapshot would. The editor's save
   (saveCategoryText) is faked by running the REAL planner against that server, as the
   transaction does; the older blind writer (updateCategory) patches it as updateDoc did,
   so these tests also show the lost update on the previous implementation.
   Run: npm run test:ui */
import { test, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { useSyncExternalStore } from "react";
import { dataMock, ME } from "./test-support/courseWorkspaceHarness.jsx";

const srv = vi.hoisted(() => {
  const s = { docs: new Map(), listeners: new Set(), snap: null, saves: [], blind: [], create: null, saveImpl: null };
  s.emit = () => { s.snap = { docs: [...s.docs.entries()].map(([id, d]) => ({ id, ...d })), loaded: true, error: null }; s.listeners.forEach((l) => l()); };
  s.patch = (id, p) => { const d = s.docs.get(id); if (!d) throw Object.assign(new Error("No document to update"), { code: "not-found" }); s.docs.set(id, { ...d, ...p }); s.emit(); };
  return s;
});
vi.mock("./academyData.js", async (orig) => {
  const { planCategoryEdit } = await import("./academyCategoryEdit.js");
  return {
    ...(await dataMock(orig)),
    useCategoryRecords: () => useSyncExternalStore((l) => { srv.listeners.add(l); return () => srv.listeners.delete(l); }, () => srv.snap),
    saveCategoryText: async (me, id, args) => {
      srv.saves.push({ id, base: { ...args.base }, values: { ...args.values } });
      if (srv.saveImpl) return srv.saveImpl(me, id, args);
      const plan = planCategoryEdit(srv.docs.get(id) || null, args.base, args.values);
      if (plan.ok && !plan.noop) srv.patch(id, { ...plan.update, updatedBy: me.id });
      return plan;
    },
    updateCategory: async (me, id, patch) => { srv.blind.push(patch); srv.patch(id, { ...patch, updatedBy: me.id }); },
    createCategoryDraft: (...a) => srv.create(...a),
    setCategoryCourseOrder: vi.fn(async () => {}), setCategoryGuideOrder: vi.fn(async () => {}),
  };
});
vi.mock("./appUpdate.js", async (orig) => ({ ...(await orig()), registerUnsaved: () => () => {} }));

import { CategoryWorkspace } from "./AcademyWorkspace.jsx";

const COVER = (v) => ({ path: `academy/catCovers/c1-${v}.png`, version: v });
beforeEach(() => {
  srv.docs = new Map([["c1", { name: "Lighting", description: "All about light", short: "Light", hidden: false, order: 0, cover: COVER(1), courseOrder: [] }]]);
  srv.saves = []; srv.blind = []; srv.saveImpl = null;
  srv.create = vi.fn(async () => {});
  srv.emit();
});
const other = (p) => act(() => { srv.patch("c1", { ...p, updatedBy: "al" }); });     // another admin's write arriving
const field = (id) => { const el = document.querySelector(id); if (!el) throw new Error(`${id} not rendered`); return el; };
const savedText = () => screen.getAllByRole("status").map((s) => s.textContent).join(" ");
function renderCategory(id = "c1") {
  const R = { navigate: vi.fn(), replace: vi.fn() };
  const router = createMemoryRouter([{ path: "*", element: <CategoryWorkspace me={ME} id={id} R={R} /> }], { initialEntries: [`/learn/manage/category/${id}`] });
  render(<RouterProvider router={router} />);
  return { R };
}

test("two editors changing different fields: the other admin's rename shows up and survives this admin's save", async () => {
  renderCategory();
  fireEvent.change(await waitFor(() => field("#cw-desc")), { target: { value: "Light, shadow and colour" } });
  await other({ name: "Lighting basics" });                                   // within this admin's save delay
  await waitFor(() => expect(field("#cw-name").value).toBe("Lighting basics"));
  await waitFor(() => expect(savedText()).toMatch(/Saved/), { timeout: 3000 });
  const c = srv.docs.get("c1");
  expect(c.name).toBe("Lighting basics");
  expect(c.description).toBe("Light, shadow and colour");
  expect(field("#cw-desc").value).toBe("Light, shadow and colour");
});

test("two editors changing the same field: a conflict is reported, nothing is written, the text stays; Keep mine saves it", async () => {
  renderCategory();
  fireEvent.change(await waitFor(() => field("#cw-name")), { target: { value: "Lighting by Ada" } });
  await other({ name: "Lighting by Al" });
  const alert = await screen.findByRole("alert", {}, { timeout: 3000 });
  expect(alert.textContent).toMatch(/Someone else changed the name while you were editing, so nothing was saved\. Your text is still here\./);
  expect(alert.textContent).toMatch(/Their name: “Lighting by Al”/);
  expect(field("#cw-name").value).toBe("Lighting by Ada");
  expect(srv.docs.get("c1").name).toBe("Lighting by Al");
  fireEvent.click(screen.getByRole("button", { name: "Keep mine and save" }));
  await waitFor(() => expect(srv.docs.get("c1").name).toBe("Lighting by Ada"));
  await waitFor(() => expect(savedText()).toMatch(/Saved/));
});

test("a conflict resolved with Use theirs adopts their value and writes nothing", async () => {
  renderCategory();
  fireEvent.change(await waitFor(() => field("#cw-name")), { target: { value: "Lighting by Ada" } });
  await other({ name: "Lighting by Al" });
  await screen.findByRole("alert", {}, { timeout: 3000 });
  const writes = srv.saves.length;
  fireEvent.click(screen.getByRole("button", { name: "Use theirs" }));
  await waitFor(() => expect(field("#cw-name").value).toBe("Lighting by Al"));
  expect(srv.docs.get("c1").name).toBe("Lighting by Al");
  expect(srv.saves.length).toBe(writes);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("the cover changing during a text edit is kept", async () => {
  renderCategory();
  fireEvent.change(await waitFor(() => field("#cw-desc")), { target: { value: "New text" } });
  await other({ cover: COVER(2) });
  await waitFor(() => expect(savedText()).toMatch(/Saved/), { timeout: 3000 });
  expect(srv.docs.get("c1").cover).toEqual(COVER(2));
  expect(srv.docs.get("c1").description).toBe("New text");
  expect(srv.blind).toEqual([], "no blind whole-form write");
});

test("visibility changing during an edit is shown and kept", async () => {
  renderCategory();
  fireEvent.change(await waitFor(() => field("#cw-short")), { target: { value: "Lt" } });
  await other({ hidden: true });
  await waitFor(() => expect(screen.getByText("Hidden from learners")).toBeTruthy());
  await waitFor(() => expect(savedText()).toMatch(/Saved/), { timeout: 3000 });
  expect(srv.docs.get("c1")).toMatchObject({ hidden: true, short: "Lt" });
});

test("deletion during editing: the lock is shown and kept; once deleted, nothing is re-created", async () => {
  renderCategory();
  fireEvent.change(await waitFor(() => field("#cw-desc")), { target: { value: "Edited while locked" } });
  const lock = { by: "al", plan: { courses: "move" } };
  await other({ deleting: lock });
  await waitFor(() => expect(screen.getByText(/isn't finished\./)).toBeTruthy());
  await waitFor(() => expect(savedText()).toMatch(/Saved/), { timeout: 3000 });
  expect(srv.docs.get("c1")).toMatchObject({ deleting: lock, description: "Edited while locked" });
  fireEvent.change(field("#cw-name"), { target: { value: "Too late" } });
  await act(() => { srv.docs.delete("c1"); srv.emit(); });                     // finalizeCategoryDeletion
  await waitFor(() => expect(screen.getByText(/This category doesn't exist any more/)).toBeTruthy());
  await new Promise((r) => setTimeout(r, 900));
  expect(srv.docs.has("c1")).toBe(false);
  expect(srv.create).not.toHaveBeenCalled();
});

test("a failed save keeps the text and says why; a connection failure retries when the connection returns", async () => {
  let fail = true;
  srv.saveImpl = async (me, id, args) => {
    if (fail) throw Object.assign(new Error("Failed to get document because the client is offline."), { code: "unavailable" });
    const { planCategoryEdit } = await import("./academyCategoryEdit.js");
    const plan = planCategoryEdit(srv.docs.get(id), args.base, args.values);
    if (plan.ok && !plan.noop) srv.patch(id, plan.update);
    return plan;
  };
  renderCategory();
  fireEvent.change(await waitFor(() => field("#cw-name")), { target: { value: "Lighting 101" } });
  const alert = await screen.findByRole("alert", {}, { timeout: 3000 });
  expect(alert.textContent).toMatch(/Couldn't save/);
  expect(alert.textContent).toMatch(/Your text is still here/);
  expect(field("#cw-name").value).toBe("Lighting 101");
  expect(srv.docs.get("c1").name).toBe("Lighting");
  fail = false;
  const nav = Object.getOwnPropertyDescriptor(Navigator.prototype, "onLine");
  try {
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
    await act(() => { window.dispatchEvent(new Event("offline")); });
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => true });
    await act(() => { window.dispatchEvent(new Event("online")); });
  } finally { delete navigator.onLine; if (nav) Object.defineProperty(Navigator.prototype, "onLine", nav); }
  await waitFor(() => expect(srv.docs.get("c1").name).toBe("Lighting 101"));
  await waitFor(() => expect(savedText()).toMatch(/Saved/));
});

test("typing while a save is still running: saves run one at a time and never conflict with each other", async () => {
  let release;
  const { planCategoryEdit } = await import("./academyCategoryEdit.js");
  srv.saveImpl = async (me, id, args) => {
    if (srv.saves.length === 1) await new Promise((r) => { release = r; });  // hold the first save
    const plan = planCategoryEdit(srv.docs.get(id), args.base, args.values);
    if (plan.ok && !plan.noop) srv.patch(id, plan.update);
    return plan;
  };
  renderCategory();
  fireEvent.change(await waitFor(() => field("#cw-name")), { target: { value: "Light" } });
  await waitFor(() => expect(srv.saves.length).toBe(1), { timeout: 3000 });
  fireEvent.change(field("#cw-name"), { target: { value: "Lightroom" } });
  await new Promise((r) => setTimeout(r, 900));                               // its timer fires while save 1 is held
  expect(srv.saves.length).toBe(1);
  await act(async () => { release(); });
  await waitFor(() => expect(srv.docs.get("c1").name).toBe("Lightroom"), { timeout: 3000 });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(srv.saves[1].base.name).toBe("Light");
});

test("a legacy record without short name or description edits only the changed field", async () => {
  srv.docs = new Map([["c1", { name: "Photography", order: 0, hidden: false }]]); srv.emit();
  renderCategory();
  expect((await waitFor(() => field("#cw-desc"))).value).toBe("");
  fireEvent.change(field("#cw-short"), { target: { value: " Photo " } });
  await waitFor(() => expect(savedText()).toMatch(/Saved/), { timeout: 3000 });
  const c = srv.docs.get("c1");
  expect(c.short).toBe("Photo");
  expect("description" in c).toBe(false);
});
