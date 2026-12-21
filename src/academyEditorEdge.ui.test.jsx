/* Rendered Academy editor edge cases (synthetic data; Firebase-backed calls are fakes):
   • category workspace: a refused or failed save keeps the text, says why in words and
     can be retried; a failed create keeps the text and doesn't navigate;
   • lesson video editing: a valid link is saved as a video record, an invalid one is
     flagged and never saved;
   • trailer editing: same, and "fix this" opens the collapsed "Additional details"
     section and focuses the trailer field.
   Run: npm run test:ui */
import { describe, test, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { fakes, dataMock, ME, workspaceFor, renderWorkspace } from "./test-support/courseWorkspaceHarness.jsx";

const cat = vi.hoisted(() => ({ update: null, save: null, create: null }));
vi.mock("./academyData.js", async (orig) => ({
  ...(await dataMock(orig)),
  updateCategory: (...a) => cat.update(...a),
  saveCategoryText: (...a) => cat.save(...a),
  createCategoryDraft: (...a) => cat.create(...a),
  setCategoryCourseOrder: vi.fn(async () => {}), setCategoryGuideOrder: vi.fn(async () => {}),
}));
vi.mock("./appUpdate.js", async (orig) => ({ ...(await orig()), registerUnsaved: () => () => {} }));

import { CourseWorkspace, CategoryWorkspace } from "./AcademyWorkspace.jsx";

const YT = "https://youtu.be/dQw4w9WgXcQ";
// jsdom has no layout: scrolling is a no-op here (the focus and <details> behaviour is what's tested).
Element.prototype.scrollIntoView ||= function () {};
let saved;
beforeEach(() => {
  saved = [];
  fakes.save.mockReset();
  fakes.save.mockImplementation(async (_me, _cid, args) => { saved.push(args); return args.baseRev + 1; });
  cat.update = vi.fn(async () => {});
  cat.save = vi.fn(async () => ({ ok: true, update: {} }));
  cat.create = vi.fn(async () => {});
});
const lastSaved = () => saved[saved.length - 1];

function renderCategory(id) {
  const R = { navigate: vi.fn(), replace: vi.fn() };
  const router = createMemoryRouter([{ path: "*", element: <CategoryWorkspace me={ME} id={id} R={R} /> }], { initialEntries: [`/learn/manage/category/${id}`] });
  render(<RouterProvider router={router} />);
  return { R };
}
const nameInput = () => { const el = document.querySelector("#cw-name"); if (!el) throw new Error("not rendered yet"); return el; };

describe("category workspace failures", () => {
  test("a refused save keeps the text, says why in words, and Retry saves it", async () => {
    cat.save = vi.fn(async () => { throw Object.assign(new Error("Missing or insufficient permissions."), { code: "permission-denied" }); });
    renderCategory("c1");
    fireEvent.change(await waitFor(() => nameInput()), { target: { value: "Lighting basics" } });
    const alert = await screen.findByRole("alert", {}, { timeout: 3000 });
    expect(alert.textContent).toMatch(/Couldn't save: the server refused the change/);
    expect(alert.textContent).not.toMatch(/insufficient/i);
    expect(nameInput().value).toBe("Lighting basics");
    cat.save = vi.fn(async () => ({ ok: true, update: { name: "Lighting basics" } }));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/Saved/));
    expect(cat.save.mock.calls[0][2].values).toMatchObject({ name: "Lighting basics" });
  });

  test("a new category whose create fails keeps the text and stays on the page", async () => {
    cat.create = vi.fn(async () => { throw Object.assign(new Error("Failed to get document because the client is offline."), { code: "unavailable" }); });
    const { R } = renderCategory("new");
    fireEvent.change(await waitFor(() => nameInput()), { target: { value: "Photography" } });
    const alert = await screen.findByRole("alert", {}, { timeout: 3000 });
    expect(alert.textContent).toMatch(/Couldn't save/);
    expect(nameInput().value).toBe("Photography");
    expect(R.replace).not.toHaveBeenCalled();
    expect(cat.update).not.toHaveBeenCalled();
    expect(cat.save).not.toHaveBeenCalled();
  });
});

describe("category creation (behaviour behind the source guard in test/category-index.test.js)", () => {
  test("typing while the first create is still running creates the category once, then saves the latest text to it", async () => {
    let finish;
    cat.create = vi.fn((_me, id) => new Promise((r) => { finish = () => r(id); }));
    const { R } = renderCategory("new");
    fireEvent.change(await waitFor(() => nameInput()), { target: { value: "Ligh" } });
    await waitFor(() => expect(cat.create).toHaveBeenCalledTimes(1), { timeout: 3000 });
    fireEvent.change(nameInput(), { target: { value: "Lighting" } });       // its save timer fires while the create is pending
    await new Promise((r) => setTimeout(r, 900));
    expect(cat.create).toHaveBeenCalledTimes(1);
    await act(async () => { finish(); });
    await waitFor(() => expect(cat.save).toHaveBeenCalled(), { timeout: 3000 });
    const newId = cat.create.mock.calls[0][1];
    expect(cat.save.mock.calls.every((c) => c[1] === newId)).toBe(true);
    expect(cat.save.mock.calls.at(-1)[2].values).toMatchObject({ name: "Lighting" });
    expect(cat.update).not.toHaveBeenCalled();
    expect(R.replace).toHaveBeenCalledTimes(1);
  });
});

describe("lesson video editing", () => {
  const ws = () => workspaceFor({ modules: [{ id: "m1", title: "Part", lessonIds: ["v1"] }],
    lessons: { v1: { title: "Intro", kind: "video", video: null, description: "", createdAtMs: 1, moduleId: "m1" } } });

  test("a valid link is saved as the lesson's video", async () => {
    fakes.load.mockResolvedValue(ws());
    await renderWorkspace(CourseWorkspace, { item: "v1" });
    fireEvent.change(document.querySelector("#ls-url-v1"), { target: { value: YT } });
    await waitFor(() => expect(lastSaved()?.lessons?.v1?.video).toBeTruthy(), { timeout: 3000 });
    expect(lastSaved().lessons.v1.video).toMatchObject({ provider: "youtube" });
  });

  test("an invalid link is flagged and never saved as a video", async () => {
    fakes.load.mockResolvedValue(ws());
    await renderWorkspace(CourseWorkspace, { item: "v1" });
    fireEvent.change(document.querySelector("#ls-url-v1"), { target: { value: "https://example.test/not-a-video" } });
    expect(await screen.findByRole("alert")).toBeTruthy();
    fireEvent.change(document.querySelector(`#ls-title-v1`), { target: { value: "Intro (edited)" } });
    await waitFor(() => expect(lastSaved()?.lessons?.v1?.title).toBe("Intro (edited)"), { timeout: 3000 });
    expect(lastSaved().lessons.v1.video).toBeNull();
  });
});

describe("trailer editing", () => {
  const ws = () => workspaceFor({ modules: [{ id: "m1", title: "Part", lessonIds: ["l0"] }],
    lessons: { l0: { title: "One", kind: "written", description: "x", createdAtMs: 1, moduleId: "m1" } } });

  test("a valid trailer link is saved; clearing it removes it", async () => {
    fakes.load.mockResolvedValue(ws());
    await renderWorkspace(CourseWorkspace);
    fireEvent.change(document.querySelector("#cd-prev"), { target: { value: YT } });
    await waitFor(() => expect(lastSaved()?.course?.previewVideo).toMatchObject({ provider: "youtube" }), { timeout: 3000 });
    fireEvent.change(document.querySelector("#cd-prev"), { target: { value: "" } });
    await waitFor(() => expect(lastSaved()?.course?.previewVideo).toBeNull(), { timeout: 3000 });
  });

  test("\"fix this\" opens the collapsed Additional details and focuses the trailer field", async () => {
    fakes.load.mockResolvedValue(ws());
    await renderWorkspace(CourseWorkspace);
    const input = document.querySelector("#cd-prev");
    fireEvent.change(input, { target: { value: "https://example.test/not-a-video" } });
    const details = input.closest("details");
    act(() => { details.open = false; });                              // the author collapsed the section
    fireEvent.click(await screen.findByRole("button", { name: /need(s)? attention/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Preview \/ trailer video/ }));
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(details.open).toBe(true);
  });
});
