/* Pure navigation-mapping tests (no DOM). Run: node --test src/nav.test.js */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SCREENS, pathForScreen, parseLocation, parseOverlay, migrate, withParams,
  openComposeNew, openComposeEdit, openPanel, closeOverlays, fallbackPath,
  titleFor, hasOverlay, PARAM, notificationDestination, overlayClose, learnPath, learnGuidePath, learnPathwayPath,
  learnCategoryPath, learnBrowsePath, learnManagePath, learnPreviewPath,
} from "./nav.js";

test("every screen has a canonical path and round-trips", () => {
  const paths = SCREENS.map(pathForScreen);
  assert.deepEqual(paths, ["/", "/my-day", "/workflow", "/my-work", "/learn", "/team", "/admin"]);
  for (const s of SCREENS) assert.equal(parseLocation(pathForScreen(s), "").screen, s);
});

test("canonical paths parse to the right screen", () => {
  assert.equal(parseLocation("/", "").screen, "home");
  assert.equal(parseLocation("/my-day", "").screen, "myday");
  assert.equal(parseLocation("/workflow", "").screen, "board");
  assert.equal(parseLocation("/my-work", "").screen, "mine");
  assert.equal(parseLocation("/team", "").screen, "team");
  assert.equal(parseLocation("/admin", "").screen, "admin");
});

test("/home normalises to / via replace-redirect", () => {
  const s = parseLocation("/home", "");
  assert.equal(s.screen, "home");
  assert.equal(s.redirect, "/");
});

test("a trailing slash is tolerated (except root)", () => {
  assert.equal(parseLocation("/team/", "").screen, "team");
  assert.equal(parseLocation("/", "").screen, "home");
});

test("content detail route carries a decoded id", () => {
  const s = parseLocation("/content/abc123", "");
  assert.equal(s.screen, "content");
  assert.equal(s.contentId, "abc123");
  assert.equal(s.redirect, null);
  assert.equal(parseLocation("/content/a%2Fb", "").contentId, "a/b");
});

test("reserved /team/:memberId renders team and falls back to /team (never blank)", () => {
  const s = parseLocation("/team/u-77", "");
  assert.equal(s.screen, "team");        // not "notfound"
  assert.equal(s.memberId, "u-77");
  assert.equal(s.redirect, "/team");     // safe fallback, not a blank member page
});

test("unknown paths recover to / (catch-all)", () => {
  const s = parseLocation("/nope/nope", "");
  assert.equal(s.screen, "notfound");
  assert.equal(s.redirect, "/");
});

test("workflow event filter and admin section come off the query string", () => {
  assert.equal(parseLocation("/workflow", "?event=xmas_2026").event, "xmas_2026");
  assert.equal(parseLocation("/admin", "?section=people").section, "people");
  // Filters are ignored on screens they don't belong to.
  assert.equal(parseLocation("/team", "?event=x").event, null);
});

// The Admin surface is now a React.lazy chunk, but the URL/routing that drives it
// is unchanged — a direct deep link still resolves to the admin screen (which then
// gates the dynamic import behind isAdmin). This protects deep-link navigation
// across the lazy boundary.
test("a direct admin deep link still routes to the admin screen (drives the lazy surface)", () => {
  assert.equal(parseLocation("/admin", "").screen, "admin");
  const deep = parseLocation("/admin", "?section=people&user=u1");
  assert.equal(deep.screen, "admin");
  assert.equal(deep.section, "people");
  assert.equal(deep.user, "u1");
  assert.equal(pathForScreen("admin"), "/admin");     // round-trips → Back/Forward unaffected
});

test("overlays: at most one editor and one panel; editor wins a malformed both", () => {
  assert.deepEqual(parseOverlay("?compose=new").editor, { mode: "new" });
  assert.deepEqual(parseOverlay("?edit=t9").editor, { mode: "edit", id: "t9" });
  assert.equal(parseOverlay("?panel=profile").panel, "profile");
  assert.equal(parseOverlay("?panel=bogus").panel, null);           // unknown panel ignored
  // Both an editor and a panel present → editor wins, panel suppressed.
  const both = parseOverlay("?compose=new&panel=profile");
  assert.deepEqual(both.editor, { mode: "new" });
  assert.equal(both.panel, null);
  assert.equal(hasOverlay(parseOverlay("")), false);
  assert.equal(hasOverlay(parseOverlay("?panel=search")), true);
});

test("legacy ?task= migrates once to /content/:id (replace)", () => {
  assert.deepEqual(migrate("/", "?task=t42"), { pathname: "/content/t42", search: "" });
  // No lingering legacy params in the canonical URL.
  assert.equal(migrate("/", "?task=t42").search, "");
});

test("legacy ?tab= migrates to the canonical path, incl. admin section", () => {
  assert.deepEqual(migrate("/", "?tab=board"), { pathname: "/workflow", search: "" });
  assert.deepEqual(migrate("/", "?tab=myday"), { pathname: "/my-day", search: "" });
  assert.deepEqual(migrate("/", "?tab=admin&sec=people"), { pathname: "/admin", search: "?section=people" });
  assert.deepEqual(migrate("/", "?tab=bogus"), { pathname: "/", search: "" });
});

test("migrate returns null when there is nothing legacy to convert", () => {
  assert.equal(migrate("/workflow", ""), null);
  assert.equal(migrate("/workflow", "?event=x"), null);
  assert.equal(migrate("/", "?panel=profile"), null);
});

test("overlay open helpers are mutually exclusive (one primary at a time)", () => {
  // Opening a panel clears an editor…
  assert.equal(openPanel("?compose=new", "profile"), "?panel=profile");
  // …and opening an editor clears a panel.
  assert.equal(openComposeNew("?panel=notifications"), "?compose=new");
  assert.equal(openComposeEdit("?panel=profile", "t3"), "?edit=t3");
  // Switching panels replaces, never stacks.
  assert.equal(openPanel("?panel=profile", "search"), "?panel=search");
});

test("filters (event/section) survive opening and closing an overlay", () => {
  const s1 = openComposeNew("?event=e1");
  assert.equal(new URLSearchParams(s1).get(PARAM.event), "e1");
  assert.equal(new URLSearchParams(s1).get(PARAM.compose), "new");
  const s2 = closeOverlays(s1);
  assert.equal(s2, "?event=e1");     // overlay gone, filter kept
});

test("withParams is deterministic — same intent, byte-identical string (no dup history)", () => {
  assert.equal(withParams("?panel=profile", { panel: "profile" }), "?panel=profile");
  // Key order is normalised regardless of input order.
  assert.equal(withParams("?section=people&event=e", {}), "?event=e&section=people");
  assert.equal(withParams("", { panel: null }), "");
});

test("closeOverlays on a clean URL is a no-op string (=== current), so Back doesn't loop", () => {
  assert.equal(closeOverlays(""), "");
  assert.equal(closeOverlays("?event=e1"), "?event=e1");
});

test("fallback destinations never risk leaving the app", () => {
  assert.equal(fallbackPath(parseLocation("/content/x", "")), "/workflow");
  assert.equal(fallbackPath(parseLocation("/admin", "?section=people")), "/admin");
  assert.equal(fallbackPath(parseLocation("/team/u1", "")), "/team");
  assert.equal(fallbackPath(parseLocation("/", "")), "/");
});

test("document titles reflect screen and overlay", () => {
  assert.match(titleFor(parseLocation("/team", "")), /^Team ·/);
  assert.match(titleFor(parseLocation("/", "?compose=new")), /^Plan content ·/);
  assert.match(titleFor(parseLocation("/", "?edit=t1")), /^Edit content ·/);
  assert.match(titleFor(parseLocation("/", "?panel=notifications")), /^Notifications ·/);
  assert.match(titleFor(parseLocation("/content/x", ""), "Sunday Reel"), /^Sunday Reel ·/);
});

test("notificationDestination deep-links every type to the exact thing it refers to", () => {
  // Content notifications open the content itself.
  assert.deepEqual(notificationDestination({ type: "assigned", taskId: "t1" }),
    { pathname: "/content/t1", search: "" });
  assert.deepEqual(notificationDestination({ type: "reminder", taskId: "t1" }),
    { pathname: "/content/t1", search: "" });
  assert.deepEqual(notificationDestination({ type: "ready", taskId: "t1" }),
    { pathname: "/content/t1", search: "" });

  // Review request → the content, focused on the QA review panel.
  assert.deepEqual(notificationDestination({ type: "qa", taskId: "t2" }),
    { pathname: "/content/t2", search: "?focus=review" });

  // Changes/mention → the content, focused on Discussion (mention carries the comment).
  assert.deepEqual(notificationDestination({ type: "changes", taskId: "t3" }),
    { pathname: "/content/t3", search: "?focus=comments" });
  assert.deepEqual(notificationDestination({ type: "mention", taskId: "t3", commentId: "c9" }),
    { pathname: "/content/t3", search: "?focus=comments&comment=c9" });

  // Event → the workflow scoped to that occurrence.
  assert.deepEqual(notificationDestination({ type: "reminder", eventOccurrenceId: "xmas_2026" }),
    { pathname: "/workflow", search: "?event=xmas_2026" });

  // Summary → the exact follow-up items, never a dashboard.
  assert.deepEqual(notificationDestination({ type: "leadership", body: "4 overdue · 1 blocked" }),
    { pathname: "/workflow", search: "?filter=attention" });

  // Weekly check-in → My Day; account approved → Home (Home IS the point here).
  assert.deepEqual(notificationDestination({ type: "weeklyTaskCheck" }), { pathname: "/my-day", search: "" });
  assert.deepEqual(notificationDestination({ type: "account_approved" }), { pathname: "/", search: "" });

  // Delivery-health warning → the Admin console (diagnostics), NOT Home.
  assert.deepEqual(notificationDestination({ type: "admin_delivery_health" }), { pathname: "/admin", search: "" });
  // A stale/arbitrary stored `route` on the doc is IGNORED — the type maps the route.
  assert.deepEqual(notificationDestination({ type: "admin_delivery_health", route: "/evil" }), { pathname: "/admin", search: "" });

  // Never crashes; unknown falls back to Home.
  assert.deepEqual(notificationDestination(null), { pathname: "/", search: "" });
  assert.deepEqual(notificationDestination({ type: "mystery" }), { pathname: "/", search: "" });
  // A stored `route` on an UNKNOWN type is not trusted either — still Home.
  assert.deepEqual(notificationDestination({ type: "mystery", route: "/admin" }), { pathname: "/", search: "" });
});

test("a deep-link with focus/comment parses back into the same intent", () => {
  const s = parseLocation("/content/t3", "?focus=comments&comment=c9");
  assert.equal(s.screen, "content");
  assert.equal(s.contentId, "t3");
  assert.equal(s.focus, "comments");
  assert.equal(s.comment, "c9");
  // An unknown focus value is ignored, not trusted.
  assert.equal(parseLocation("/content/t3", "?focus=bogus").focus, null);
  // Workflow attention filter round-trips.
  assert.equal(parseLocation("/workflow", "?filter=attention").filter, "attention");
});

test("deep-link Back fallback is a logical parent, tuned by section focus", () => {
  // A review-request deep link, opened cold, falls back to the awaiting-review list.
  assert.equal(fallbackPath(parseLocation("/content/x", "?focus=review")), "/workflow?filter=review");
  // A plain content deep link → the workflow.
  assert.equal(fallbackPath(parseLocation("/content/x", "")), "/workflow");
  // A comments deep link isn't a workflow filter → generic workflow parent.
  assert.equal(fallbackPath(parseLocation("/content/x", "?focus=comments")), "/workflow");
});

test("overlayClose unwinds to the parent, never re-pushes it (Task↔Edit loop fix)", () => {
  // Editor opened in-session over its task detail → step BACK to the detail.
  assert.deepEqual(overlayClose({ search: "?edit=t1", canGoBack: true }), { type: "back" });
  // Direct entry (no history) → synthesize the parent by stripping the overlay.
  assert.deepEqual(overlayClose({ search: "?edit=t1", canGoBack: false }), { type: "replace", search: "" });
  // A panel over a filtered page keeps the filter when synthesizing the parent.
  assert.deepEqual(overlayClose({ search: "?event=e1&panel=notifications", canGoBack: false }),
    { type: "replace", search: "?event=e1" });
  // Nothing open → never pop a real page by accident.
  assert.deepEqual(overlayClose({ search: "?event=e1", canGoBack: true }), { type: "noop" });
  assert.deepEqual(overlayClose({ search: "", canGoBack: true }), { type: "noop" });
});

test("a pending-approval notification opens Admin → People and highlights the user", () => {
  // The originally-reported bug: this used to route to Workflow. It must go to
  // Admin → People, focused on the exact pending person.
  assert.deepEqual(
    notificationDestination({ type: "account_pending", userId: "u42" }),
    { pathname: "/admin", search: "?section=people&user=u42" });
  // Without a userId it still lands on People (never Workflow).
  assert.deepEqual(
    notificationDestination({ type: "account_pending" }),
    { pathname: "/admin", search: "?section=people" });
  // An explicit adminSection is honoured for future account/permission alerts.
  assert.deepEqual(
    notificationDestination({ type: "leadership", adminSection: "people", userId: "u9" }),
    { pathname: "/admin", search: "?section=people&user=u9" });
  // /admin?section=people&user=... round-trips through the parser.
  const s = parseLocation("/admin", "?section=people&user=u42");
  assert.equal(s.screen, "admin");
  assert.equal(s.section, "people");
  assert.equal(s.user, "u42");
});

test("the leadership DIGEST still routes to the follow-up list, not People", () => {
  // A genuine summary (no user/adminSection) stays on Workflow's attention filter.
  assert.deepEqual(
    notificationDestination({ type: "leadership", body: "4 overdue · 1 blocked" }),
    { pathname: "/workflow", search: "?filter=attention" });
});

/* Profile-menu launcher URL semantics (P0-A). The App wires these exact pure
   transitions: replacePanel(name) = openPanel() swap; dismissPanel() =
   withParams(panel:null). Both must be atomic (one panel) and preserve other
   query params, so no launcher can strand a stale ?panel or drop a filter. */
test("launcher: swapping one panel for another is atomic (profile -> notifications)", () => {
  const next = openPanel("?panel=profile", "notifications");
  const ov = parseOverlay(next);
  assert.equal(ov.panel, "notifications");
  assert.ok(!/panel=profile/.test(next), `stale profile panel remained: ${next}`);
});

test("launcher: dismissPanel drops ONLY the panel and keeps other params", () => {
  // from Admin Content with a profile panel open
  const dropped = withParams("?section=content&panel=profile", { [PARAM.panel]: null });
  const ov = parseOverlay(dropped);
  assert.equal(ov.panel, null, `panel should be gone: ${dropped}`);
  assert.ok(/section=content/.test(dropped), `section filter must survive: ${dropped}`);
});

test("launcher: dismissPanel on a bare profile panel yields no query", () => {
  const dropped = withParams("?panel=profile", { [PARAM.panel]: null });
  assert.equal(parseOverlay(dropped).panel, null);
  assert.ok(!/panel=/.test(dropped), `no panel param should remain: "${dropped}"`);
});

test("launcher: closing a swapped notifications panel returns to the page, not the drawer", () => {
  // notifications sitting on the underlying page (profile was REPLACED, not stacked)
  const action = overlayClose({ search: "?panel=notifications", canGoBack: true });
  // whichever unwind it chooses, it must not resolve back to a profile panel
  const resultSearch = action.type === "back" ? "" : action.search;
  assert.ok(!/panel=profile/.test(resultSearch || ""), "must not resurrect the profile panel");
});

test("launcher: Settings from Notifications drops the panel, keeps pathname+params", () => {
  // /team?panel=notifications → open Settings (local) → dismissPanel()
  const dropped = withParams("?panel=notifications&section=content", { [PARAM.panel]: null });
  assert.equal(parseOverlay(dropped).panel, null, `notifications panel must be gone: ${dropped}`);
  assert.ok(/section=content/.test(dropped), "unrelated params preserved");
  assert.ok(!/panel=notifications/.test(dropped), "no stale notifications panel");
});

/* ---- IFC Creative Academy (Learn) routes ---- */
test("learn routes: catalogue, course, lesson; malformed ids fall back to /learn", () => {
  assert.equal(parseLocation("/learn", "").screen, "learn");
  const c = parseLocation("/learn/course/abc_123", "");
  assert.equal(c.screen, "learn"); assert.equal(c.courseId, "abc_123"); assert.equal(c.lessonId, null); assert.equal(c.redirect, null);
  const l = parseLocation("/learn/course/abc/lesson/l-9", "");
  assert.equal(l.screen, "learn"); assert.equal(l.courseId, "abc"); assert.equal(l.lessonId, "l-9");
  assert.equal(parseLocation("/learn/course/", "").redirect, "/learn");
  assert.equal(parseLocation("/learn/whatever", "").redirect, "/learn");
  assert.equal(parseLocation("/learn/course/a%2Fb", "").redirect, "/learn", "encoded slash is not an id");
  assert.equal(learnPath(), "/learn");
  assert.equal(learnPath("c1"), "/learn/course/c1");
  assert.equal(learnPath("c1", "l2"), "/learn/course/c1/lesson/l2");
});

test("learn Back fallbacks walk lesson → course → catalogue; titles say Learn", () => {
  assert.equal(fallbackPath(parseLocation("/learn/course/c1/lesson/l2", "")), "/learn/course/c1");
  assert.equal(fallbackPath(parseLocation("/learn/course/c1", "")), "/learn");
  assert.match(titleFor(parseLocation("/learn", "")), /^Creative Academy ·/);
  assert.match(titleFor(parseLocation("/learn/course/c1", ""), "Lighting"), /^Lighting · Learn ·/);
  assert.match(titleFor(parseLocation("/learn/course/c1/lesson/l1", "")), /^Lesson · Learn ·/);
});

test("learn routes: quick guides and learning paths are deep-linkable; existing course/lesson URLs unchanged", () => {
  const g = parseLocation("/learn/guide/g-1", "");
  assert.equal(g.screen, "learn"); assert.equal(g.guideId, "g-1"); assert.equal(g.courseId, null); assert.equal(g.redirect, null);
  const p = parseLocation("/learn/path/p_2", "");
  assert.equal(p.screen, "learn"); assert.equal(p.pathId, "p_2"); assert.equal(p.guideId, null);
  assert.equal(parseLocation("/learn/guide/", "").redirect, "/learn");
  assert.equal(learnGuidePath("g1"), "/learn/guide/g1");
  assert.equal(learnPathwayPath("p1"), "/learn/path/p1");
  assert.equal(learnPath("c1", "l2"), "/learn/course/c1/lesson/l2");
  assert.equal(fallbackPath(parseLocation("/learn/guide/g1", "")), "/learn");
  assert.equal(fallbackPath(parseLocation("/learn/path/p1", "")), "/learn");
  assert.match(titleFor(parseLocation("/learn/guide/g1", "")), /^Tips & resources · Learn ·/);
  assert.match(titleFor(parseLocation("/learn/path/p1", ""), "Short-Form Content"), /^Short-Form Content · Learn ·/);
});

test("learn routes: category pages and the browse listing are deep-linkable; legacy category ids parse (page redirects)", () => {
  const c = parseLocation("/learn/category/filmmaking", "");
  assert.equal(c.screen, "learn"); assert.equal(c.categoryId, "filmmaking"); assert.equal(c.redirect, null);
  assert.equal(parseLocation("/learn/category/videography", "").categoryId, "videography", "legacy id is parsed; the page replaces it with the canonical one");
  assert.equal(parseLocation("/learn/category/Not_Valid", "").redirect, "/learn");
  const b = parseLocation("/learn/browse", "?format=path&category=photography&sort=recent&q=light");
  assert.deepEqual(b.browse, { format: "path", category: "photography", topic: "", sort: "recent", q: "light", view: "" });
  assert.deepEqual(parseLocation("/learn/browse", "").browse, { format: "", category: "", topic: "", sort: "", q: "", view: "" });
  assert.equal(learnCategoryPath("filmmaking"), "/learn/category/filmmaking");
  assert.equal(learnBrowsePath({ sort: "recent" }), "/learn/browse?sort=recent");
  assert.equal(learnBrowsePath({}), "/learn/browse");
  assert.equal(learnBrowsePath({ q: "a b", format: "guide" }), "/learn/browse?format=guide&q=a+b");
  assert.equal(fallbackPath(parseLocation("/learn/category/filmmaking", "")), "/learn");
  assert.equal(fallbackPath(parseLocation("/learn/browse", "")), "/learn");
  assert.match(titleFor(parseLocation("/learn/category/filmmaking", ""), "Filmmaking"), /^Filmmaking · Learn ·/);
  assert.match(titleFor(parseLocation("/learn/browse", "")), /^Browse · Learn ·/);
  // round 6: the categories row's View all lists every category
  assert.equal(learnBrowsePath({ view: "categories" }), "/learn/browse?view=categories");
  assert.equal(parseLocation("/learn/browse", "?view=categories").browse.view, "categories");
  assert.equal(parseLocation("/learn/browse", "?view=bogus").browse.view, "");
  assert.match(titleFor(parseLocation("/learn/browse", "?view=categories")), /^All categories · Learn ·/);
  // existing routes untouched
  assert.equal(parseLocation("/learn/course/c1/lesson/l1", "").lessonId, "l1");
  assert.equal(parseLocation("/learn/guide/g1", "").guideId, "g1");
  assert.equal(parseLocation("/learn/path/p1", "").pathId, "p1");
});

test("learn routes v4: topic filter by stable id, and the editor manage page", () => {
  assert.equal(parseLocation("/learn/browse", "?topic=colour-grading").browse.topic, "colour-grading");
  assert.equal(learnBrowsePath({ topic: "colour-grading" }), "/learn/browse?topic=colour-grading");
  const m = parseLocation("/learn/manage", "");
  assert.equal(m.screen, "learn"); assert.deepEqual(m.manage, { view: "home" }); assert.equal(m.redirect, null);
  assert.equal(fallbackPath(m), "/learn");
  assert.match(titleFor(m), /^Manage · Academy workspace ·/);
  assert.equal(parseLocation("/learn", "").manage, null);
});

test("workspace + preview routes: deep-linkable, back-safe, and the existing learner routes are untouched", () => {
  assert.deepEqual(parseLocation("/learn/manage/category/new", "").manage, { view: "category", id: "new", item: "", category: "", focus: "", path: "" });
  assert.deepEqual(parseLocation("/learn/manage/category/filmmaking", "").manage, { view: "category", id: "filmmaking", item: "", category: "", focus: "", path: "" });
  assert.deepEqual(parseLocation("/learn/manage/course/new", "?category=photography").manage, { view: "course", id: "new", item: "", category: "photography", focus: "", path: "" });
  assert.deepEqual(parseLocation("/learn/manage/course/c1", "?item=l2").manage, { view: "course", id: "c1", item: "l2", category: "", focus: "", path: "" });
  assert.deepEqual(parseLocation("/learn/manage/more", "").manage, { view: "more" });
  assert.equal(parseLocation("/learn/manage/bogus/x", "").redirect, "/learn/manage");
  assert.equal(learnManagePath({ view: "course", id: "c1", item: "details" }), "/learn/manage/course/c1?item=details");
  assert.equal(learnManagePath({ view: "course", category: "photography" }), "/learn/manage/course/new?category=photography");
  assert.equal(learnManagePath({ view: "category", id: "new" }), "/learn/manage/category/new");
  assert.equal(learnManagePath(), "/learn/manage");
  const pv = parseLocation("/learn/preview/course/c1/lesson/l2", "");
  assert.deepEqual([pv.screen, pv.preview, pv.courseId, pv.lessonId], ["learn", true, "c1", "l2"]);
  assert.equal(learnPreviewPath("c1"), "/learn/preview/course/c1");
  assert.equal(fallbackPath(pv), "/learn/manage/course/c1");
  assert.equal(fallbackPath(parseLocation("/learn/manage/course/c1", "")), "/learn/manage");
  assert.equal(parseLocation("/learn/course/c1/lesson/l2", "").preview, false);
});

test("the retired Admin → Academy page redirects (replace) to the Academy workspace; other admin sections are untouched", () => {
  const r = parseLocation("/admin", "?section=academy");
  assert.equal(r.redirect, "/learn/manage");
  assert.equal(r.screen, "learn");
  // the redirect target itself doesn't redirect again (no loop)
  assert.equal(parseLocation("/learn/manage", "").redirect, null);
  assert.equal(parseLocation("/admin", "?section=people").redirect, null);
  assert.equal(parseLocation("/admin", "?section=people").section, "people");
});

test("learning-path context: ?path= on course/lesson URLs is parsed, kept by panels/overlays, and absent on direct links", async () => {
  const { learnPath, withParams, PARAM } = await import("./nav.js");
  assert.equal(learnPath("c1", "l1", { path: "p 1" }), "/learn/course/c1/lesson/l1?path=p%201");
  assert.equal(learnPath("c1", null, { path: "p1" }), "/learn/course/c1?path=p1");
  assert.equal(learnPath("c1", "l1"), "/learn/course/c1/lesson/l1", "direct links unchanged");
  assert.equal(parseLocation("/learn/course/c1/lesson/l1", "?path=p1").pathCtx, "p1");
  assert.equal(parseLocation("/learn/course/c1", "?path=p1").pathCtx, "p1");
  assert.equal(parseLocation("/learn/course/c1/lesson/l1", "").pathCtx, null, "direct visit");
  assert.equal(parseLocation("/learn/course/c1/lesson/l1", "").courseId, "c1");
  // opening a panel (e.g. profile) on a lesson keeps the path context
  assert.equal(withParams("?path=p1", { [PARAM.panel]: "profile" }), "?path=p1&panel=profile");
});

test("v6.6: old course/lesson EDITING links land in the workspace editor with the same course + lesson (replace)", async () => {
  const { parseLocation: parse } = await import("./nav.js");
  const to = (u) => { const [p, q = ""] = u.split("?"); return parse(p, q ? `?${q}` : "").redirect || null; };
  assert.equal(to("/learn/manage/course/c1/lesson/l2"), "/learn/manage/course/c1?item=l2");
  assert.equal(to("/learn/manage/course/c1/l2"), "/learn/manage/course/c1?item=l2");
  assert.equal(to("/learn/manage/course/c1/edit"), "/learn/manage/course/c1");
  assert.equal(to("/learn/manage/category/photo/course/c1/lessons/l2"), "/learn/manage/course/c1?item=l2");
  assert.equal(to("/learn/manage?course=c1&lesson=l2"), "/learn/manage/course/c1?item=l2");
  assert.equal(to("/learn/manage?category=photo"), "/learn/manage/category/photo");
  assert.equal(to("/learn/course/c1/edit"), "/learn/manage/course/c1");
  assert.equal(to("/learn/course/c1/lesson/l2/edit"), "/learn/manage/course/c1?item=l2");
  assert.equal(to("/learn/course/c1/lesson/l2?edit=1"), "/learn/manage/course/c1?item=l2");
  assert.equal(to("/admin?section=academy&course=c1&lesson=l2"), "/learn/manage/course/c1?item=l2");
  assert.equal(to("/admin?section=academy"), "/learn/manage");
  assert.equal(to("/learn/manage/course/bad!id/x"), "/learn/manage", "invalid ids fall back safely");
  // the supported routes are untouched
  assert.equal(to("/learn/manage/course/c1?item=l2"), null);
  assert.equal(to("/learn/course/c1/lesson/l2?path=p1"), null);
  assert.equal(to("/learn/course/c1"), null);
});

test("category pages accept workspace-created ids with digits (the 'Testing 123' bug)", () => {
  // created in the workspace as slug + random suffix: digits are normal
  for (const id of ["test-loy4", "testing-123-k3x9", "photography", "a1"]) {
    const r = parseLocation(`/learn/category/${id}`, "");
    assert.equal(r.categoryId, id, id);
    assert.equal(r.redirect, null, `${id} must not bounce back to /learn`);
  }
  // malformed ids still fall back; unknown-but-well-formed ids reach the page (which says "not available")
  assert.equal(parseLocation("/learn/category/bad id!", "").redirect, "/learn");
  assert.equal(parseLocation("/learn/category/no-such-category", "").categoryId, "no-such-category");
  assert.equal(learnCategoryPath("test-loy4"), "/learn/category/test-loy4");
});

test("workspace links can ask to focus a course-details field (validated)", () => {
  assert.equal(learnManagePath({ view: "course", id: "c1", item: "details", focus: "prior" }), "/learn/manage/course/c1?item=details&focus=prior");
  assert.equal(learnManagePath({ view: "course", id: "c1", focus: "nonsense" }), "/learn/manage/course/c1");
  assert.equal(parseLocation("/learn/manage/course/c1", "?item=details&focus=cover").manage.focus, "cover");
  assert.equal(parseLocation("/learn/manage/course/c1", "?focus=<script>").manage.focus, "");
});

test("category preview route: editors' learner-view preview of a category (hidden or visible)", async () => {
  const { learnPreviewCategoryPath } = await import("./nav.js");
  assert.equal(learnPreviewCategoryPath("test-loy4"), "/learn/preview/category/test-loy4");
  const r = parseLocation("/learn/preview/category/test-loy4", "");
  assert.equal(r.preview, true); assert.equal(r.categoryId, "test-loy4"); assert.equal(r.courseId, null); assert.equal(r.redirect, null);
  assert.equal(parseLocation("/learn/preview/category/Bad_Id", "").redirect, "/learn");
});

test("v6.11 Tips & resources routes: workspace, draft preview (path kept), old edit links redirect", async () => {
  const { learnPreviewGuidePath } = await import("./nav.js");
  assert.deepEqual(parseLocation("/learn/manage/guide/g1", "?path=p1").manage, { view: "guide", id: "g1", item: "", category: "", focus: "", path: "p1" });
  assert.equal(parseLocation("/learn/manage/guide/new", "?category=photo").manage.category, "photo");
  assert.equal(learnManagePath({ view: "guide", id: "g1", path: "p1" }), "/learn/manage/guide/g1?path=p1");
  const pv = parseLocation("/learn/preview/guide/g1", "?path=p1");
  assert.equal(pv.preview, true); assert.equal(pv.guideId, "g1"); assert.equal(pv.pathCtx, "p1");
  assert.equal(learnPreviewGuidePath("g1", { path: "p1" }), "/learn/preview/guide/g1?path=p1");
  for (const [from, q, to] of [["/learn/guide/g1/edit", "", "/learn/manage/guide/g1"], ["/learn/guide/g1", "?edit=1&path=p1", "/learn/manage/guide/g1?path=p1"], ["/learn/manage/guides/g1/edit", "", "/learn/manage/guide/g1"], ["/learn/manage", "?guide=g1", "/learn/manage/guide/g1"]])
    assert.equal(parseLocation(from, q).redirect, to, from + q);
  assert.equal(parseLocation("/learn/guide/g1", "").redirect, null, "the learner page itself is unchanged");
});

test("the account menu is the profile panel: one panel at a time; other params (?path=) kept; no separate 'menu' panel", () => {
  const n = parseLocation("/learn/course/c1", "?path=p1&panel=profile");
  assert.equal(n.overlay.panel, "profile");
  assert.equal(n.screen, "learn");
  assert.equal(n.pathCtx, "p1");
  const q = openPanel("?path=p1&panel=profile", "search");
  assert.match(q, /panel=search/); assert.match(q, /path=p1/); assert.doesNotMatch(q, /panel=profile/);
  assert.equal(parseLocation("/home", "?panel=menu").overlay.panel, null);
});

// KB-02: closing the task drawer is recognised from the path it leaves.
test("drawerTaskId: the task id of a drawer path, null for anything else", async () => {
  const { drawerTaskId, parseLocation } = await import("./nav.js");
  assert.equal(drawerTaskId("/content/abc123"), "abc123");
  assert.equal(drawerTaskId("/content/abc123/"), "abc123");
  assert.equal(drawerTaskId("/content/a%20b"), "a b");
  assert.equal(drawerTaskId("/content/%E0%A4%A"), "%E0%A4%A", "a malformed escape doesn't throw");
  for (const p of ["/", "/workflow", "/content", "/content/", "/content/a/b", "/learn/course/x", "", null, undefined]) assert.equal(drawerTaskId(p), null, String(p));
  // agrees with the router's own reading of the same paths
  for (const id of ["t1", "AJWc3AlgoC5gQVl86H7J"]) assert.equal(drawerTaskId(`/content/${id}`), parseLocation(`/content/${id}`, "").contentId);
});
