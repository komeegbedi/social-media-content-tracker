/* Finding 3.2 — the formatted-text editor never cuts text short. Near the
   limit it says how much is left; over it, it says by how much (a polite status
   with error styling — not an alert, as it changes with every keystroke), and
   the full text is kept and passed on so nothing typed or pasted is lost.
   Run: npm run test:ui */
import { describe, test, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import React, { useState } from "react";

vi.mock("./firebase", () => ({ db: {}, callFunction: vi.fn(), getStorageInstance: vi.fn() }));
vi.mock("./logging", () => ({ logIssue: vi.fn() }));
vi.mock("./academyData.js", () => ({
  fetchLinkMetadata: vi.fn(), loadCourseWorkspace: vi.fn(), saveCourseDraft: vi.fn(), cleanupDraftImages: vi.fn(),
  useDraftHead: () => ({ data: null }), useImageUrl: () => ({ url: null, error: false }),
}));
import { RichTextField } from "./academyWorkspaceParts.jsx";
import { TEXT_LIMIT } from "./academyTextLimit.js";

function Rich({ initial = "", onChange }) {
  const [v, setV] = useState(initial);
  return <><RichTextField id="rt" label="Lesson text" value={v} format={2} onChange={(x, f) => { setV(x); onChange?.(x, f); }} />
    <output data-testid="len">{v.length}</output></>;
}
const source = () => { fireEvent.click(screen.getByRole("button", { name: "Edit Markdown source" })); return screen.getByRole("textbox", { name: "Lesson text" }); };

describe("formatted text size", () => {
  test("well under the limit: no counter", () => {
    render(<Rich initial="Short text" />);
    expect(screen.queryByText(/characters/)).toBeNull();
  });

  test("near the limit: how much is left (status, not an alert)", () => {
    render(<Rich initial={"a".repeat(TEXT_LIMIT - 1)} />);
    const s = screen.getByText(/19,999 \/ 20,000 characters — 1 left/);
    expect(s).toHaveAttribute("role", "status");
    expect(s).not.toHaveClass("ac-fielderr");
  });

  test("a large paste in the source view is kept in full and shown as over the limit", () => {
    const onChange = vi.fn();
    render(<Rich initial="Intro" onChange={onChange} />);
    const ta = source();
    expect(ta).not.toHaveAttribute("maxlength");
    const pasted = "p".repeat(TEXT_LIMIT + 5000);
    fireEvent.change(ta, { target: { value: pasted } });
    expect(onChange).toHaveBeenLastCalledWith(pasted, 2);
    expect(screen.getByTestId("len").textContent).toBe(String(TEXT_LIMIT + 5000));
    const over = screen.getByText(/25,000 \/ 20,000 characters — 5,000 over the limit\. Shorten it/);
    expect(over).toHaveClass("ac-fielderr"); expect(over).toHaveAttribute("role", "status");
    expect(ta).toHaveAttribute("aria-describedby", "rt-usage");
    // correcting it clears the error
    fireEvent.change(ta, { target: { value: "p".repeat(TEXT_LIMIT) } });
    expect(screen.queryByText(/over the limit/)).toBeNull();
  });

  test("typing past the limit in the formatted view isn't cut short", () => {
    const onChange = vi.fn();
    render(<Rich onChange={onChange} />);
    const ed = screen.getByRole("textbox", { name: "Lesson text" });
    ed.innerHTML = `<p>${"w".repeat(TEXT_LIMIT + 10)}</p>`;
    fireEvent.input(ed);
    expect(onChange.mock.lastCall[0].length).toBe(TEXT_LIMIT + 10);
    expect(screen.getByText(/10 over the limit/)).toHaveClass("ac-fielderr");
  });

  test("emoji count as two, as the server counts them", () => {
    render(<Rich initial={"😀".repeat(TEXT_LIMIT / 2) + "a"} />);
    expect(screen.getByText(/1 over the limit/)).toBeInTheDocument();
  });

  test("existing over-long text opens in full and says so (nothing is trimmed on open)", () => {
    const onChange = vi.fn();
    render(<Rich initial={"L".repeat(TEXT_LIMIT + 1)} onChange={onChange} />);
    expect(screen.getByText(/1 over the limit/)).toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });
});
