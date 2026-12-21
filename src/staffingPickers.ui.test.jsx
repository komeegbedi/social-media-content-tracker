/* The content editor's owner and crew pickers, rendered (synthetic data): a disabled
   account — still "approved" on its profile — is never offered as a new owner or crew
   member, while a task's CURRENT owner stays visible even when that person can no
   longer be chosen (historical assignment is preserved).
   Run: npm run test:ui */
import { test, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";

vi.mock("./firebase", () => ({ auth: {}, db: {}, googleProvider: {}, callFunction: vi.fn() }));
vi.mock("firebase/firestore", async (orig) => ({ ...(await orig()), onSnapshot: () => () => {}, doc: () => ({}), collection: () => ({}), query: (q) => q }));
vi.mock("./push", () => ({ pushState: () => "unsupported", enablePush: vi.fn(), listenForeground: () => () => {}, refreshPushToken: vi.fn() }));

import { TaskEditorOverlay } from "./App.jsx";

const USERS = [
  { id: "mo", name: "Mo Member", status: "approved", skills: ["shoot"], location: ["479"] },
  { id: "dee", name: "Dee Disabled", status: "approved", disabled: true, skills: ["shoot"], location: ["479"] },
  { id: "ada", name: "Ada Admin", role: "admin", skills: ["shoot"], location: ["479"] },
  { id: "aqua", name: "Aqua AdminQA", role: "admin", qa: true },
  { id: "quinn", name: "Quinn QA", status: "approved", qa: true },
  { id: "wes", name: "Wes Away", status: "approved", available: false },
];
const common = { users: USERS, activeTasks: [], prefill: null, defaultReminders: [], onClose: vi.fn(), onSave: vi.fn(), onAuto: vi.fn(), isAdmin: true };
const inRouter = (el) => render(<RouterProvider router={createMemoryRouter([{ path: "*", element: el }], { initialEntries: ["/content?compose=1"] })} />);
const optionsOf = (sel) => [...sel.querySelectorAll("option")].filter((o) => o.value).map((o) => o.textContent);

test("new content: the owner picker offers only active, available production people", () => {
  inRouter(<TaskEditorOverlay {...common} editTask="new" />);
  expect(optionsOf(document.querySelector("#pc-owner"))).toEqual(["Pending: unassigned", "Mo Member", "Ada Admin"]);
});

test("an existing task owned by a now-disabled person still shows that owner, but nobody else disabled", () => {
  const task = { id: "t1", title: "Reel", type: "Reel", status: "Planned", owner: "Dee Disabled", ownerUid: "dee", assigneeUids: ["dee"], support: [], links: {}, activity: [], postDate: "2027-01-10" };
  inRouter(<TaskEditorOverlay {...common} activeTasks={[task]} editTask="t1" editTaskObj={task} />);
  const owner = document.querySelector("#pc-owner");
  expect(optionsOf(owner)).toEqual(["Pending: unassigned", "Dee Disabled", "Mo Member", "Ada Admin"]);
  expect(owner.value).toBe("dee");
});

test("the crew picker never offers a disabled person", () => {
  inRouter(<TaskEditorOverlay {...common} editTask="new" />);
  fireEvent.click(screen.getByRole("button", { name: /Add crew member/ }));
  expect(optionsOf(document.querySelector("#crew-who"))).toEqual(["Mo Member", "Ada Admin"]);
});
