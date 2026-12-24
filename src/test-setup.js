import "@testing-library/jest-dom/vitest";
import { afterEach, vi } from "vitest";
import { cleanup } from "@testing-library/react";

// jsdom doesn't implement window.scrollTo — the scroll-lock code (Portal) calls it
// on close, which otherwise prints "Error: Not implemented: window.scrollTo" to
// stderr. Stub it so test output stays clean (behaviour is asserted via inert/lock).
if (!window.scrollTo || !vi.isMockFunction(window.scrollTo)) {
  window.scrollTo = vi.fn();
}

// Unmount and reset the DOM between tests.
afterEach(() => cleanup());

// No UI test may reach a real server. Requests to anything but loopback are refused
// (a test that needs a response stubs fetch itself). Together with the synthetic
// config in vitest.config.js this keeps tests off production whatever the shell or
// .env contains.
const isLoopback = (url) => {
  try { const u = new URL(String(url), "http://localhost/"); return ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname); }
  catch { return false; }
};
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = typeof input === "string" ? input : input?.url;
  if (!isLoopback(url)) return Promise.reject(new TypeError(`Network access is disabled in UI tests: ${url}`));
  return realFetch ? realFetch(input, init) : Promise.reject(new TypeError("fetch unavailable"));
};
if (typeof XMLHttpRequest !== "undefined") {
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    if (!isLoopback(url)) throw new TypeError(`Network access is disabled in UI tests: ${url}`);
    return open.call(this, method, url, ...rest);
  };
}
