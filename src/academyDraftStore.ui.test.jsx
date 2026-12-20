/* Course draft store under concurrency (findings 1.3 and 1.9): a lesson removed and then
   restored with Undo while a save is in flight is never deleted by the retry; a save from
   before a reload can't resurrect old intents; edits typed during a publish are saved
   afterwards; a refresh never moves the head backwards. Saves are controlled promises.
   Run: npm run test:ui */
import { describe, test, expect, vi, beforeEach } from "vitest";
import { render, screen, act, waitFor } from "@testing-library/react";
import React, { useImperativeHandle, forwardRef } from "react";

vi.mock("./firebase", () => ({ db: {}, callFunction: vi.fn(), getStorageInstance: vi.fn() }));
vi.mock("./logging", () => ({ logIssue: vi.fn() }));
const saveCourseDraft = vi.fn();
const loadCourseWorkspace = vi.fn();
vi.mock("./academyData.js", () => ({
  loadCourseWorkspace: (...a) => loadCourseWorkspace(...a),
  saveCourseDraft: (...a) => saveCourseDraft(...a),
  cleanupDraftImages: vi.fn(async () => []), fetchLinkMetadata: vi.fn(), useDraftHead: () => ({ data: null }),
  useImageUrl: () => ({ url: null, error: false }),
}));
import { useCourseDraft } from "./academyWorkspaceParts.jsx";

const deferred = () => { let resolve, reject; const p = new Promise((a, b) => { resolve = a; reject = b; }); return { p, resolve, reject }; };
const L = { title: "Lesson L", kind: "text", body: "b" };
const workspace = (over = {}) => ({ draftExists: true, head: { rev: 1, publishedRev: 1 }, course: { title: "T", modules: [{ id: "m1", lessonIds: ["L"] }] },
  lessons: { L }, liveCourse: { status: "published" }, liveLessons: [], ...over });

const Harness = forwardRef(function Harness(_, ref) {
  const store = useCourseDraft("c1", { id: "u1" });
  useImperativeHandle(ref, () => store);
  if (store.status !== "ready") return <p>loading</p>;
  return <output data-testid="state">{store.save.state}</output>;
});
async function mount() {
  const ref = React.createRef();
  render(<React.StrictMode><Harness ref={ref} /></React.StrictMode>);
  await screen.findByTestId("state");
  return ref;
}
// What the server would hold after a save call (Firestore applies a transaction's writes in order).
function applyToServer(server, call) {
  const { dirtyLessonIds, deletedLessonIds, lessons } = call[2];
  for (const id of dirtyLessonIds) server[id] = lessons[id];
  for (const id of deletedLessonIds) delete server[id];
}

beforeEach(() => { saveCourseDraft.mockReset(); loadCourseWorkspace.mockReset(); loadCourseWorkspace.mockResolvedValue(workspace()); });

describe("1.3 Undo vs a failed in-flight save", () => {
  for (const failure of [Object.assign(new Error("boom"), { code: "internal" }), Object.assign(new Error("offline"), { code: "unavailable" })]) {
    test(`delete → save in flight → Undo → save fails (${failure.code}) → the retry WRITES the lesson, never deletes it`, async () => {
      const ref = await mount();
      const server = { L };
      const first = deferred();
      saveCourseDraft.mockImplementationOnce(() => first.p).mockImplementation(async (...a) => { applyToServer(server, a); return 3; });
      act(() => { ref.current.deleteLesson("L", [{ id: "m1", lessonIds: [] }]); });
      await act(async () => { ref.current.flushNow(); });                       // save 1 in flight (deletes L)
      expect(saveCourseDraft.mock.calls[0][2].deletedLessonIds).toEqual(["L"]);
      act(() => { ref.current.addLesson("L", L, [{ id: "m1", lessonIds: ["L"] }]); });   // Undo
      await act(async () => { first.reject(failure); await first.p.catch(() => {}); });
      await act(async () => { await ref.current.flushNow(); });                 // the retry
      const retry = saveCourseDraft.mock.lastCall[2];
      expect(retry.dirtyLessonIds).toContain("L");
      expect(retry.deletedLessonIds).not.toContain("L");
      expect(server.L).toMatchObject(L);
      expect(ref.current.getModel().lessons.L).toBeTruthy();
      await waitFor(() => expect(screen.getByTestId("state")).toHaveTextContent("saved"));
    });
  }

  test("conflict → Keep mine (overwrite with writeAll) keeps the restored lesson", async () => {
    const ref = await mount();
    const first = deferred();
    saveCourseDraft.mockImplementationOnce(() => first.p).mockImplementation(async () => 4);
    act(() => { ref.current.deleteLesson("L", [{ id: "m1", lessonIds: [] }]); });
    await act(async () => { ref.current.flushNow(); });
    act(() => { ref.current.addLesson("L", L, [{ id: "m1", lessonIds: ["L"] }]); });
    await act(async () => { first.reject(Object.assign(new Error("changed elsewhere"), { code: "conflict" })); await first.p.catch(() => {}); });
    await act(async () => { await ref.current.overwriteRemote(); });
    const call = saveCourseDraft.mock.lastCall[2];
    expect(call.writeAll).toBe(true);
    expect(call.deletedLessonIds).not.toContain("L");
  });

  test("each save lists a lesson at most once (write OR delete, never both)", async () => {
    const ref = await mount();
    saveCourseDraft.mockImplementation(async () => 2);
    act(() => { ref.current.addLesson("A", { title: "A" }, [{ id: "m1", lessonIds: ["L", "A"] }]); });
    act(() => { ref.current.updateLesson("L", { title: "L2" }); });
    act(() => { ref.current.deleteLesson("A", [{ id: "m1", lessonIds: ["L"] }]); });
    await act(async () => { await ref.current.flushNow(); });
    const { dirtyLessonIds, deletedLessonIds } = saveCourseDraft.mock.lastCall[2];
    expect(dirtyLessonIds).toEqual(["L"]);
    expect(deletedLessonIds).toEqual(["A"]);
  });

  test("a save that fails AFTER a reload doesn't bring its intents back into the reloaded draft", async () => {
    const ref = await mount();
    const first = deferred();
    saveCourseDraft.mockImplementationOnce(() => first.p);
    act(() => { ref.current.deleteLesson("L", [{ id: "m1", lessonIds: [] }]); });
    await act(async () => { ref.current.flushNow(); });
    await act(async () => { await ref.current.reloadFromServer(); });
    await act(async () => { first.reject(Object.assign(new Error("boom"), { code: "internal" })); await first.p.catch(() => {}); });
    expect(ref.current.hasUnsaved()).toBe(false);
    expect(ref.current.getModel().lessons.L).toBeTruthy();
    await act(async () => { await ref.current.flushNow(); });
    expect(saveCourseDraft).toHaveBeenCalledTimes(1);                           // nothing stale retried
  });

  test("an edit made while a save is in flight is never reported as saved before its own save", async () => {
    const ref = await mount();
    const first = deferred();
    saveCourseDraft.mockImplementationOnce(() => first.p).mockImplementation(async () => 3);
    act(() => { ref.current.updateCourse({ title: "one" }); });
    await act(async () => { ref.current.flushNow(); });
    act(() => { ref.current.updateCourse({ title: "two" }); });
    await act(async () => { first.resolve(2); await first.p; });
    expect(screen.getByTestId("state")).not.toHaveTextContent(/^saved$/);
    await waitFor(() => expect(saveCourseDraft).toHaveBeenCalledTimes(2), { timeout: 3000 });
    expect(saveCourseDraft.mock.lastCall[2].baseRev).toBe(2);
    expect(saveCourseDraft.mock.lastCall[2].course.title).toBe("two");
  });
});

describe("1.9 publish bookkeeping", () => {
  test("an edit typed while publishing is saved automatically afterwards, on top of the published rev", async () => {
    const ref = await mount();
    saveCourseDraft.mockImplementation(async () => 6);
    const pub = deferred();
    let publishing;
    await act(async () => { publishing = ref.current.runPublish(() => pub.p); await Promise.resolve(); });
    act(() => { ref.current.updateCourse({ title: "typed during publish" }); });
    await act(async () => { pub.resolve({ rev: 5 }); await publishing; });
    await waitFor(() => expect(saveCourseDraft).toHaveBeenCalledTimes(1), { timeout: 3000 });
    expect(saveCourseDraft.mock.lastCall[2].baseRev).toBe(5);
    expect(saveCourseDraft.mock.lastCall[2].course.title).toBe("typed during publish");
  });

  test("a refresh that read an OLDER head never moves the head back", async () => {
    const ref = await mount();
    saveCourseDraft.mockImplementation(async () => 7);
    act(() => { ref.current.updateCourse({ title: "x" }); });
    await act(async () => { await ref.current.flushNow(); });
    loadCourseWorkspace.mockResolvedValueOnce(workspace({ head: { rev: 5, publishedRev: 5 } }));
    await act(async () => { await ref.current.refreshLive(); });
    expect(ref.current.getModel().head).toMatchObject({ rev: 7, publishedRev: 5 });
  });
});
