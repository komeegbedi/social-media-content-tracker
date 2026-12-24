/* Outline capacity in the rendered course workspace: adding content to a full section
   is refused with a message and nothing changes (no lesson, no save); a section with
   room still takes it; an older course already over the limit keeps every lesson when
   its draft saves. Run: npm run test:ui */
import { describe, test, expect, vi, beforeEach } from "vitest";
import { screen, fireEvent, waitFor, act } from "@testing-library/react";

vi.mock("./firebase", () => ({ db: {}, callFunction: vi.fn(), getStorageInstance: vi.fn() }));
vi.mock("./logging", () => ({ logIssue: vi.fn(), reportIssue: vi.fn() }));
vi.mock("./appUpdate.js", async (orig) => ({ ...(await orig()), registerUnsaved: () => () => {} }));
vi.mock("./academyData.js", async (importOriginal) => (await import("./test-support/courseWorkspaceHarness.jsx")).dataMock(importOriginal));
import { fakes, renderWorkspace, workspaceFor, lessonsOf } from "./test-support/courseWorkspaceHarness.jsx";
import { CourseWorkspace } from "./AcademyWorkspace.jsx";

beforeEach(() => { fakes.load.mockReset(); fakes.save.mockReset(); fakes.save.mockImplementation(async (_me, _cid, { baseRev }) => baseRev + 1); });

const addTo = async (sectionTitle, kind = /Written lesson/) => {
  fireEvent.click(screen.getByRole("button", { name: `Add content to “${sectionTitle}”` }));
  fireEvent.click(await screen.findByRole("menuitem", { name: kind }));
};

describe("section capacity in the rendered workspace", () => {
  test("adding to a section that already has 200 lessons is refused with a message; nothing is added or saved", async () => {
    const full = lessonsOf(200, "f"), other = lessonsOf(1, "o");
    fakes.load.mockResolvedValue(workspaceFor({ modules: [{ id: "s1", title: "Full", lessonIds: Object.keys(full) }, { id: "s2", title: "Room", lessonIds: Object.keys(other) }], lessons: { ...full, ...other } }));
    await renderWorkspace(CourseWorkspace);
    await addTo("Full");
    expect(await screen.findByText(/“Full” can hold up to 200 lessons, so nothing was changed/)).toBeInTheDocument();
    await act(async () => { await new Promise((r) => setTimeout(r, 1000)); });
    expect(fakes.save).not.toHaveBeenCalled();
  });

  test("a section with room still takes new content (and it saves)", async () => {
    const full = lessonsOf(200, "f"), other = lessonsOf(1, "o");
    fakes.load.mockResolvedValue(workspaceFor({ modules: [{ id: "s1", title: "Full", lessonIds: Object.keys(full) }, { id: "s2", title: "Room", lessonIds: Object.keys(other) }], lessons: { ...full, ...other } }));
    await renderWorkspace(CourseWorkspace);
    await addTo("Room");
    await waitFor(() => expect(fakes.save).toHaveBeenCalled(), { timeout: 3000 });
    const saved = fakes.save.mock.lastCall[2].course.modules.find((m) => m.id === "s2");
    expect(saved.lessonIds).toHaveLength(2);
  });

  test("an older course with a 230-lesson section keeps all 230 when it saves, and can't grow", async () => {
    const big = lessonsOf(230, "b");
    fakes.load.mockResolvedValue(workspaceFor({ modules: [{ id: "s1", title: "Big", lessonIds: Object.keys(big) }], lessons: big }));
    await renderWorkspace(CourseWorkspace);
    await addTo("Big");
    expect(await screen.findByText(/“Big” can hold up to 200 lessons/)).toBeInTheDocument();
    // an unrelated edit still saves the whole outline, untruncated
    fireEvent.change(document.querySelector("#cd-title"), { target: { value: "Renamed" } });
    await waitFor(() => expect(fakes.save).toHaveBeenCalled(), { timeout: 3000 });
    expect(fakes.save.mock.lastCall[2].course.modules[0].lessonIds).toHaveLength(230);
  });
});
