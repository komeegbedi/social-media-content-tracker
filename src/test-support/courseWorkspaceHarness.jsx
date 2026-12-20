/* Renders the real course workspace (CourseWorkspace) for component tests, with the
   Firebase-backed parts of academyData.js replaced by in-memory fakes. The draft
   "server" checks base revisions like saveCourseDraft. Test-only. */
import React from "react";
import { vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";

export const fakes = {
  load: vi.fn(), save: vi.fn(), publish: vi.fn(), fetchVideoMetadata: vi.fn(async () => ({ available: false })),
};
export const dataMock = async (importOriginal) => {
  const real = await importOriginal();
  const docs = (d = []) => ({ docs: d, loaded: true, error: null });
  return {
    ...real,
    loadCourseWorkspace: (...a) => fakes.load(...a),
    saveCourseDraft: (...a) => fakes.save(...a),
    publishCourseDraft: (...a) => fakes.publish(...a),
    fetchVideoMetadata: (...a) => fakes.fetchVideoMetadata(...a),
    cleanupDraftImages: vi.fn(async () => []), fetchLinkMetadata: vi.fn(async () => null),
    useDraftHead: () => ({ data: null }),
    useImageUrl: () => ({ url: null, error: false }),
    useCategoryRecords: () => docs([{ id: "c1", name: "Cat", short: "Cat", hidden: false }]),
    useCategoryIndex: () => ({ hidden: [], loaded: true, error: null }),
    useCategoryArt: () => ({ data: null, loaded: true }),
    useCourses: () => ({ courses: [], loaded: true, error: null }),
    useCourseDrafts: () => docs(),
    useGuides: () => ({ guides: [], loaded: true, error: null }),
    useGuideDrafts: () => docs(),
    usePendingCleanup: () => ({ data: null, loaded: true }),
    pathsUsingCourse: vi.fn(async () => []), coursesRecommending: vi.fn(async () => []),
    newLessonId: (() => { let n = 0; return () => `new${++n}`; })(),
  };
};
export const ME = { id: "ed", name: "Editor", role: "admin", status: "approved" };
export const lessonsOf = (n, prefix = "l") => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${prefix}${i}`, { title: `${prefix} ${i}`, kind: "text", description: "x", createdAtMs: i }]));
export function workspaceFor({ modules, lessons, ...over } = {}) {
  return { draftExists: true, head: { rev: 1, publishedRev: 0 }, liveCourse: null, liveLessons: [],
    course: { title: "Course", category: "c1", level: "beginner", about: "", outcomes: [], requirements: [], cover: null, previewVideo: null, topicIds: [], topics: [], mdVersion: 2, modules },
    lessons, ...over };
}
export async function renderWorkspace(CourseWorkspace, { item = null } = {}) {
  const R = { navigate: vi.fn(), replace: vi.fn() };
  const router = createMemoryRouter([{ path: "*", element: <CourseWorkspace me={ME} id="c9" item={item} R={R} /> }], { initialEntries: ["/learn/manage/course/c9"] });
  const utils = render(<RouterProvider router={router} />);
  await screen.findByRole("heading", { level: 1 });
  return { ...utils, R, router };
}
