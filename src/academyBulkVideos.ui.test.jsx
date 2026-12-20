/* Finding 3.3 — "Add multiple videos" (rendered): the review says what will be
   added and what won't; links past the batch limit (or the section's room) and
   links that need fixing stay in the box after the batch is added; a batch
   with nothing left closes. Run: npm run test:ui */
import { describe, test, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import React from "react";

vi.mock("./firebase", () => ({ db: {}, callFunction: vi.fn(), getStorageInstance: vi.fn() }));
vi.mock("./logging", () => ({ logIssue: vi.fn(), reportIssue: vi.fn(async () => true) }));
vi.mock("./academyData.js", () => new Proxy({ useCourses: () => ({ courses: [], loaded: true, error: null }) },
  { get: (t, k) => (k in t ? t[k] : (k === "then" ? undefined : vi.fn(() => ({ docs: [], loaded: true, data: null })))) }));
vi.mock("./AcademyManage.jsx", () => ({ Field: ({ children, hint }) => <div>{children}{hint ? <p>{hint}</p> : null}</div>, RequiredTag: () => null, CategorySelect: () => null, TopicsField: () => null, ImagePicker: () => null, ThumbnailChoice: () => null, DeleteCategoryDialog: () => null, ManageGuides: () => null, ManagePaths: () => null, ManageTopics: () => null, CoverThumb: () => null, AcademyEditorScope: ({ children }) => children }));
if (!window.matchMedia) window.matchMedia = () => ({ matches: false, media: "", addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });

import { BulkVideoDialog } from "./AcademyWorkspace.jsx";

const vimeo = (n) => `https://vimeo.com/${100000000 + n}`;
const fetcher = vi.fn(async () => ({ available: false }));
const box = () => screen.getByRole("textbox");
const paste = (t) => fireEvent.change(box(), { target: { value: t } });

describe("Add multiple videos", () => {
  test("states the batch limit up front", () => {
    render(<BulkVideoDialog onAdd={vi.fn()} onClose={vi.fn()} fetcher={fetcher} />);
    expect(screen.getByText(/Up to 50 videos at a time/)).toBeInTheDocument();
  });

  test("more than 50: adds 50, keeps the rest in the box for the next batch, and says so", async () => {
    const onAdd = vi.fn(), onClose = vi.fn();
    render(<BulkVideoDialog onAdd={onAdd} onClose={onClose} fetcher={fetcher} />);
    paste(Array.from({ length: 53 }, (_, i) => vimeo(i)).join("\n"));
    fireEvent.click(screen.getByRole("button", { name: "Review links" }));
    expect(screen.getByTestId("bulk-summary")).toHaveTextContent("50 ready to add. 3 more links past the limit of 50 at a time — kept for the next batch.");
    fireEvent.click(await screen.findByRole("button", { name: "Add 50 videos" }));
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onAdd.mock.calls[0][0].map((c) => c.parsed.id)).toEqual(Array.from({ length: 50 }, (_, i) => String(100000000 + i)));
    expect(onClose).not.toHaveBeenCalled();
    expect(box().value).toBe([vimeo(50), vimeo(51), vimeo(52)].join("\n"));
    expect(screen.getByRole("status")).toHaveTextContent(/Added 50 videos\. 3 links are left below/);
  });

  test("mixed valid/invalid: only valid ones are added; the invalid lines stay for fixing; after a fix they add", async () => {
    const onAdd = vi.fn(), onClose = vi.fn();
    render(<BulkVideoDialog onAdd={onAdd} onClose={onClose} fetcher={fetcher} />);
    paste([vimeo(1), "https://vimeo.com/about", "", vimeo(2)].join("\n"));
    fireEvent.click(screen.getByRole("button", { name: "Review links" }));
    expect(screen.getByTestId("bulk-summary")).toHaveTextContent("2 ready to add · 1 not a supported link.");
    fireEvent.click(screen.getByRole("button", { name: "Add 2 videos" }));
    expect(box().value).toBe("https://vimeo.com/about");
    paste(vimeo(3));                                         // corrected
    fireEvent.click(screen.getByRole("button", { name: "Review links" }));
    fireEvent.click(screen.getByRole("button", { name: "Add 1 video" }));
    expect(onAdd).toHaveBeenCalledTimes(2);
    expect(onClose).toHaveBeenCalledTimes(1);                 // nothing left → closes
  });

  test("a section near its lesson limit: only what fits is offered; the rest stays", async () => {
    const onAdd = vi.fn();
    render(<BulkVideoDialog room={2} onAdd={onAdd} onClose={vi.fn()} fetcher={fetcher} />);
    paste([vimeo(1), vimeo(2), vimeo(3)].join("\n"));
    fireEvent.click(screen.getByRole("button", { name: "Review links" }));
    expect(screen.getByTestId("bulk-summary")).toHaveTextContent(/1 more link won't fit: this section has room for 2 more lessons/);
    fireEvent.click(screen.getByRole("button", { name: "Add 2 videos" }));
    expect(box().value).toBe(vimeo(3));
  });

  test("duplicates of the course's videos are named and not added", async () => {
    const onAdd = vi.fn(), onClose = vi.fn();
    render(<BulkVideoDialog existing={["vimeo:100000001"]} onAdd={onAdd} onClose={onClose} fetcher={fetcher} />);
    paste([vimeo(1), vimeo(2), vimeo(2)].join("\n"));
    fireEvent.click(screen.getByRole("button", { name: "Review links" }));
    expect(screen.getByTestId("bulk-summary")).toHaveTextContent("1 ready to add · 2 already in the course or listed twice.");
    fireEvent.click(screen.getByRole("button", { name: "Add 1 video" }));
    expect(onAdd.mock.calls[0][0].map((c) => c.parsed.id)).toEqual(["100000002"]);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});
