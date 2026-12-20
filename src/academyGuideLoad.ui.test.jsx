/* Finding 1.4 — the resource (guide) workspace never sits on a skeleton
   forever: a failed first load shows its message and Try again, and a deleted
   resource shows "doesn't exist any more". The editor's heavy parts are stubbed;
   only the load states are under test. Run: npm run test:ui */
import { describe, test, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import React from "react";

const loadGuideWorkspace = vi.fn();
vi.mock("./firebase", () => ({ db: {}, callFunction: vi.fn(), getStorageInstance: vi.fn() }));
vi.mock("./logging", () => ({ logIssue: vi.fn(), reportIssue: vi.fn() }));
vi.mock("./appUpdate.js", () => ({ registerUnsaved: () => () => {}, guardedImport: (_n, f) => f() }));
vi.mock("./academyData.js", () => ({
  loadGuideWorkspace: (...a) => loadGuideWorkspace(...a),
  saveGuideDraft: vi.fn(), publishGuideDraft: vi.fn(), discardGuideDraft: vi.fn(), setGuideStatus: vi.fn(),
  deleteGuideHard: vi.fn(), newGuideId: () => "gnew", imagesReferencedElsewhere: vi.fn(async () => new Set()),
  deleteImage: vi.fn(), pathsUsingGuide: vi.fn(async () => []),
}));
vi.mock("./AcademyWorkspace.jsx", () => ({
  Crumbs: () => null, Flash: () => null, Readiness: () => null,
  useWorkspaceLeaveGuard: () => ({ leaving: false, dialog: null, status: null, release: () => {} }),
  useTaxonomy: () => ({ categories: [], records: [], loaded: true, hidden: [] }),
}));
vi.mock("./App.jsx", () => ({ ConfirmDialog: () => null }));
vi.mock("./AcademyManage.jsx", () => ({ Field: () => null, CategorySelect: () => null, TopicsField: () => null, ThumbnailChoice: () => null, RequiredTag: () => null }));
vi.mock("./academyWorkspaceParts.jsx", () => ({ RichTextField: () => null, LinkList: () => null, SaveStatus: () => null, PublishCheckCtx: React.createContext(null) }));
vi.mock("./academyMenu.jsx", () => ({ MenuButton: () => null }));
vi.mock("./academyShared.jsx", () => ({ AppLink: ({ children }) => <a href="#">{children}</a> }));
vi.mock("./academyVideoPreview.jsx", () => ({ VideoPreview: () => null }));

import { GuideWorkspace } from "./AcademyGuideWorkspace.jsx";

const R = { navigate: vi.fn(), replace: vi.fn() };
const me = { id: "u1", role: "admin", status: "approved" };
beforeEach(() => { loadGuideWorkspace.mockReset(); });

describe("resource workspace load states", () => {
  test("a failed first load shows the error and Try again (not a skeleton forever)", async () => {
    loadGuideWorkspace.mockRejectedValueOnce(Object.assign(new Error("Missing or insufficient permissions."), { code: "permission-denied" }));
    const { container } = render(<GuideWorkspace me={me} id="g1" R={R} />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/Missing or insufficient permissions/);
    expect(container.querySelector(".sb-skel, .ac-skel, [data-skeleton]")).toBeNull();
    loadGuideWorkspace.mockRejectedValueOnce(new Error("Still failing."));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(loadGuideWorkspace).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Still failing/);
  });

  test("offline on the first load says so", async () => {
    loadGuideWorkspace.mockRejectedValueOnce(Object.assign(new Error("Failed to get document because the client is offline."), { code: "unavailable" }));
    render(<GuideWorkspace me={me} id="g1" R={R} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/offline/i);
  });

  test("a resource that no longer exists says so (not a skeleton forever)", async () => {
    loadGuideWorkspace.mockResolvedValueOnce({ guide: null, live: null, head: null, draftExists: false });
    render(<GuideWorkspace me={me} id="gone" R={R} />);
    expect(await screen.findByText(/doesn't exist any more/)).toBeInTheDocument();
  });
});
