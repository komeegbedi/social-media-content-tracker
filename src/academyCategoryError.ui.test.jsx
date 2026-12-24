/* Finding 1.5 — a failed category read never leaves a Learn screen on an
   endless skeleton: every screen that waits for the categories says it
   couldn't load them and offers Try again. The real Academy routes, with the
   data hooks mocked (categories failed, everything else empty/loaded).
   Run: npm run test:ui */
import { describe, test, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import React from "react";

const D = { catsFailed: true };
const retryCategoryReads = vi.fn();
const ok = (docs = []) => ({ docs, loaded: true, error: null });
vi.mock("./firebase", () => ({ db: {}, callFunction: vi.fn(), getStorageInstance: vi.fn() }));
vi.mock("./logging", () => ({ logIssue: vi.fn(), reportIssue: vi.fn() }));
vi.mock("./AcademyManage.jsx", () => ({ AcademyEditorScope: ({ children }) => children, PurposeVideoEditor: () => null, PathEditor: () => null }));
vi.mock("./academyData.js", () => ({
  useImageUrl: () => ({ url: null, error: false }),
  useCategoryRecords: () => (D.catsFailed ? { docs: [], loaded: true, error: Object.assign(new Error("offline"), { code: "unavailable" }) } : ok([])),
  useCategoryIndex: () => ({ loaded: true, hidden: [], error: null }),
  useTopicRecords: () => ({ docs: [], byId: {}, loaded: true, error: null }),
  useCourses: () => ({ courses: [], loaded: true, error: null }),
  useCourse: () => ({ data: { id: "c1", title: "C", status: "published", category: "photography" }, loaded: true }),
  useLessons: () => ({ docs: [], loaded: true }),
  useProgress: () => ({ data: null, loaded: true }),
  useGuides: () => ({ guides: [], loaded: true, error: null }),
  usePaths: () => ({ paths: [], loaded: true, error: null }),
  useAllProgress: () => ({ docs: [], byCourse: {}, loaded: true }),
  useAllPathProgress: () => ({ docs: [], byPath: {}, loaded: true }),
  useAllGuideReviews: () => ({ docs: [], byGuide: {}, loaded: true }),
  useCourseDrafts: () => ok([]), useGuideDrafts: () => ok([]),
  useSharedDocs: () => ({ byPath: {}, loaded: true }),
  usePurposeVideo: () => ({ data: null, loaded: true }),
  useCategoryArt: () => ({ data: null, loaded: true }),
  useIntroState: () => ({ data: null, loaded: true }),
  setIntroWatched: vi.fn(), retryCategoryReads: (...a) => retryCategoryReads(...a),
}));

import Academy from "./Academy.jsx";

const me = { id: "u1", name: "Member", role: "member", status: "approved" };
const R = { navigate: vi.fn(), replace: vi.fn() };
const show = (nav) => render(<Academy me={me} users={[]} isAdmin={false} nav={nav} R={R} />);
beforeEach(() => { D.catsFailed = true; retryCategoryReads.mockReset(); });

const SCREENS = [
  ["a category page", { categoryId: "photography" }],
  ["All categories", { browse: { view: "categories" } }],
  ["Browse", { browse: { view: "all" } }],
  ["a course overview", { courseId: "c1" }],
];

describe("a failed category read on every screen that waits for categories", () => {
  for (const [label, nav] of SCREENS) {
    test(`${label}: says so with Try again (no endless skeleton)`, async () => {
      show(nav);
      const alert = await screen.findByText(/Couldn't load the Academy's categories/);
      expect(alert).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(retryCategoryReads).toHaveBeenCalledTimes(1);
    });
  }
});
