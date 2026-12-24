/* Learner screens fail closed when the hidden-category list isn't known. A lesson,
   resource or learning path in a HIDDEN category must never show while the category
   reads are loading or have failed (a failed read used to mean "nothing hidden",
   so a cached copy could be shown). The real Academy routes, data hooks mocked.
   Run: npm run test:ui */
import { describe, test, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import React from "react";

const D = vi.hoisted(() => ({ recs: null, idx: null }));
const ok = (docs = []) => ({ docs, loaded: true, error: null });
const COURSE = { id: "c1", title: "Hidden course", status: "published", category: "photography", modules: [{ id: "m1", title: "", lessonIds: ["l1"] }] };
const LESSON = { id: "l1", title: "Secret lesson", kind: "written", body: "Secret body" };
const GUIDE = { id: "g1", title: "Secret resource", status: "published", category: "photography", format: "guide" };
const PATH = { id: "p1", title: "Hidden path", status: "published", format: "path", items: [{ type: "course", courseId: "c1" }] };
vi.mock("./firebase", () => ({ db: {}, callFunction: vi.fn(), getStorageInstance: vi.fn() }));
vi.mock("./logging", () => ({ logIssue: vi.fn(), reportIssue: vi.fn() }));
vi.mock("./AcademyManage.jsx", () => ({ AcademyEditorScope: ({ children }) => children, PurposeVideoEditor: () => null, PathEditor: () => null }));
vi.mock("./academyData.js", () => ({
  useImageUrl: () => ({ url: null, error: false }),
  useCategoryRecords: () => D.recs,
  useCategoryIndex: () => D.idx,
  useTopicRecords: () => ({ docs: [], byId: {}, loaded: true, error: null }),
  useCourses: () => ({ courses: [], loaded: true, error: null }),
  useCourse: () => ({ data: COURSE, loaded: true }),
  useLessons: (_cid, enabled) => ({ docs: enabled ? [LESSON] : [], loaded: true }),
  useProgress: () => ({ data: null, loaded: true }),
  useGuides: () => ({ guides: [], loaded: true, error: null }),
  useGuide: () => ({ data: GUIDE, loaded: true }),
  useGuideReview: () => ({ data: null, loaded: true }),
  usePaths: () => ({ paths: [], loaded: true, error: null }),
  usePathDoc: () => ({ data: PATH, loaded: true }),
  usePathProgressDoc: () => ({ data: null, loaded: true }),
  useManyDocs: () => ({ byPath: { "courses/c1": COURSE }, loaded: true }),
  useAllProgress: () => ({ docs: [], byCourse: {}, loaded: true }),
  useAllPathProgress: () => ({ docs: [], byPath: {}, loaded: true }),
  useAllGuideReviews: () => ({ docs: [], byGuide: {}, loaded: true }),
  useCourseDrafts: () => ok([]), useGuideDrafts: () => ok([]),
  useSharedDocs: () => ({ byPath: {}, loaded: true }),
  usePurposeVideo: () => ({ data: null, loaded: true }),
  useCategoryArt: () => ({ data: null, loaded: true }),
  useIntroState: () => ({ data: null, loaded: true }),
  recordLessonView: vi.fn(async () => {}), recordPathCompleted: vi.fn(async () => {}),
  setIntroWatched: vi.fn(), retryCategoryReads: vi.fn(),
}));

import Academy from "./Academy.jsx";
import * as data from "./academyData.js";

const me = { id: "u1", name: "Learner", role: "member", status: "approved" };
const R = { navigate: vi.fn(), replace: vi.fn() };
const show = (nav) => render(<Academy me={me} users={[]} isAdmin={false} nav={nav} R={R} />);
const FAILED = () => { D.recs = { docs: [], loaded: true, error: Object.assign(new Error("offline"), { code: "unavailable" }) }; D.idx = { hidden: [], loaded: true, error: null }; };
const LOADING = () => { D.recs = { docs: [], loaded: false, error: null }; D.idx = { hidden: [], loaded: false, error: null }; };
const HIDDEN = () => { D.recs = ok([{ id: "photography", name: "Photography", hidden: false }]); D.idx = { hidden: ["photography"], loaded: true, error: null }; };
beforeEach(() => { vi.clearAllMocks(); });

const SCREENS = [
  ["a lesson", { courseId: "c1", lessonId: "l1" }, /Secret lesson|Secret body/],
  ["a resource", { guideId: "g1" }, /Secret resource/],
];

describe("a learner screen while the hidden categories aren't known", () => {
  for (const [label, nav, secret] of SCREENS) {
    test(`${label}: a failed category read shows the retry message, never the content`, async () => {
      FAILED();
      show(nav);
      expect(await screen.findByText(/Couldn't load the Academy's categories/)).toBeInTheDocument();
      expect(screen.queryByText(secret)).toBeNull();
    });
    test(`${label}: while the categories are loading, nothing is shown yet`, () => {
      LOADING();
      show(nav);
      expect(screen.queryByText(secret)).toBeNull();
    });
    test(`${label}: once loaded, a hidden category's item is unavailable (control)`, async () => {
      HIDDEN();
      show(nav);
      expect(screen.queryByText(secret)).toBeNull();
    });
  }

  test("a lesson isn't recorded as visited while the categories are unknown", () => {
    FAILED();
    show({ courseId: "c1", lessonId: "l1" });
    expect(data.recordLessonView).not.toHaveBeenCalled();
  });

  test("a learning path: a failed category read shows the retry message and records no completion", async () => {
    FAILED();
    show({ pathId: "p1" });
    expect(await screen.findByText(/Couldn't load the Academy's categories/)).toBeInTheDocument();
    expect(data.recordPathCompleted).not.toHaveBeenCalled();
  });
});
