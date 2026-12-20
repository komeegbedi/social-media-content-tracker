/* Resource (guide) draft revisions: the same rules as courses. A refresh of the
   published side never adopts a newer draft saved by someone else; a publish that
   runs into a conflict keeps the editor's unsaved input (no automatic reload over
   it). Saves run against a simulated server that checks the base revision exactly
   like saveGuideDraft. Run: npm run test:ui */
import { describe, test, expect, vi, beforeEach } from "vitest";
import { render, screen, act, fireEvent, waitFor } from "@testing-library/react";
import React, { useImperativeHandle, forwardRef } from "react";

const loadGuideWorkspace = vi.fn();
const saveGuideDraft = vi.fn();
const publishGuideDraft = vi.fn();
vi.mock("./firebase", () => ({ db: {}, callFunction: vi.fn(), getStorageInstance: vi.fn() }));
vi.mock("./logging", () => ({ logIssue: vi.fn(), reportIssue: vi.fn() }));
vi.mock("./appUpdate.js", () => ({ registerUnsaved: () => () => {}, guardedImport: (_n, f) => f() }));
vi.mock("./academyData.js", () => ({
  loadGuideWorkspace: (...a) => loadGuideWorkspace(...a),
  saveGuideDraft: (...a) => saveGuideDraft(...a), publishGuideDraft: (...a) => publishGuideDraft(...a),
  discardGuideDraft: vi.fn(), setGuideStatus: vi.fn(),
  deleteGuideHard: vi.fn(), newGuideId: () => "gnew", imagesReferencedElsewhere: (...a) => imgs.refs(...a),
  deleteImage: (...a) => imgs.del(...a), reportImageCleanupFailure: (...a) => imgs.report(...a), pathsUsingGuide: vi.fn(async () => []),
}));
const imgs = vi.hoisted(() => ({ refs: null, del: null, report: null }));
vi.mock("./AcademyWorkspace.jsx", () => ({
  Crumbs: () => null, Flash: () => null, Readiness: () => null,
  useWorkspaceLeaveGuard: () => ({ leaving: false, dialog: null, status: null, release: () => {} }),
  useTaxonomy: () => ({ categories: [{ id: "c1", label: "C", hidden: false }], records: [{ id: "c1" }], loaded: true, hidden: [] }),
}));
vi.mock("./App.jsx", () => ({ ConfirmDialog: () => null }));
vi.mock("./AcademyManage.jsx", () => ({ Field: ({ children }) => <div>{children}</div>, CategorySelect: () => null, TopicsField: () => null, ThumbnailChoice: () => null, RequiredTag: () => null }));
vi.mock("./academyWorkspaceParts.jsx", () => ({ RichTextField: () => null, LinkList: () => null,
  SaveStatus: ({ save }) => <output data-testid="save">{save.state}</output>, PublishCheckCtx: React.createContext(null) }));
vi.mock("./academyMenu.jsx", () => ({ MenuButton: () => null }));
vi.mock("./academyShared.jsx", () => ({ AppLink: ({ children }) => <a href="#">{children}</a> }));
vi.mock("./academyVideoPreview.jsx", () => ({ VideoPreview: () => null }));

import { GuideWorkspace, useGuideDraft } from "./AcademyGuideWorkspace.jsx";

const R = { navigate: vi.fn(), replace: vi.fn() };
const me = { id: "a", role: "admin", status: "approved" };
const GUIDE = { title: "Guide", category: "c1", body: "Some text", mdVersion: 2, topics: [], topicIds: [], resources: [], video: null };
const ws = (over = {}) => ({ draftExists: true, head: { rev: 1, publishedRev: 1 }, guide: { ...GUIDE }, live: { id: "g1", status: "published", title: "Guide" }, ...over });
let server;
const serverSave = async (_me, _gid, guide, baseRev) => {
  if (baseRev !== server.rev) throw Object.assign(new Error("changed elsewhere"), { code: "conflict", remoteRev: server.rev });
  server = { ...server, rev: server.rev + 1, guide: { ...guide } };
  return server.rev;
};

beforeEach(() => {
  imgs.refs = vi.fn(async () => new Set()); imgs.del = vi.fn(async () => {}); imgs.report = vi.fn();
  server = { rev: 1, publishedRev: 1, guide: { ...GUIDE } };
  loadGuideWorkspace.mockReset(); loadGuideWorkspace.mockResolvedValue(ws());
  saveGuideDraft.mockReset(); saveGuideDraft.mockImplementation(serverSave);
  publishGuideDraft.mockReset();
});

const Harness = forwardRef(function Harness(_, ref) {
  const store = useGuideDraft("g1", me, { blank: null });
  useImperativeHandle(ref, () => store);
  if (store.status !== "ready") return <p>loading</p>;
  return <output data-testid="state">{store.save.state}</output>;
});

describe("resource store baseline", () => {
  test("A publishes, B saves newer content, A refreshes and edits: B's content is protected", async () => {
    const a = React.createRef();
    render(<Harness ref={a} />);
    await screen.findByTestId("state");
    await act(async () => { await a.current.runPublish(async () => { server = { ...server, rev: 2, publishedRev: 2 }; return { rev: 2 }; }); });
    server = { ...server, rev: 3, guide: { ...GUIDE, body: "B's text" } };
    loadGuideWorkspace.mockResolvedValueOnce(ws({ head: { rev: 3, publishedRev: 2 }, live: { id: "g1", status: "published", title: "Guide (published)" } }));
    await act(async () => { await a.current.refreshLive(); });
    expect(a.current.getModel().head.rev).toBe(2);
    expect(a.current.getModel().live.title).toBe("Guide (published)");
    expect(screen.getByTestId("state")).toHaveTextContent("conflict");
    act(() => { a.current.update({ title: "A's title" }); });
    await act(async () => { await a.current.flushNow().catch(() => {}); });
    expect(server.guide.body).toBe("B's text");
    expect(server.rev).toBe(3);
    expect(a.current.getModel().guide.title).toBe("A's title");
    await expect(a.current.settle()).rejects.toThrow();                        // never "confirmed" at rev 2 or 3
  });

  test("an older refresh never moves the baseline back, and settle refuses after a newer draft was seen", async () => {
    const a = React.createRef();
    render(<Harness ref={a} />);
    await screen.findByTestId("state");
    act(() => { a.current.update({ title: "x" }); });
    await act(async () => { await a.current.flushNow(); });                   // rev 2
    loadGuideWorkspace.mockResolvedValueOnce(ws({ head: { rev: 1, publishedRev: 1 } }));
    await act(async () => { await a.current.refreshLive(); });
    expect(a.current.getModel().head.rev).toBe(2);
    await expect(a.current.settle()).resolves.toBe(2);
    loadGuideWorkspace.mockResolvedValueOnce(ws({ head: { rev: 7, publishedRev: 1 } }));
    await act(async () => { await a.current.refreshLive(); });
    expect(a.current.getModel().head.rev).toBe(2);
    await expect(a.current.settle()).rejects.toMatchObject({ code: "conflict" });
  });
});

describe("publishing into a conflict (rendered workspace)", () => {
  test("unsaved input is kept: no automatic reload, and the message says so", async () => {
    render(<GuideWorkspace me={me} id="g1" R={R} />);
    const title = await screen.findByDisplayValue("Guide");
    server.rev = 5;                                                              // someone else saved meanwhile
    fireEvent.change(title, { target: { value: "My unsaved title" } });
    fireEvent.click(screen.getByRole("button", { name: /Publish changes/ }));
    await waitFor(() => expect(screen.getByText(/Your edits are still here/)).toBeInTheDocument());
    expect(loadGuideWorkspace).toHaveBeenCalledTimes(1);                         // never reloaded over the input
    expect(screen.getByDisplayValue("My unsaved title")).toBeInTheDocument();
    expect(publishGuideDraft).not.toHaveBeenCalled();
    expect(screen.getByTestId("save")).toHaveTextContent("conflict");
  });

  test("with nothing unsaved, a publish conflict still loads the other version (unchanged behaviour)", async () => {
    loadGuideWorkspace.mockResolvedValueOnce(ws({ head: { rev: 2, publishedRev: 1 } }));   // unpublished changes, all saved
    render(<GuideWorkspace me={me} id="g1" R={R} />);
    await screen.findByDisplayValue("Guide");
    publishGuideDraft.mockRejectedValueOnce(Object.assign(new Error("changed"), { code: "conflict" }));
    loadGuideWorkspace.mockResolvedValueOnce(ws({ head: { rev: 4, publishedRev: 1 }, guide: { ...GUIDE, title: "Their title" } }));
    fireEvent.click(screen.getByRole("button", { name: /Publish changes/ }));
    await waitFor(() => expect(screen.getByDisplayValue("Their title")).toBeInTheDocument());
    expect(screen.getByText(/We've loaded their version/)).toBeInTheDocument();
  });
});

describe("replaced resource images after a save", () => {
  const OLD = "academy/guideThumbs/g1/old.jpg";
  const mountStore = async () => { const a = React.createRef(); render(<Harness ref={a} />); await screen.findByTestId("state"); return a; };
  const saveEdit = async (a, title) => { act(() => { a.current.update({ title }); }); await act(async () => { await a.current.flushNow(); }); };

  test("offline during the reference check: tried again after the next save, nothing deleted meanwhile", async () => {
    imgs.refs = vi.fn().mockRejectedValueOnce(Object.assign(new Error("offline"), { code: "unavailable" })).mockResolvedValue(new Set());
    const a = await mountStore();
    act(() => { a.current.imageReplaced(OLD); });
    await saveEdit(a, "T2");
    await waitFor(() => expect(imgs.refs).toHaveBeenCalledTimes(1));
    expect(imgs.del).not.toHaveBeenCalled();
    await saveEdit(a, "T3");
    await waitFor(() => expect(imgs.del).toHaveBeenCalledWith(OLD));
  });

  test("a delete that fails is recorded for an admin and tried again after the next save", async () => {
    imgs.del = vi.fn().mockRejectedValueOnce(Object.assign(new Error("unavailable"), { code: "storage/retry-limit-exceeded" })).mockResolvedValue();
    const a = await mountStore();
    act(() => { a.current.imageReplaced(OLD); });
    await saveEdit(a, "T2");
    await waitFor(() => expect(imgs.report).toHaveBeenCalledWith([OLD], "guide g1"));
    await saveEdit(a, "T3");
    await waitFor(() => expect(imgs.del).toHaveBeenCalledTimes(2));
  });

  test("an image still referenced elsewhere is never deleted", async () => {
    imgs.refs = vi.fn(async () => new Set([OLD]));
    const a = await mountStore();
    act(() => { a.current.imageReplaced(OLD); });
    await saveEdit(a, "T2");
    await waitFor(() => expect(imgs.refs).toHaveBeenCalledTimes(1));
    expect(imgs.del).not.toHaveBeenCalled();
    expect(imgs.report).not.toHaveBeenCalled();
  });
});
