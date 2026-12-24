/* Course draft revisions (store level): the editing baseline is the revision whose
   content this editor holds. A refresh of the published side never adopts a newer
   draft saved by someone else (it is reported as a conflict); stale refreshes change
   nothing; Publish / Preview never go on with a revision that isn't confirmed, even
   when a save takes longer than ten seconds. Saves run against a simulated server
   that checks the base revision exactly like saveCourseDraft. Run: npm run test:ui */
import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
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
const workspace = (over = {}) => ({ draftExists: true, head: { rev: 1, publishedRev: 1 }, course: { title: "T", about: "", modules: [{ id: "m1", lessonIds: [] }] },
  lessons: {}, liveCourse: { status: "published", title: "T" }, liveLessons: [], ...over });

/* The server's draft: a save must name the current rev (as saveCourseDraft's transaction does). */
let server;
const serverSave = async (_me, _cid, { baseRev, course }) => {
  if (baseRev !== server.rev) throw Object.assign(new Error("changed elsewhere"), { code: "conflict", remoteRev: server.rev });
  server = { ...server, rev: server.rev + 1, course: { ...course } };
  return server.rev;
};

const Harness = forwardRef(function Harness(_, ref) {
  const store = useCourseDraft("c1", { id: "a" });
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

beforeEach(() => {
  server = { rev: 1, publishedRev: 1, course: { title: "T" } };
  saveCourseDraft.mockReset(); saveCourseDraft.mockImplementation(serverSave);
  loadCourseWorkspace.mockReset(); loadCourseWorkspace.mockResolvedValue(workspace());
});
afterEach(() => { vi.useRealTimers(); });

describe("the editing baseline", () => {
  test("A publishes, B saves newer content, A refreshes the published side and edits another field: B's content is protected", async () => {
    const a = await mount();
    // A publishes rev 1 → the server moves to rev 2 (published)
    await act(async () => { await a.current.runPublish(async () => { server = { ...server, rev: 2, publishedRev: 2 }; return { rev: 2 }; }); });
    // B saves newer content on top of the published rev
    server = { ...server, rev: 3, course: { title: "T", about: "B's text" } };
    loadCourseWorkspace.mockResolvedValueOnce(workspace({ head: { rev: 3, publishedRev: 2 }, liveCourse: { status: "published", title: "T (published)" } }));
    await act(async () => { await a.current.refreshLive(); });
    expect(a.current.getModel().head.rev).toBe(2);                              // A's content is still rev 2's
    expect(a.current.getModel().liveCourse.title).toBe("T (published)");        // the published side did refresh
    await waitFor(() => expect(screen.getByTestId("state")).toHaveTextContent("conflict"));
    // A edits an unrelated field
    act(() => { a.current.updateCourse({ title: "A's new title" }); });
    await act(async () => { await a.current.flushNow(); });
    expect(server.rev).toBe(3);
    expect(server.course.about).toBe("B's text");                               // never overwritten
    expect(a.current.getModel().course.title).toBe("A's new title");            // A's edit is kept here
    expect(screen.getByTestId("state")).toHaveTextContent("conflict");
  });

  test("an older refresh never moves the baseline back; a newer one never advances it", async () => {
    const a = await mount();
    act(() => { a.current.updateCourse({ title: "x" }); });
    await act(async () => { await a.current.flushNow(); });                   // rev 2
    loadCourseWorkspace.mockResolvedValueOnce(workspace({ head: { rev: 1, publishedRev: 1 } }));
    await act(async () => { await a.current.refreshLive(); });
    expect(a.current.getModel().head.rev).toBe(2);
    loadCourseWorkspace.mockResolvedValueOnce(workspace({ head: { rev: 9, publishedRev: 1 } }));
    await act(async () => { await a.current.refreshLive(); });
    expect(a.current.getModel().head.rev).toBe(2);
  });

  test("a refresh that resolves after a newer one is ignored (no stale published data)", async () => {
    const a = await mount();
    const slow = deferred(), fast = deferred();
    loadCourseWorkspace.mockImplementationOnce(() => slow.p).mockImplementationOnce(() => fast.p);
    let p1, p2;
    await act(async () => { p1 = a.current.refreshLive(); p2 = a.current.refreshLive(); });
    await act(async () => { fast.resolve(workspace({ head: { rev: 1, publishedRev: 4 }, liveCourse: { title: "newest" } })); await p2; });
    await act(async () => { slow.resolve(workspace({ head: { rev: 1, publishedRev: 3 }, liveCourse: { title: "older" } })); await p1; });
    expect(a.current.getModel().liveCourse.title).toBe("newest");
    expect(a.current.getModel().head.publishedRev).toBe(4);
  });

  test("Publish / Preview stop with a conflict once a newer draft was seen, instead of using an unconfirmed revision", async () => {
    const a = await mount();
    loadCourseWorkspace.mockResolvedValueOnce(workspace({ head: { rev: 5, publishedRev: 1 } }));
    await act(async () => { await a.current.refreshLive(); });
    await expect(a.current.settle({ force: true })).rejects.toMatchObject({ code: "conflict" });
  });

  test("a conflict keeps everything typed: unsaved state, edits, and the old baseline", async () => {
    const a = await mount();
    server.rev = 4;                                                             // someone else saved
    act(() => { a.current.updateCourse({ about: "mine" }); });
    await act(async () => { await a.current.flushNow(); });
    expect(a.current.hasUnsaved()).toBe(true);
    expect(a.current.getModel().course.about).toBe("mine");
    expect(a.current.getModel().head.rev).toBe(1);
    await expect(a.current.settle()).rejects.toThrow(/haven't saved yet/);
  });
});

describe("saves that take longer than ten seconds", () => {
  test("settle waits for the running save and returns ITS revision — never the old one", async () => {
    const a = await mount();
    const slow = deferred();
    saveCourseDraft.mockImplementationOnce(() => slow.p);
    act(() => { a.current.updateCourse({ title: "slow" }); });
    vi.useFakeTimers();
    let flushing; await act(async () => { flushing = a.current.flushNow(); });
    let settled = null, failed = null;
    const s = a.current.settle().then((r) => { settled = r; }, (e) => { failed = e; });
    await act(async () => { await vi.advanceTimersByTimeAsync(12000); });
    expect(settled).toBe(null);                                                 // not "done" at the old rev 1
    expect(failed).toBe(null);
    await act(async () => { slow.resolve(2); await flushing; await vi.advanceTimersByTimeAsync(200); });
    await s;
    expect(settled).toBe(2);
  });

  test("a save still running after the wait limit stops Publish with a message", async () => {
    const a = await mount();
    const never = deferred();
    saveCourseDraft.mockImplementationOnce(() => never.p);
    act(() => { a.current.updateCourse({ title: "stuck" }); });
    vi.useFakeTimers();
    await act(async () => { a.current.flushNow(); });
    const publish = vi.fn(async () => ({ rev: 99 }));
    const run = a.current.runPublish(publish).catch((e) => e);
    await act(async () => { await vi.advanceTimersByTimeAsync(61000); });
    const err = await run;
    expect(err).toMatchObject({ code: "saving" });
    expect(publish).not.toHaveBeenCalled();                                     // never published at an unconfirmed rev
  });
});
