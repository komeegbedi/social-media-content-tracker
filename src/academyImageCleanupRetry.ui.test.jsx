/* Replaced images after a course draft save: a clean-up that can't run (offline) or a
   delete that fails is never lost track of. The paths are tried again after the next save
   (references are checked again then), and a failed delete is recorded for an admin.
   Nothing is deleted by this store itself: cleanupDraftImages decides (server-checked).
   Run: npm run test:ui */
import { test, expect, vi, beforeEach } from "vitest";
import { render, screen, act, waitFor } from "@testing-library/react";
import React, { useImperativeHandle, forwardRef } from "react";

vi.mock("./firebase", () => ({ db: {}, callFunction: vi.fn(), getStorageInstance: vi.fn() }));
vi.mock("./logging", () => ({ logIssue: vi.fn() }));
const fx = vi.hoisted(() => ({ cleanup: null, report: null, rev: 1 }));
vi.mock("./academyData.js", () => ({
  loadCourseWorkspace: async () => ({ draftExists: true, head: { rev: 1, publishedRev: 1 }, course: { title: "T", about: "", modules: [{ id: "m1", lessonIds: [] }] },
    lessons: {}, liveCourse: { status: "published", title: "T" }, liveLessons: [] }),
  saveCourseDraft: async (_me, _cid, { baseRev }) => (fx.rev = baseRev + 1),
  cleanupDraftImages: (...a) => fx.cleanup(...a),
  reportImageCleanupFailure: (...a) => fx.report(...a),
  fetchLinkMetadata: vi.fn(), useDraftHead: () => ({ data: null }), useImageUrl: () => ({ url: null, error: false }),
}));
import { useCourseDraft } from "./academyWorkspaceParts.jsx";

const Harness = forwardRef(function Harness(_, ref) {
  const store = useCourseDraft("c1", { id: "a" });
  useImperativeHandle(ref, () => store);
  return store.status === "ready" ? <output data-testid="state">{store.save.state}</output> : <p>loading</p>;
});
async function mount() {
  const ref = React.createRef();
  render(<Harness ref={ref} />);
  await screen.findByTestId("state");
  return ref;
}
const OLD = "academy/courseCovers/c1/old.jpg";
const saveEdit = async (s, title) => { act(() => { s.current.updateCourse({ title }); }); await act(async () => { await s.current.settle(); }); };

beforeEach(() => { fx.rev = 1; fx.report = vi.fn(); });

test("offline during the reference check: the replaced image is tried again after the next save", async () => {
  fx.cleanup = vi.fn().mockRejectedValueOnce(Object.assign(new Error("offline"), { code: "unavailable" })).mockResolvedValue([]);
  const s = await mount();
  act(() => { s.current.imageReplaced(OLD); });
  await saveEdit(s, "T2");
  await waitFor(() => expect(fx.cleanup).toHaveBeenCalledTimes(1));
  expect(fx.cleanup.mock.calls[0][1]).toEqual([OLD]);
  await saveEdit(s, "T3");
  await waitFor(() => expect(fx.cleanup).toHaveBeenCalledTimes(2));
  expect(fx.cleanup.mock.calls[1][1]).toEqual([OLD]);              // not dropped
  expect(fx.report).not.toHaveBeenCalled();
});

test("a delete that fails is recorded for an admin and tried again after the next save", async () => {
  fx.cleanup = vi.fn().mockResolvedValueOnce([OLD]).mockResolvedValue([]);
  const s = await mount();
  act(() => { s.current.imageReplaced(OLD); });
  await saveEdit(s, "T2");
  await waitFor(() => expect(fx.report).toHaveBeenCalledWith([OLD], "course c1"));
  await saveEdit(s, "T3");
  await waitFor(() => expect(fx.cleanup).toHaveBeenCalledTimes(2));
  expect(fx.cleanup.mock.calls[1][1]).toEqual([OLD]);
});

test("after a clean-up that finished, nothing is tried again", async () => {
  fx.cleanup = vi.fn().mockResolvedValue([]);
  const s = await mount();
  act(() => { s.current.imageReplaced(OLD); });
  await saveEdit(s, "T2");
  await waitFor(() => expect(fx.cleanup).toHaveBeenCalledTimes(1));
  await saveEdit(s, "T3");
  await new Promise((r) => setTimeout(r, 50));
  expect(fx.cleanup).toHaveBeenCalledTimes(1);
});
