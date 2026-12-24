/* The sign-in screen's failure messages, rendered (synthetic data; Firebase Auth is a
   fake). REG-13: an account whose sign-in was turned off (blocked applicant, removed
   member) is told it can't sign in, in words that give nothing away — the same words
   as a wrong password, so an email address never reveals a blocked account — and the
   message is announced.
   Run: npm run test:ui */
import { test, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

const authFake = vi.hoisted(() => ({ signIn: null }));
vi.mock("./firebase", () => ({ auth: {}, db: {}, googleProvider: {}, callFunction: vi.fn() }));
vi.mock("firebase/auth", async (orig) => ({ ...(await orig()), signInWithEmailAndPassword: (...a) => authFake.signIn(...a) }));
vi.mock("./push", () => ({ pushState: () => "unsupported", enablePush: vi.fn(), listenForeground: () => () => {}, refreshPushToken: vi.fn() }));

import { Login } from "./App.jsx";

const fail = (code) => async () => { throw Object.assign(new Error(`Firebase: Error (${code}).`), { code }); };
beforeEach(() => { authFake.signIn = vi.fn(fail("auth/user-disabled")); });
const signIn = () => {
  fireEvent.change(document.querySelector("#login-email"), { target: { value: "dee@example.test" } });
  fireEvent.change(document.querySelector("#login-password"), { target: { value: "synthetic-password" } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in", exact: true }));
};

test("a disabled account: an understandable message that doesn't say why or name the account, announced as an alert", async () => {
  render(<Login />);
  signIn();
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe("Email or password isn't right, or this account can't sign in. Check your details and try again, or contact your creative team lead.");
  expect(alert.textContent).not.toMatch(/dee@example\.test|block|remov|reject|disabl|Something went wrong/i);
  expect(authFake.signIn).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Sign in", exact: true })).not.toBeDisabled();   // can try again
});

test("a wrong password and an unknown email get exactly the same words as a disabled account", async () => {
  render(<Login />);
  signIn();
  const disabled = (await screen.findByRole("alert")).textContent;
  for (const code of ["auth/invalid-credential", "auth/user-not-found"]) {
    authFake.signIn = vi.fn(fail(code));
    signIn();
    await vi.waitFor(() => expect(authFake.signIn).toHaveBeenCalledTimes(1));
    expect((await screen.findByRole("alert")).textContent).toBe(disabled);
  }
});
