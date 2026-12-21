/* Finding 1.8 — stale image callbacks. An image component whose source changes
   while the older image is still loading must show the newer image, however
   the older request ends (late success, failure or timeout). A late duplicate
   download must never replace or revoke the URL already cached for a path, and
   a component's withdrawal can only cancel the request it waited on. */
import { describe, test, expect, vi, beforeEach } from "vitest";
import { render, waitFor, act } from "@testing-library/react";
import React from "react";

const st = vi.hoisted(() => ({ calls: [], blobs: 0 }));
vi.mock("./firebase", () => ({ db: {}, callFunction: vi.fn(), getStorageInstance: async () => ({}) }));
vi.mock("firebase/storage", () => ({
  ref: (_s, p) => ({ p }),
  // every download is controlled by the test: resolve(...) / reject(...)
  getBlob: (r) => new Promise((resolve, reject) => { st.calls.push({ path: r.p, resolve: () => resolve(new Blob([r.p])), reject }); }),
}));
vi.mock("./logging", () => ({ logIssue: vi.fn(), reportIssue: vi.fn() }));

import { imageObjectUrl, _resetImageCacheForTests } from "./academyData.js";
import { cachedImageUrl, clearAcademySession } from "./academyCache.js";
import { StoredImage } from "./academyShared.jsx";

const revoked = [];
const callFor = (path, n = 0) => st.calls.filter((c) => c.path === path)[n];
const imgOf = (container) => container.querySelector("[data-img]");
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
beforeEach(() => {
  _resetImageCacheForTests(); st.calls = []; st.blobs = 0; revoked.length = 0;
  globalThis.URL.createObjectURL = () => `blob:${++st.blobs}`;   // every download gets a distinct URL
  globalThis.URL.revokeObjectURL = (u) => revoked.push(u);
});

const A = "academy/lessonThumbs/c/a.jpg";
const B = "academy/lessonThumbs/c/b.jpg";

describe("a component whose image changes while the older one is loading", () => {
  test("the older request finishing AFTER the newer one never replaces the newer image", async () => {
    const { container, rerender } = render(<StoredImage imageRef={{ path: A }} eager />);
    await waitFor(() => expect(callFor(A)).toBeTruthy());
    rerender(<StoredImage imageRef={{ path: B }} eager />);          // e.g. the learner moved to the next lesson
    await waitFor(() => expect(callFor(B)).toBeTruthy());
    await act(async () => { callFor(B).resolve(); });
    await waitFor(() => expect(imgOf(container).dataset.img).toBe("loaded"));
    const shown = imgOf(container).getAttribute("src");
    await act(async () => { callFor(A).resolve(); });                // the older download arrives late
    await flush();
    expect(imgOf(container).dataset.img).toBe("loaded");
    expect(imgOf(container).getAttribute("src")).toBe(shown);
  });

  test("the older request failing after the newer one loaded leaves the newer image showing", async () => {
    const { container, rerender } = render(<StoredImage imageRef={{ path: A }} eager />);
    await waitFor(() => expect(callFor(A)).toBeTruthy());
    rerender(<StoredImage imageRef={{ path: B }} eager />);
    await waitFor(() => expect(callFor(B)).toBeTruthy());
    await act(async () => { callFor(B).resolve(); });
    await waitFor(() => expect(imgOf(container).dataset.img).toBe("loaded"));
    await act(async () => { callFor(A).reject(Object.assign(new Error("Image took too long to load."), { code: "timeout" })); });
    await flush();
    expect(imgOf(container).dataset.img).toBe("loaded");
  });

  test("the older request finishing BEFORE the newer one doesn't show the older image (the newer one still loads)", async () => {
    const { container, rerender } = render(<StoredImage imageRef={{ path: A }} eager />);
    await waitFor(() => expect(callFor(A)).toBeTruthy());
    rerender(<StoredImage imageRef={{ path: B }} eager />);
    await waitFor(() => expect(callFor(B)).toBeTruthy());
    await act(async () => { callFor(A).resolve(); });
    await flush();
    expect(imgOf(container).dataset.img).toBe("loading");
    await act(async () => { callFor(B).resolve(); });
    await waitFor(() => expect(imgOf(container).dataset.img).toBe("loaded"));
    expect(imgOf(container).getAttribute("src")).toBe(cachedImageUrl(B));
  });

  test("unmounting before the download finishes: no state update after unmount, the result is cached once", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const view = render(<StoredImage imageRef={{ path: A }} eager />);
    await waitFor(() => expect(callFor(A)).toBeTruthy());
    view.unmount();
    await act(async () => { callFor(A).resolve(); });
    await flush();
    expect(cachedImageUrl(A)).toBe("blob:1");
    expect(revoked).toEqual([]);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});

describe("timeouts and duplicate downloads", () => {
  test("timeout → retry succeeds → the first download finishes late: the retry's URL stays cached and is never revoked", async () => {
    const first = imageObjectUrl(A, { timeoutMs: 20 });
    await expect(first).rejects.toMatchObject({ code: "timeout" });
    const second = imageObjectUrl(A, { timeoutMs: 1000 });
    await waitFor(() => expect(callFor(A, 1)).toBeTruthy());
    callFor(A, 1).resolve();
    const url2 = await second;
    callFor(A, 0).resolve();                                          // the timed-out download completes
    await new Promise((r) => setTimeout(r, 0));
    expect(cachedImageUrl(A)).toBe(url2);
    expect(revoked).not.toContain(url2);
    expect(revoked).toHaveLength(1);                                  // only the late duplicate
  });

  test("a failed load is not cached: a later view retries and shows the image", async () => {
    const one = render(<StoredImage imageRef={{ path: A }} eager />);
    await waitFor(() => expect(callFor(A)).toBeTruthy());
    await act(async () => { callFor(A).reject(new Error("denied")); });
    await waitFor(() => expect(imgOf(one.container).dataset.img).toBe("failed"));
    one.unmount();
    const two = render(<StoredImage imageRef={{ path: A }} eager />);
    await waitFor(() => expect(callFor(A, 1)).toBeTruthy());
    await act(async () => { callFor(A, 1).resolve(); });
    await waitFor(() => expect(imgOf(two.container).dataset.img).toBe("loaded"));
    two.unmount();
  });
});

describe("withdrawal is bound to the request a component waited on", () => {
  test("after a sign-out, an old component whose download already started can't cancel a newer component's queued request", async () => {
    // 3 busy slots + the old component's download = all 4 slots in use
    const busy = ["w", "x", "y"].map((n) => imageObjectUrl(`academy/covers/q/${n}.jpg`));
    busy.forEach((p) => p.catch(() => {}));
    const old = render(<StoredImage imageRef={{ path: A }} eager />);
    await waitFor(() => expect(st.calls).toHaveLength(4));
    expect(callFor(A)).toBeTruthy();                                     // the old download is running
    act(() => { clearAcademySession(); });                               // sign-out / account change
    const fresh = render(<StoredImage imageRef={{ path: A }} eager />);  // a new request for the same path: queued
    await flush();
    expect(st.calls.filter((c) => c.path === A)).toHaveLength(1);
    old.unmount();                                                        // the old component goes away
    await act(async () => { st.calls[0].resolve(); });                  // a slot frees up
    await waitFor(() => expect(callFor(A, 1)).toBeTruthy());             // the newer request still ran
    await act(async () => { callFor(A, 1).resolve(); });
    await waitFor(() => expect(imgOf(fresh.container).dataset.img).toBe("loaded"));
    fresh.unmount();
  });

  test("two components share one image: one leaving doesn't stop the other's download", async () => {
    const busy = ["w", "x", "y", "z"].map((n) => imageObjectUrl(`academy/covers/r/${n}.jpg`));
    busy.forEach((p) => p.catch(() => {}));
    await waitFor(() => expect(st.calls).toHaveLength(4));
    const one = render(<StoredImage imageRef={{ path: B }} eager />);
    const two = render(<StoredImage imageRef={{ path: B }} eager />);
    await flush();
    one.unmount();
    await act(async () => { st.calls[0].resolve(); });
    await waitFor(() => expect(callFor(B)).toBeTruthy());
    await act(async () => { callFor(B).resolve(); });
    await waitFor(() => expect(imgOf(two.container).dataset.img).toBe("loaded"));
    two.unmount();
  });
});

describe("an image still on screen when the account changes", () => {
  test("a download in progress during the change is asked for again under the new session", async () => {
    const { container } = render(<StoredImage imageRef={{ path: A }} eager />);
    await waitFor(() => expect(callFor(A)).toBeTruthy());
    act(() => { clearAcademySession(); });                          // account switch while downloading
    await act(async () => { callFor(A).resolve(); });                // the old session's download finishes: discarded
    await waitFor(() => expect(callFor(A, 1)).toBeTruthy());         // asked for again
    await act(async () => { callFor(A, 1).resolve(); });
    await waitFor(() => expect(imgOf(container).dataset.img).toBe("loaded"));
    expect(imgOf(container).getAttribute("src")).toBe(cachedImageUrl(A));
  });

  test("a queued download cancelled by the change is asked for again (it never stays loading)", async () => {
    const paths = [1, 2, 3, 4].map((i) => `academy/lessonThumbs/c/busy${i}.jpg`);
    render(<>{paths.map((p) => <StoredImage key={p} imageRef={{ path: p }} eager />)}</>);   // fill the 4 download slots
    await waitFor(() => expect(st.calls.length).toBe(4));
    const { container } = render(<StoredImage imageRef={{ path: A }} eager />);           // queued behind them
    await flush();
    expect(callFor(A)).toBeUndefined();
    act(() => { clearAcademySession(); });
    for (const p of paths) await act(async () => { callFor(p).resolve(); });             // slots free up
    await waitFor(() => expect(callFor(A)).toBeTruthy());
    await act(async () => { callFor(A).resolve(); });
    await waitFor(() => expect(imgOf(container).dataset.img).toBe("loaded"));
  });
});

describe("an image already showing when the account changes", () => {
  test("drops the revoked URL at once and is asked for again under the new session", async () => {
    const { container } = render(<StoredImage imageRef={{ path: A }} eager />);
    await waitFor(() => expect(callFor(A)).toBeTruthy());
    await act(async () => { callFor(A).resolve(); });
    await waitFor(() => expect(imgOf(container).dataset.img).toBe("loaded"));
    const old = imgOf(container).getAttribute("src");
    act(() => { clearAcademySession(); });                          // sign-out / account switch: every URL revoked
    expect(revoked).toContain(old);
    await waitFor(() => expect(callFor(A, 1)).toBeTruthy());         // re-checked under the new session
    expect(imgOf(container).getAttribute("src")).not.toBe(old);     // never keeps showing the revoked URL
    await act(async () => { callFor(A, 1).resolve(); });
    await waitFor(() => expect(imgOf(container).dataset.img).toBe("loaded"));
    expect(imgOf(container).getAttribute("src")).toBe(cachedImageUrl(A));
    expect(imgOf(container).getAttribute("src")).not.toBe(old);
  });

  test("if the new session may no longer read it, it shows the unavailable state, not the old picture", async () => {
    const { container } = render(<StoredImage imageRef={{ path: A }} eager />);
    await waitFor(() => expect(callFor(A)).toBeTruthy());
    await act(async () => { callFor(A).resolve(); });
    await waitFor(() => expect(imgOf(container).dataset.img).toBe("loaded"));
    const old = imgOf(container).getAttribute("src");
    act(() => { clearAcademySession(); });
    await waitFor(() => expect(callFor(A, 1)).toBeTruthy());
    await act(async () => { callFor(A, 1).reject(Object.assign(new Error("denied"), { code: "storage/unauthorized" })); });
    await waitFor(() => expect(imgOf(container)?.getAttribute("src") || "").not.toBe(old));
  });
});
