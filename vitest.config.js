import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

/* Component/interaction tests (React Testing Library + jsdom).
   Kept separate from the node --test suite: only *.ui.test.jsx files run here,
   so the two runners never trip over each other.

   Test configuration is SYNTHETIC and self-contained:
   • `envDir` points at a folder that holds no .env files, so a developer's real
     .env (the production web config) is never loaded into tests;
   • `test.env` gives a demo-* project and points the SDK at the "emulator" on a
     closed loopback port, so nothing a test constructs can reach a real server;
   • src/test-setup.js also refuses non-loopback network requests outright.
   The production build's config check (vite.config.js) is unaffected. */
export const TEST_ENV = {
  VITE_FIREBASE_API_KEY: "test-api-key-not-real",
  VITE_FIREBASE_AUTH_DOMAIN: "demo-ui-test.invalid",
  VITE_FIREBASE_PROJECT_ID: "demo-ui-test",
  VITE_FIREBASE_STORAGE_BUCKET: "demo-ui-test.invalid",
  VITE_FIREBASE_MESSAGING_SENDER_ID: "000000000000",
  VITE_FIREBASE_APP_ID: "1:000000000000:web:0000000000000000",
  VITE_FIREBASE_APPCHECK_KEY: "",
  VITE_FIREBASE_APPCHECK_DEBUG: "false",
  VITE_FIREBASE_VAPID_KEY: "",
  VITE_USE_EMULATOR: "true",
  VITE_EMULATOR_HOST: "127.0.0.1",
  VITE_EMULATOR_AUTH_PORT: "1",
  VITE_EMULATOR_FIRESTORE_PORT: "1",
  VITE_EMULATOR_FUNCTIONS_PORT: "1",
  VITE_EMULATOR_STORAGE_PORT: "1",
};

export default defineConfig({
  plugins: [react()],
  envDir: "./src/test-support/no-env-files",
  test: {
    environment: "jsdom",
    globals: true,
    include: ["src/**/*.ui.test.jsx"],
    setupFiles: ["./src/test-setup.js"],
    env: TEST_ENV,
  },
});
