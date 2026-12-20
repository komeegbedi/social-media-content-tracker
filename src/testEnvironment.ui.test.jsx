/* The UI test environment is synthetic: whatever .env or shell variables exist, tests
   see a demo-* project on a closed loopback "emulator", and the network is refused.
   Run: npm run test:ui */
import { test, expect } from "vitest";

test("tests use the synthetic demo config, never a real project", () => {
  expect(import.meta.env.VITE_FIREBASE_PROJECT_ID).toBe("demo-ui-test");
  expect(import.meta.env.VITE_FIREBASE_API_KEY).toBe("test-api-key-not-real");
  expect(import.meta.env.VITE_USE_EMULATOR).toBe("true");
  expect(import.meta.env.VITE_EMULATOR_HOST).toBe("127.0.0.1");
  expect(import.meta.env.VITE_FIREBASE_APPCHECK_KEY).toBe("");
});

test("requests to anything but loopback are refused", async () => {
  await expect(fetch("https://firestore.googleapis.com/v1/projects/x")).rejects.toThrow(/Network access is disabled/);
  const xhr = new XMLHttpRequest();
  expect(() => xhr.open("GET", "https://www.googleapis.com/")).toThrow(/Network access is disabled/);
});

test("the real Firebase module starts against the loopback emulator with the demo project", async () => {
  const fb = await import("./firebase.js");
  await fb.firebaseReady;
  expect(fb.app.options.projectId).toBe("demo-ui-test");
  expect(fb.db).toBeTruthy();
});
