/* The resource editor's video link box vs the stored video: what the box shows
   is what gets published. An invalid link blocks publishing (instead of quietly
   publishing the last valid video), a changed Vimeo privacy hash is saved, and
   clearing the box clears the video. Run: npm run test:ui */
import { describe, test, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import React from "react";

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
  deleteGuideHard: vi.fn(), newGuideId: () => "gnew", imagesReferencedElsewhere: vi.fn(async () => new Set()),
  deleteImage: vi.fn(), pathsUsingGuide: vi.fn(async () => []),
}));
vi.mock("./AcademyWorkspace.jsx", () => ({
  Crumbs: () => null, Flash: () => null,
  Readiness: ({ issues }) => <ul data-testid="readiness">{issues.map((i) => <li key={i.key}>{i.message}</li>)}</ul>,
  useWorkspaceLeaveGuard: () => ({ leaving: false, dialog: null, status: null, release: () => {} }),
  useTaxonomy: () => ({ categories: [{ id: "cat1", name: "Cat" }], records: [{ id: "cat1" }], loaded: true, hidden: [] }),
}));
vi.mock("./App.jsx", () => ({ ConfirmDialog: () => null }));
vi.mock("./AcademyManage.jsx", () => ({
  Field: ({ children, error }) => <div>{children}{error ? <p data-testid="field-error">{error}</p> : null}</div>,
  CategorySelect: () => null, TopicsField: () => null, ThumbnailChoice: () => null, RequiredTag: () => null,
}));
vi.mock("./academyWorkspaceParts.jsx", () => ({ RichTextField: () => null, LinkList: () => null, SaveStatus: () => null, PublishCheckCtx: React.createContext(null) }));
vi.mock("./academyMenu.jsx", () => ({ MenuButton: () => null }));
vi.mock("./academyShared.jsx", () => ({ AppLink: ({ children }) => <a href="#">{children}</a> }));
vi.mock("./academyVideoPreview.jsx", () => ({ VideoPreview: () => null }));

import { GuideWorkspace } from "./AcademyGuideWorkspace.jsx";
import { UNRESOLVED_VIDEO_MESSAGE } from "./academyVideo.js";

const R = { navigate: vi.fn(), replace: vi.fn() };
const me = { id: "u1", role: "admin", status: "approved" };
const stored = { provider: "vimeo", id: "123456789", hash: "abcdef12" };
const workspace = () => ({
  guide: { title: "Guide", category: "cat1", video: { ...stored }, body: "" },
  live: null, head: { rev: 1, publishedRev: 0 }, draftExists: true,
});
const linkBox = () => document.getElementById("gw-url");
const type = (v) => fireEvent.change(linkBox(), { target: { value: v } });

beforeEach(() => {
  loadGuideWorkspace.mockReset(); saveGuideDraft.mockReset(); publishGuideDraft.mockReset();
  loadGuideWorkspace.mockResolvedValue(workspace());
  saveGuideDraft.mockImplementation(async (_me, _gid, _g, rev) => rev + 1);
});

describe("resource video link box", () => {
  test("the stored unlisted Vimeo link is shown with its privacy hash", async () => {
    render(<GuideWorkspace me={me} id="g1" R={R} />);
    await waitFor(() => expect(linkBox()).not.toBeNull());
    await waitFor(() => expect(linkBox().value).toBe("https://vimeo.com/123456789/abcdef12"));
  });

  test("an invalid link over a valid stored video blocks publishing and leaves the stored video alone", async () => {
    render(<GuideWorkspace me={me} id="g1" R={R} />);
    await waitFor(() => expect(linkBox()).not.toBeNull());
    type("https://vimeo.com/about");
    expect(screen.getByTestId("readiness")).toHaveTextContent(UNRESOLVED_VIDEO_MESSAGE);
    fireEvent.click(screen.getByRole("button", { name: /^Publish/ }));
    await new Promise((r) => setTimeout(r, 50));
    expect(publishGuideDraft).not.toHaveBeenCalled();
    // fixing the box clears the block
    type("https://vimeo.com/123456789/abcdef12");
    expect(screen.queryByText(UNRESOLVED_VIDEO_MESSAGE)).toBeNull();
  });

  test("a change to only the Vimeo privacy hash is saved", async () => {
    render(<GuideWorkspace me={me} id="g1" R={R} />);
    await waitFor(() => expect(linkBox()).not.toBeNull());
    type("https://vimeo.com/123456789/0123abcd");
    await waitFor(() => expect(saveGuideDraft).toHaveBeenCalled(), { timeout: 4000 });
    expect(saveGuideDraft.mock.lastCall[2].video).toEqual({ provider: "vimeo", id: "123456789", hash: "0123abcd" });
  });

  test("switching provider replaces the video; clearing the box clears it", async () => {
    render(<GuideWorkspace me={me} id="g1" R={R} />);
    await waitFor(() => expect(linkBox()).not.toBeNull());
    type("https://youtu.be/dQw4w9WgXcQ");
    await waitFor(() => expect(saveGuideDraft).toHaveBeenCalled(), { timeout: 4000 });
    expect(saveGuideDraft.mock.lastCall[2].video).toEqual({ provider: "youtube", id: "dQw4w9WgXcQ" });
    type("");
    await waitFor(() => expect(saveGuideDraft.mock.lastCall[2].video).toBeNull(), { timeout: 4000 });
  });
});
