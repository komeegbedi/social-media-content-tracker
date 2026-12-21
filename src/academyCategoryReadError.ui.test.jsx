/* Category workspace when the category reads fail (synthetic data; Firebase-backed
   calls are fakes): the editor shows the retry message, never "this category doesn't
   exist any more" and never an editable form that could save over a record it
   couldn't read. "Try again" restarts the reads.
   Run: npm run test:ui */
import { test, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { dataMock, ME } from "./test-support/courseWorkspaceHarness.jsx";

const reads = vi.hoisted(() => ({ recs: null, idx: null, retry: null, update: null, save: null }));
vi.mock("./academyData.js", async (orig) => ({
  ...(await dataMock(orig)),
  useCategoryRecords: () => reads.recs,
  useCategoryIndex: () => reads.idx,
  retryCategoryReads: (...a) => reads.retry(...a),
  updateCategory: (...a) => reads.update(...a),
  saveCategoryText: (...a) => reads.save(...a),
}));
vi.mock("./appUpdate.js", async (orig) => ({ ...(await orig()), registerUnsaved: () => () => {} }));

import { CategoryWorkspace } from "./AcademyWorkspace.jsx";

beforeEach(() => {
  reads.recs = { docs: [{ id: "c1", name: "Cat", short: "Cat", hidden: false }], loaded: true, error: null };
  reads.idx = { hidden: [], loaded: true, error: null };
  reads.retry = vi.fn();
  reads.update = vi.fn(async () => {});
  reads.save = vi.fn(async () => ({ ok: true, update: {} }));
});

function renderCategory(id) {
  const R = { navigate: vi.fn(), replace: vi.fn() };
  const router = createMemoryRouter([{ path: "*", element: <CategoryWorkspace me={ME} id={id} R={R} /> }], { initialEntries: [`/learn/manage/category/${id}`] });
  render(<RouterProvider router={router} />);
}

test.each([
  ["the category records", () => { reads.recs = { docs: [], loaded: false, error: new Error("unavailable") }; }],
  ["the hidden-category index", () => { reads.idx = { hidden: [], loaded: false, error: new Error("unavailable") }; }],
])("a failed read of %s shows the retry message, not 'deleted' and not the form", async (_what, fail) => {
  fail();
  renderCategory("c1");
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toMatch(/Couldn't load the Academy's categories/);
  expect(screen.queryByText(/doesn't exist any more/)).toBeNull();
  expect(document.querySelector("#cw-name")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(reads.retry).toHaveBeenCalledTimes(1);
  expect(reads.update).not.toHaveBeenCalled();
  expect(reads.save).not.toHaveBeenCalled();
});

test("with the reads working, the same category opens in the editor", async () => {
  renderCategory("c1");
  await waitFor(() => expect(document.querySelector("#cw-name")).not.toBeNull());
  expect(screen.queryByText(/Couldn't load the Academy's categories/)).toBeNull();
});
