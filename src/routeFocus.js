/* Where keyboard focus goes after a page navigation (a pathname change).

   A genuine page navigation moves focus to the main region, so keyboard and
   screen-reader focus is never stranded on a link in the page just left. Closing
   the task drawer (/content/:id → the page behind it) is different: the drawer's
   Portal has already put focus back on what opened it, and that must win. If that
   element is gone (the list re-rendered, the task moved), the task's own card is
   the next best place, then the main region. */
import { drawerTaskId } from "./nav.js";

const usable = (doc, el) => !!el && el !== doc.body && doc.contains(el) && !el.closest("[inert]");

export function focusAfterRouteChange(prevPath, { stayPut = false, main = null, doc = document } = {}) {
  if (stayPut) return;
  const taskId = drawerTaskId(prevPath);
  if (taskId !== null) {
    if (usable(doc, doc.activeElement)) return;        // restored by the drawer's Portal
    const card = [...doc.querySelectorAll("[data-task-id]")].find((el) => el.getAttribute("data-task-id") === taskId);
    if (usable(doc, card)) { card.focus({ preventScroll: true }); return; }
  }
  main?.focus({ preventScroll: true });
}
