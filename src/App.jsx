/* IFC Creatives Board — the digital home of the IFC Creative Team.
   (Internal note: powered by StudioBoard architecture.) */
import React, { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback, useContext, createContext, Suspense } from "react";
import { createPortal } from "react-dom";
import {
  onAuthStateChanged, signOut,
  createUserWithEmailAndPassword, signInWithEmailAndPassword,
  signInWithPopup, updateProfile, sendPasswordResetEmail,
} from "firebase/auth";
import {
  collection, doc, getDoc, getDocs, setDoc, updateDoc, addDoc, onSnapshot, serverTimestamp, runTransaction, deleteField,
} from "firebase/firestore";
import { auth, db, googleProvider, callFunction } from "./firebase";
import {
  STAGES, statusClass, roleLabel, initials, emailFor, formatContentTitle,
  fmt, daysTo, autoAssign, computeCapacity,
  isDeleted, visibleTasks, trashedTasks, canRestoreTask, taskDeletionSummary,
  parseCSV, rowToTask, sheetCsvUrl,
  PRIORITIES, priorityClass, attentionItems, matchUser, reconcileNames, matchTier,
  PHASES, statusPhase, nextStep, workflowAction,
  LINK_FIELDS, requiredLinkKeys, missingLinks, QA_STATUSES,
  activityEntry, activityLabel, isApprovalEvent,
  TYPES, typeClass, qaQueue, reviewMetrics, reviewQueue, reviewTiming, postQueue, pendingMatches, applyAssignment,
  approveGate, canMakeReviewDecision, canAdminOverride, latestChangeRequest,
  personalWins, teamWins, dashboardMetrics, searchTasks, searchPeople,
  monthlyWins, recentWins, contributorWins,
  BOARD_SORTS, BOARD_FILTERS, sortTasks, groupByStatus, applyBoardFilter,
  myWorkSections,
  adminHealth, adminNeedsAttention, adminReadyToMove, recentActivity,
  taskProblem, ADMIN_FILTERS, applyAdminFilter,
  DEPARTMENTS, roleChips, userActiveTasks, PEOPLE_FILTERS, applyPeopleFilter, groupPeople,
  crewRoleLabel, pendingCrewLabel, CREW_ROLES, occurrenceContentCount, occurrenceTasks,
  DEFAULT_REMINDERS, REMINDER_CHANNELS, REMINDER_RECIPIENTS, MAX_REMINDERS, isValidEmail,
  isValidUrl, userDepartments, isAvailable, soloCrewFor, soloCrewVerb, loadSummary, crewReason, sameCrew, dateIssues, todayStr, isShootType,
  personLoad, responsibilityTier, staleFlags, orderedCrew,
  isApproved, isQA, isProductionMember, isAssignable, QA_DEPARTMENT,
  mergeComments, mentionableUsers, mentionSegments, tokenSegments, taskAssigneeUids,
  withAssigneeUids, computeAssigneeUids, isTaskAssignee, canAdvanceProduction,
} from "./data";
import { upcomingEvents, searchEvents, isoDate, seriesFromDoc, seriesCadenceLabel, nextOccurrences } from "./events";
import { planTransition, workflowCapability, retryTransitionOnce } from "./workflowTransition";
import { editorSnapshot, planTaskEdit, acceptTheirs, EDITOR_FIELD_LABELS } from "./taskEdit.js";
import { userForm, userPayload, planUserSave, userSaveErrorText } from "./userEdit.js";
import { accessScreenFor, reapplyState, registrationErrorText, makeRegistrationActions, applicationRoundOf } from "./registration.js";
import { initFieldState, reconcileFieldState, editField, planFieldSave, settleFieldSave, saveConfirmed, hasUnsavedFieldEdits, pendingLinkEdits, linkView,
  markLinksSaved, classifySaveError, SAVE_ERROR_TEXT, LINK_KEYS } from "./taskFieldSave.js";
import { useNotifications, NOTIF_META, NOTIF_FALLBACK, PREF_TYPES, NOTIF_SECTIONS, effectivePrefs, timeAgo } from "./notifications";
import { NOTIF_PRIMARY, NOTIF_MORE, filterNotifications } from "./notifFilters";
import { useSaveFlow } from "./useSaveFlow";
import { EmailUsage } from "./EmailUsage";
import { applicableNotifTypes, requiredNotices } from "./notificationPolicy";
import { pushState, enablePush, listenForeground, refreshPushToken } from "./push";
import { RELEASES, LATEST_RELEASE } from "./releases";
import {
  HomeIcon, ClockIcon, ViewColumnsIcon, ClipboardDocumentListIcon, ClipboardDocumentCheckIcon, UserGroupIcon,
  Cog6ToothIcon, BellIcon, MagnifyingGlassIcon, XMarkIcon, ChevronRightIcon,
  EllipsisHorizontalIcon, ExclamationTriangleIcon, SunIcon, MoonIcon, FunnelIcon,
  BoltIcon, PlusIcon, ArrowUpTrayIcon, CalendarDaysIcon, LightBulbIcon, IdentificationIcon, SparklesIcon, EyeIcon, EyeSlashIcon,
  ChatBubbleLeftRightIcon, BellAlertIcon, ArrowRightStartOnRectangleIcon, CheckCircleIcon, ChevronDownIcon,
  InformationCircleIcon, ClipboardIcon, ArrowTopRightOnSquareIcon, CheckIcon, ClipboardDocumentIcon,
  ComputerDesktopIcon, DocumentTextIcon, SignalSlashIcon, TrophyIcon, CheckBadgeIcon,
  TrashIcon, ArrowUturnLeftIcon, LockClosedIcon, AcademicCapIcon,
} from "@heroicons/react/24/outline";
import { setView, reportIssue, logIssue, submitFeatureRequest } from "./logging";
import { getThemePref, setThemePref, resolvedTheme, subscribeTheme } from "./theme";
import { useNav, useScrollRestoration, useDirtyNavGuard } from "./navHooks.js";
import RevisionComposer from "./RevisionComposer.jsx";
import MentionComposer from "./MentionComposer.jsx";
import AdminOverrideDialog from "./AdminOverrideDialog.jsx";
import ScreenFallback from "./ScreenFallback.jsx";
import { guardedImport, classifyLoadFailure, isAppUpdateError, installPreloadListener, noteStartup, STALE_MESSAGE, OFFLINE_MESSAGE, UNREACHABLE_MESSAGE } from "./appUpdate.js";
import { UpdateBanner, SaveAndReloadButton, retryableLazy, retryLazies } from "./appUpdateUi.jsx";
import { SaveBanner } from "./saveBanner.jsx";
import { BusyButton } from "./loading.jsx";
import { classifyExisting } from "./importPlan.js";
import { formatEventDate, formatDueDate, formatRelativeTime, formatRelativeShort, formatDateTime, formatReminderDateTime, formatRelativeDays, enCount } from "./dateFormat.js";
import { AppMenu } from "./AppMenu.jsx";
import { clearAcademySession } from "./academyCache.js";
import { Toggle, Switch, PasswordField } from "./controls.jsx";
export { Toggle } from "./controls.jsx";   // re-export so AdminScreen keeps importing it from here
import { migrate, titleFor, hasOverlay, openComposeNew, withParams, PARAM, notificationDestination } from "./nav.js";

/* The admin dashboard is a lazy-loaded chunk (React.lazy). It's only rendered for
   an admin who opens the Admin tab, so non-admins never download it. */
const Admin = retryableLazy(() => guardedImport("AdminScreen", () => import("./AdminScreen.jsx")));
// IFC Creative Academy ("Learn") — its own chunk: player, quiz, discussion and
// the course editor only download when someone opens Learn.
const loadAcademy = () => import("./Academy.jsx");
const Academy = retryableLazy(() => guardedImport("Academy", loadAcademy));
// stale-release recovery: forget a finished update reload; classify failed preloads
installPreloadListener();
noteStartup();
/* Fetch the Learn code ahead of the first visit (idle time after the shell has
   loaded, or the moment someone points at / touches Learn). Code only: no
   Academy data is read until Learn actually opens. */
let academyPrefetched = false;
const prefetchAcademy = () => { if (academyPrefetched) return; academyPrefetched = true; loadAcademy().catch(() => { academyPrefetched = false; }); };

/* Sign out AND reset the URL to a canonical route first, so a transient overlay
   in the query (?panel=profile|notifications|search, an open editor, a filter)
   can never survive the session and reopen for whoever signs in next. Every
   sign-out path routes through here. replaceState is enough: the authenticated
   shell unmounts on sign-out and re-reads window.location when it remounts. */
/* One attention-count badge for the header (round 7): the bell's unread count
   and the avatar's accounts-awaiting-approval count share position, size, type,
   ring and the 9+ cap. The meaning lives in each control's accessible name;
   the badge itself is decorative. Zero → no badge. */
function HeaderBadge({ count }) {
  if (!(count > 0)) return null;
  return <span className="sb-belldot sb-hbadge" aria-hidden="true">{count > 9 ? "9+" : count}</span>;
}

function signOutClean() {
  resetUrlToCanonical();
  // Internal, potentially shared-device workspace: don't leave one person's
  // search history for whoever signs in next.
  try { localStorage.removeItem("sb-search-recents"); } catch { /* ignore */ }
  return signOut(auth);
}

/* Fallback shown while a lazy screen chunk streams in. Sized to the content area
   (no full-page flash, no layout shift). */
// ScreenFallback (lazy-screen loading state) lives in its own module so its
// centering is reusable CSS and unit-testable — imported at the top of this file.

/* Catches a failed lazy chunk load and says WHY: a newer release (only a
   reload can help — offered after saving any open editor), offline, or a
   blocked/dropped request (Try again really re-imports: retryLazies). */
class ChunkBoundary extends React.Component {
  constructor(props) { super(props); this.state = { err: false, kind: null }; }
  static getDerivedStateFromError() { return { err: true }; }
  componentDidCatch(e) {
    try { logIssue({ kind: "error", action: `chunk load failed: ${this.props.label || ""}`, code: e?.code || "", message: String((e?.cause && e.cause.message) || (e && e.message) || e).slice(0, 300) }); } catch {}
    const known = isAppUpdateError(e) ? e.code.slice(4) : null;
    if (known) this.setState({ kind: known });
    else classifyLoadFailure(e).then((k) => this.setState({ kind: k === "other" ? "unreachable" : k })).catch(() => this.setState({ kind: "unreachable" }));
  }
  render() {
    if (!this.state.err) return this.props.children;
    const k = this.state.kind;
    return (
      <div className="sb-empty" style={{ padding: 24, textAlign: "center" }} role="alert">
        <p style={{ marginBottom: 12 }}>{k === "stale" ? STALE_MESSAGE : k === "offline" ? OFFLINE_MESSAGE : k ? UNREACHABLE_MESSAGE : "Couldn't load this section."}</p>
        {k === "stale"
          ? <SaveAndReloadButton className="sb-btn" />
          : <>
              <button className="sb-btn" onClick={() => { retryLazies(); this.setState({ err: false, kind: null }); }}>Try again</button>
              <button className="sb-btn ghost" style={{ marginInlineStart: 8 }} onClick={() => window.location.reload()}>Reload</button>
            </>}
      </div>
    );
  }
}

/* Tiny localStorage helpers for remembering small UI preferences (e.g. which
   status groups a user has collapsed). Best-effort — never throw. */
export const loadPref = (key, fallback) => {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; }
  catch { return fallback; }
};
export const savePref = (key, val) => { try { localStorage.setItem(key, JSON.stringify(val)); } catch {} };

/* Full, friendly event date — "Jan 12th, 2026". */
// Locale-aware event date (was a hand-built English ordinal like "Aug 11th, 2026").
export const fmtEventDate = (d) => formatEventDate(d);
/* Sensible starting values when creating content for an event. */
// Prefill a new task for a specific event occurrence. We stamp the structured
// occurrence fields (not just the display name) so content links to THIS
// occurrence — a recurring event's months never get conflated.
export const eventPrefill = (e) => ({
  title: e.name,
  relatedEvent: e.name,
  relatedEventSeriesId: e.eventSeriesId || "",
  relatedEventOccurrenceId: e.eventOccurrenceId || "",
  relatedEventDate: e.eventOccurrenceDate ? isoDate(e.eventOccurrenceDate) : "",
  postDate: isoDate(e.date),
});

/* A slim, dismissible beta notice — sets expectations and invites feedback.
   Dismissal is remembered so it doesn't nag returning testers. */
/* Admin actions available on any task, anywhere (card kebabs + detail sheet)
   without threading handlers through every list. Provided once near the app
   root; null for non-admins (kebabs simply don't render). */
const TaskAdminContext = createContext(null);

/* Render overlay content directly into document.body so it escapes every parent
   stacking context (transformed/animated pages, filtered/opacity ancestors) and
   always layers above the app chrome — bottom nav, FAB, header. This is the real
   fix for "modal appears under the floating nav": a big z-index alone can't win
   against a parent that traps the child in its own stacking context. */
/* Overlay host. Every dialog / bottom-sheet / drawer renders through this so it
   escapes any transformed/animated ancestor's stacking context and layers above
   the floating nav via the z-index tokens. While ANY overlay is mounted we also:
   - lock background scroll (iOS-safe: fix the body at the current offset so the
     page can't scroll behind the sheet, restoring the exact position on close), and
   - mark the app root `inert`, so the nav + FAB + page behind the backdrop are
     neither clickable nor focusable (tab order skips them) until the overlay closes.
   Live overlays are tracked by a Set of per-instance tokens rather than a raw
   +1/-1 counter: a Set is idempotent and can never desync or go negative, so an
   over/under-count can't leave the app permanently `inert` (unclickable). The
   background is locked the moment the set becomes non-empty and released the
   moment it empties again. */
// Overlay primitives (Portal, background-lock, useMediaQuery, URL reset) live in
// a firebase-free module so the a11y machinery is unit-testable; re-exported here
// so existing `import { Portal } from "./App.jsx"` call-sites keep working.
export { Portal, useMediaQuery, resetUrlToCanonical } from "./overlay.jsx";
import { Portal, useMediaQuery, resetUrlToCanonical, useSheetDrag } from "./overlay.jsx";
import { NotifPanelShell } from "./notifShell.jsx";

function BetaBanner({ onReport }) {
  // "open" → visible, "closing" → playing the fade+collapse, then unmount.
  const [state, setState] = useState(() => loadPref("sb-beta-dismissed", false) === true ? "gone" : "open");
  if (state === "gone") return null;
  const dismiss = () => {
    savePref("sb-beta-dismissed", true);
    setState("closing");
    setTimeout(() => setState("gone"), 200);   // matches the betaOut animation
  };
  return (
    <div className={"sb-beta" + (state === "closing" ? " closing" : "")}>
      <span className="sb-beta-tag">Beta</span>
      <span className="sb-beta-txt">Help us improve the app</span>
      <button className="sb-beta-report" onClick={onReport}>Report</button>
      <button className="sb-beta-x" onClick={dismiss} aria-label="Dismiss beta notice"><XMarkIcon className="hi hi-sm" aria-hidden="true" /></button>
    </div>
  );
}

/* Appearance preference: Match system / Light / Dark. */
const APPEARANCE_OPTIONS = [
  { key:"system", label:"Match system", help:"Automatically follow this device", Icon: ComputerDesktopIcon },
  { key:"light",  label:"Light",        help:"Always use light appearance",      Icon: SunIcon },
  { key:"dark",   label:"Dark",         help:"Always use dark appearance",       Icon: MoonIcon },
];

/* Mobile account drawer — opened from the header avatar. Pulls the profile,
   theme, report and sign-out off every screen and into one slide-up sheet. */

/* Notification Center — a slide-over listing the signed-in user's
   notifications (newest first). Reads via useNotifications; docs are written
   by the backend (Slice 3), so until then this shows the empty state. */
/* "What's new" — user-facing release notes; read-state in localStorage. */
const seenRelease = () => { try { return localStorage.getItem("sb-seen-release") || ""; } catch { return ""; } };
const markReleaseSeen = () => { try { localStorage.setItem("sb-seen-release", LATEST_RELEASE); } catch {} };

function WhatsNew({ onClose }) {
  useEffect(() => { markReleaseSeen(); }, []);
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <Portal>
    <div className="sb-scrim" onClick={onClose}>
      <div className="sb-sheet" onClick={e=>e.stopPropagation()} role="dialog" aria-modal="true" aria-label="What's new">
        <div className="hd"><b className="sb-serif" style={{fontSize:18}}>What's new</b>
          <button className="sb-x" onClick={onClose} aria-label="Close"><XMarkIcon className="hi" aria-hidden="true"/></button></div>
        <div className="bd">
          {RELEASES.map(r => (
            <div key={r.version} style={{marginBottom:26}}>
              <div className="sb-mlabel">v{r.version} · {r.date}</div>
              <h3 style={{fontSize:17,margin:"4px 0 10px"}}>{r.title}</h3>
              {r.items.map(([t,d]) => (
                <div className="sb-relitem" key={t}>
                  <b>{t}</b><span>{d}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
    </Portal>
  );
}

/* Feature-request form — reuses the issues pipeline (kind: feature_request). */
function FeatureRequestModal({ onClose }) {
  const [f, setF] = useState({ title:"", problem:"", beneficiary:"", link:"" });
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [err, setErr] = useState(false);
  const set = (k,v)=>setF(p=>({...p,[k]:v}));
  const isDirty = !done && (f.title.trim() || f.problem.trim() || f.beneficiary.trim() || f.link.trim());
  const { requestClose, leaveGuard } = useUnsavedGuard(isDirty, onClose);
  const send = async () => {
    if (busy || !f.title.trim()) return;
    setBusy(true); setErr(false);
    const ok = await submitFeatureRequest({ title:f.title, description:f.title, problem:f.problem, beneficiary:f.beneficiary, link:f.link });
    setBusy(false);
    ok ? setDone(true) : setErr(true);   // entered text is preserved on failure
  };
  return (
    <Portal>
    <div className="sb-scrim" onClick={requestClose}>
      <div className="sb-sheet" onClick={e=>e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Submit feature request">
        <div className="hd"><b className="sb-serif" style={{fontSize:18}}>Submit feature request</b>
          <button className="sb-x" onClick={requestClose} aria-label="Close"><XMarkIcon className="hi" aria-hidden="true"/></button></div>
        <div className="bd">
          {done ? (
            <>
              <div className="sb-empty compact"><b>Thanks — we got it!</b><br/>The team reviews every request. Accepted ideas show up in "What's new".</div>
              <button className="sb-btn" style={{marginTop:14}} onClick={onClose}>Close</button>
            </>
          ) : (
            <>
              <div className="sb-field"><label htmlFor="fr-title">What would you like to see?<span className="sb-req" aria-hidden="true">*</span></label>
                <input id="fr-title" value={f.title} onChange={e=>set("title",e.target.value)} placeholder="e.g. A calendar view of all content" /></div>
              <div className="sb-field"><label htmlFor="fr-problem">What problem would this solve?</label>
                <textarea id="fr-problem" rows={3} value={f.problem} onChange={e=>set("problem",e.target.value)} /></div>
              <div className="sb-field"><label htmlFor="fr-beneficiary">Who would this help?</label>
                <input id="fr-beneficiary" value={f.beneficiary} onChange={e=>set("beneficiary",e.target.value)} placeholder="e.g. Editors, the QA team, everyone" /></div>
              <div className="sb-field"><label htmlFor="fr-link">Additional details or example link (optional)</label>
                <input id="fr-link" type="url" inputMode="url" value={f.link} onChange={e=>set("link",e.target.value)} placeholder="https://…" /></div>
              {err && <div className="sb-lerr">Couldn't send right now — your text is kept. Try again.</div>}
              <BusyButton className="sb-btn" style={{marginTop:8}} busy={busy} disabled={!f.title.trim()}
                busyLabel="Sending…" actionLabel="Send request" onClick={send}>Send request</BusyButton>
            </>
          )}
        </div>
      </div>
    </div>
    {leaveGuard}
    </Portal>
  );
}

// Filter catalog + pure filtering live in notifFilters.js (node-testable).
// Date-group the loaded page of notifications: Today / Yesterday / This week / Earlier.
function notifGroups(items) {
  const now = new Date(); const day0 = new Date(now.getFullYear(),now.getMonth(),now.getDate()).getTime();
  const g = { "Today":[], "Yesterday":[], "This week":[], "Earlier":[] };
  items.forEach(n => {
    const ms = n.createdAt?.toMillis ? n.createdAt.toMillis() : 0;
    if (ms >= day0) g["Today"].push(n);
    else if (ms >= day0 - 86400000) g["Yesterday"].push(n);
    else if (ms >= day0 - 6*86400000) g["This week"].push(n);
    else g["Earlier"].push(n);
  });
  return Object.entries(g).filter(([,v])=>v.length);
}

function NotifCenter({ notif, isAdmin, onClose, onNavigate, onSettings }) {
  const { items, unread, hasMore, loadMore, markRead, markAllRead } = notif;
  const [flt, setFlt] = useState("all");
  const [moreOpen, setMoreOpen] = useState(false);
  const moreActive = NOTIF_MORE.some(f=>f.id===flt);
  const filtered = filterNotifications(items, flt);
  const groups = notifGroups(filtered);
  // The drawer chrome + exit-transition hand-off live in the firebase-free
  // NotifPanelShell (see notifShell.jsx). It gives the body the shared `finish`
  // so a notification tap fades out before navigating — and it is what unmounts
  // (releasing the Portal lock) when onSettings drops the ?panel query.
  return (
    <NotifPanelShell onClose={onClose} onSettings={onSettings} unread={unread} onMarkAllRead={markAllRead}>
      {({ finish }) => {
        // Every notification deep-links to the exact thing it refers to — derived
        // from its structured fields (notificationDestination), not its text. The
        // drawer fades out first, then the destination opens (a smooth hand-off).
        const open = (n) => {
          if (!n.read) markRead(n.id);
          finish(() => onNavigate(notificationDestination(n)));
        };
        return (<>
          <div className="sb-nfilters" role="tablist" aria-label="Filter notifications">
            <div className="sb-nfilters-scroll">
              {NOTIF_PRIMARY.map(fo => (
                <button key={fo.id} role="tab" aria-selected={flt===fo.id}
                  className={"sb-fchip"+(flt===fo.id?" on":"")}
                  onClick={()=>{ setFlt(fo.id); setMoreOpen(false); }}>{fo.label}</button>
              ))}
            </div>
            <div className="sb-nmore">
              <button className={"sb-fchip"+(moreActive?" on":"")} aria-haspopup="menu" aria-expanded={moreOpen}
                onClick={()=>setMoreOpen(o=>!o)}>
                {moreActive ? active.label : "More"} <ChevronDownIcon className="hi hi-xs" aria-hidden="true"/>
              </button>
              {moreOpen && (
                <div className="sb-nmore-menu" role="menu">
                  {NOTIF_MORE.map(fo => (
                    <button key={fo.id} role="menuitemradio" aria-checked={flt===fo.id}
                      className={flt===fo.id?"on":""}
                      onClick={()=>{ setFlt(fo.id); setMoreOpen(false); }}>{fo.label}</button>
                  ))}
                </div>
              )}
            </div>
          </div>
          {filtered.length===0
            ? <div className="sb-empty"><div className="big"><BellIcon className="hi hi-empty" aria-hidden="true"/></div>
                {items.length===0
                  ? <>You're all caught up.<br/>New assignments, reviews, reminders, and approvals will appear here.</>
                  : "Nothing matches this filter."}</div>
            : <div className="sb-notiflist">
                {groups.map(([label, rows]) => (
                  <div key={label}>
                    <div className="sb-ngroup">{label}</div>
                    {rows.map(n => {
                      const meta = NOTIF_META[n.type] || NOTIF_FALLBACK;
                      const MetaIcon = meta.icon;
                      return (
                        <button key={n.id} className={"sb-notif"+(n.read?"":" unread")} onClick={()=>open(n)}>
                          <span className={"ic "+(meta.tint||"tint-neutral")}><MetaIcon className="hi" aria-hidden="true"/></span>
                          <span className="bd">
                            <span className="ti">{n.title}</span>
                            {n.body && <span className="bo">{n.body}</span>}
                            <span className="mt">{meta.label} · {timeAgo(n.createdAt)}</span>
                          </span>
                          <span className={"ndot top"+(n.read?" read":"")} aria-label={n.read?undefined:"Unread"} />
                        </button>
                      );
                    })}
                  </div>
                ))}
                {hasMore && <div style={{textAlign:"center",padding:"6px 0 12px"}}>
                  <button className="sb-btn ghost compact" onClick={loadMore}>Load more</button></div>}
              </div>}
        </>);
      }}
    </NotifPanelShell>
  );
}

/* Device push enrollment. iOS/iPadOS only allow web push once the app is added
   to the Home Screen, so we guide the user there first instead of showing a
   button that silently won't work. */
function PushControls({ me }) {
  const [state, setState] = useState("loading");
  const [busy, setBusy] = useState(false);
  const [tokenOk, setTokenOk] = useState(null); // null=unknown, true=registered, false=granted-but-no-token
  useEffect(() => {
    (async () => {
      const s = await pushState();
      setState(s);
      // Permission "granted" alone doesn't mean this device can receive push —
      // verify a live FCM token is actually registered (and refresh it).
      if (s === "granted" && me?.id) setTokenOk((await refreshPushToken(me.id)).ok);
    })();
  }, [me?.id]);
  const enable = async () => {
    setBusy(true);
    const r = await enablePush(me.id);
    setTokenOk(r.ok);
    setState(r.ok ? "granted" : (r.reason === "denied" ? "denied" : await pushState()));
    setBusy(false);
  };
  if (state === "loading") return null;
  if (state === "granted") {
    if (tokenOk === false) return (
      <div className="sb-push">
        Notifications are allowed, but this device isn't registered for delivery yet.
        <BusyButton className="sb-btn ghost" style={{marginTop:8}} busy={busy}
          busyLabel="Registering…" actionLabel="Re-register this device" onClick={enable}>Re-register this device</BusyButton>
      </div>
    );
    return <div className="sb-push ok"><CheckCircleIcon className="hi hi-sm" aria-hidden="true"/> Push is on for this device.</div>;
  }
  if (state === "ios-needs-install") return (
    <div className="sb-push">
      <b>Turn on push on your iPhone / iPad</b>
      <ol>
        <li>Tap the <b>Share</b> icon, then <b>Add to Home Screen</b>.</li>
        <li>Open IFC Creatives Board from the new app icon.</li>
        <li>Come back here and tap <b>Enable push</b>.</li>
      </ol>
    </div>
  );
  if (state === "denied") return <div className="sb-push">Notifications are blocked. Allow them for this site in your browser settings, then reload.</div>;
  if (state === "unsupported") return <div className="sb-push">This browser doesn't support push notifications.</div>;
  if (state === "not-configured") return <div className="sb-push">Push isn't set up yet — an admin needs to finish messaging configuration.</div>;
  return <BusyButton className="sb-btn ghost" busy={busy} busyLabel="Enabling…" actionLabel="Enable push on this device" onClick={enable}><BellAlertIcon className="hi hi-sm" aria-hidden="true"/> Enable push on this device</BusyButton>;
}

/* Admin-only: the default reminder schedule applied to new content. */
function AdminReminderDefaults() {
  const [reminders, setReminders] = useState(null);
  const [hour, setHour] = useState(9);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    getDoc(doc(db, "settings", "notifications")).then((s) => {
      const d = s.exists() ? s.data() : {};
      setReminders(d.defaultReminders && d.defaultReminders.length ? d.defaultReminders : DEFAULT_REMINDERS);
      setHour(d.reminderHourLocal != null ? d.reminderHourLocal : 9);
    }).catch(() => setReminders(DEFAULT_REMINDERS));
  }, []);
  if (reminders === null) return null;
  const save = async () => {
    try { await setDoc(doc(db, "settings", "notifications"), { defaultReminders: reminders, reminderHourLocal: hour }, { merge: true }); setSaved(true); setTimeout(() => setSaved(false), 2000); }
    catch (e) { logIssue({ kind: "error", action: "save reminder defaults", message: e.message, code: e.code }); }
  };
  return (
    <>
      <div className="sb-mlabel">Admin · default reminder schedule</div>
      <div className="sb-sub" style={{marginTop:0}}>Applied to newly created content. Reminders fire at this hour, Winnipeg time.</div>
      <div className="sb-field" style={{maxWidth:160}}>
        <label htmlFor="ns-hour">Send hour (0–23)</label>
        <input id="ns-hour" type="number" min="0" max="23" inputMode="numeric" value={hour} onChange={(e)=>setHour(Math.max(0,Math.min(23,Number(e.target.value)||0)))} />
      </div>
      <ReminderEditor reminders={reminders} onChange={setReminders} />
      <button className="sb-btn ghost" style={{marginTop:8}} onClick={save}>{saved ? <><CheckIcon className="hi hi-sm" aria-hidden="true"/> Saved</> : "Save default schedule"}</button>
    </>
  );
}

/* Admin-only: live email usage dashboard (reads server-managed quota docs). */
// EmailUsage (admin Resend account-usage diagnostics) lives in its own module so its
// states are DOM-testable — see EmailUsage.jsx / EmailUsage.ui.test.jsx.

/* Admin-only: verify the Resend email pipeline by sending a test message. */
// Translate a callable error into a safe, specific message. The backend already
// returns clean, user-facing messages for known cases; only a truly unknown
// server fault ("internal", or a network/blocked call) falls back to generic.
function friendlyEmailError(e) {
  const code = (e?.code || "").replace(/^functions\//, "");
  const msg = e?.message || "";
  if (code && code !== "internal" && msg && msg.toLowerCase() !== "internal") return msg;
  return "We couldn't send the test email. The error has been logged. Please try again or check the function logs.";
}
function AdminEmailTest({ onSent }) {
  const [to, setTo] = useState("");
  const [err, setErr] = useState("");           // inline field-validation error
  const [result, setResult] = useState(null);   // { ok, msg }
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (busy) return;                            // prevent duplicate submissions
    const addr = to.trim();
    if (!isValidEmail(addr)) { setErr("Enter a valid email address, e.g. name@example.com."); setResult(null); return; }
    setErr(""); setResult(null); setBusy(true);
    try {
      const res = await callFunction("sendTestEmail", { to: addr });
      if (res.data?.skipped) {
        // Local emulator: no real send/record happened — say so, and don't make the
        // usage panel wait for an observation that will never arrive.
        setResult({ ok: true, msg: "Test skipped in the local emulator — no real email is sent, so usage isn't recorded here." });
      } else {
        setResult({ ok: true, msg: `Test email sent to ${addr}.` });
        // Tell the Email panel to re-read usage (deterministic feedback) — never closes
        // the modal or clears this success message. Pass the send result so the panel can
        // surface a failure warning ONLY on an authoritative server usageRecordError.
        if (onSent) onSent(res.data);
      }
    } catch (e) {
      // Keep the entered address so the admin can retry; never auto-close the panel.
      setResult({ ok: false, msg: friendlyEmailError(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="sb-mlabel">Admin · test email</div>
      <div className="sb-field">
        <input type="email" inputMode="email" value={to} aria-invalid={!!err}
          onChange={(e)=>{ setTo(e.target.value); if(err) setErr(""); }}
          onKeyDown={(e)=>{ if(e.key==="Enter") send(); }} placeholder="recipient@example.com" />
        {err && <div className="sb-fielderr" role="alert">{err}</div>}
      </div>
      <BusyButton className="sb-btn ghost" busy={busy} disabled={!to.trim()} busyLabel="Sending…" actionLabel="Send test email" onClick={send}>Send test email</BusyButton>
      {result && <div className="sb-sub" role="status" style={{marginTop:8, color: result.ok ? "var(--success)" : "var(--danger)"}}>{result.msg}</div>}
    </>
  );
}

/* Per-user notification preferences. A per-TYPE opt-out suppresses that notification
   ENTIRELY — in-app included (notifyUsers drops it before writing the doc); the
   Push/Email channel toggles only limit HOW an allowed notification is delivered.
   Required (always-on) types bypass the per-type opt-out. Writes users/{uid}.notifPrefs
   (allowed by a scoped security rule). */
// Copy for the always-on (required) notices a user still receives regardless of prefs.
function requiredNoticeCopy(required) {
  // Admins additionally receive notification-delivery-health alerts (account_pending +
  // admin_delivery_health are admin-only required types), so their locked note names
  // approvals + delivery problems explicitly.
  if (required.includes("admin_delivery_health"))
    return "Account approvals, security messages, and notification delivery problems are always sent.";
  return "Account and security messages are always sent.";
}

// The Email admin tab: usage panel + test send. A refresh token is lifted here so a
// successful test send deterministically triggers EmailUsage to re-read (the live
// listener still catches notifications/digests sent elsewhere).
function EmailSection() {
  const [refreshToken, setRefreshToken] = useState(0);
  const [recordError, setRecordError] = useState(null);   // authoritative server usageRecordError
  return (
    <>
      <EmailUsage refreshToken={refreshToken} recordError={recordError} />
      <div className="sb-usage-divider" />
      <div className="sb-mlabel">Send test email</div>
      <AdminEmailTest onSent={(data) => { setRecordError((data && data.usageRecordError) || null); setRefreshToken((n) => n + 1); }} />
    </>
  );
}

function NotifSettings({ me, isAdmin, onSave, onClose }) {
  // Preserve ALL stored per-type prefs (effectivePrefs merges saved over defaults);
  // types the user isn't eligible for stay in `p` untouched and are simply not shown
  // — so a later capability change restores their prior choice, and Save never resets.
  const [p, setP] = useState(effectivePrefs(me));
  // Only the preference types that can actually reach THIS user (capability-based).
  const applicable = useMemo(() => new Set(applicableNotifTypes(me)), [me]);
  const required = useMemo(() => requiredNotices(me), [me]);
  // Race-safe save flow. Controls LOCK the moment a save starts and stay locked through
  // the brief "saved" auto-close window (see useSaveFlow) — so a toggle can't change
  // after the snapshot was captured, or after success before the dialog closes, and be
  // silently lost. `locked` is surfaced accessibly on each switch (native disabled).
  const { saveState, locked, save: runSave } = useSaveFlow(onSave, onClose);
  const save = () => runSave(p);
  // Three distinct concerns with different ownership, so they are separated into
  // their own panels rather than stacked in one continuous scroll: MY prefs, the
  // ORG-WIDE reminder defaults, and workspace EMAIL diagnostics. Non-admins only
  // have the first, so they see no switcher at all.
  const [sec, setSec] = useState("personal");
  const setChannel = (k) => setP(s => ({ ...s, [k]: !s[k] }));
  const setType = (k) => setP(s => ({ ...s, perType: { ...s.perType, [k]: !s.perType[k] } }));
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  const tabs = [["personal","Personal"],["defaults","Reminder defaults"],["email","Email"]];
  return (
    <Portal>
    <div className="sb-scrim" onClick={onClose}>
      <div className="sb-sheet" onClick={e=>e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Notification settings">
        <div className="hd"><b className="sb-serif" style={{fontSize:18}}>Notification settings</b>
          <button className="sb-x" onClick={onClose} aria-label="Close"><XMarkIcon className="hi" aria-hidden="true" /></button></div>
        <div className="bd">
          {isAdmin && (
            <nav className="sb-seg sb-notifsecnav" aria-label="Notification settings sections">
              {tabs.map(([id,label]) => (
                <button key={id} aria-current={sec===id?"page":undefined} disabled={locked}
                  className={"sb-segbtn"+(sec===id?" on":"")} onClick={()=>setSec(id)}>{label}</button>
              ))}
            </nav>
          )}

          {sec==="personal" && <>
            <div className="sb-sub" style={{marginTop:0}}>How and what <b>you</b> are notified about.</div>
            <div className="sb-mlabel">How you're notified</div>
            <Toggle label="Push notifications" v={p.push} on={()=>setChannel("push")} disabled={locked} describedBy="np-channel-note" />
            {p.push && <PushControls me={me} />}
            <Toggle label="Email notifications" v={p.email} on={()=>setChannel("email")} disabled={locked} describedBy="np-channel-note" />
            <p id="np-channel-note" className="sb-sub" style={{fontSize:12,marginTop:4}}>
              Enabled updates appear in the app. Push and email are sent only when that update supports those delivery methods.
            </p>

            {/* Only the sections/types that can actually reach THIS user (capability-based). */}
            {NOTIF_SECTIONS.map(section => {
              const types = PREF_TYPES.filter(t => t.section===section.id && applicable.has(t.key));
              if (!types.length) return null;
              return (
                <section key={section.id} aria-label={section.label}>
                  <div className="sb-mlabel">{section.label}</div>
                  {types.map(t => (
                    <div key={t.key} className="sb-notif-row">
                      <Toggle label={t.label} v={p.perType[t.key]!==false} on={()=>setType(t.key)} disabled={locked} describedBy={`np-${t.key}-desc`} />
                      <p id={`np-${t.key}-desc`} className="sb-notif-desc">{t.desc}</p>
                    </div>
                  ))}
                </section>
              );
            })}

            {required.length>0 && (
              <section aria-label="Always on">
                <div className="sb-mlabel">Always on</div>
                <div className="sb-notif-locked" role="note">
                  <LockClosedIcon className="hi hi-sm" aria-hidden="true" />
                  <span>{requiredNoticeCopy(required)}</span>
                </div>
              </section>
            )}

            <div aria-live="polite" className="sb-sub" style={{minHeight:16,marginTop:10,fontSize:12}}>
              {saveState==="saved" && <span className="sb-save-ok"><CheckIcon className="hi hi-sm" aria-hidden="true"/> Preferences saved</span>}
              {saveState==="error" && <span className="sb-save-err">Couldn't save — check your connection and try again.</span>}
            </div>
            <button className="sb-btn" style={{marginTop:4}} disabled={locked} onClick={save}>
              {saveState==="saving" ? "Saving…" : saveState==="saved" ? "Saved" : "Save preferences"}</button>
          </>}

          {isAdmin && sec==="defaults" && <>
            <div className="sb-sub" style={{marginTop:0}}>Organization-wide defaults applied to <b>new</b> content. Individual tasks can still override their own reminders.</div>
            <AdminReminderDefaults />
          </>}

          {isAdmin && sec==="email" && <EmailSection />}
        </div>
      </div>
    </div>
    </Portal>
  );
}

/* ===================================================================
   ERROR BOUNDARY — catches render crashes, logs them, and lets the
   user send a quick report instead of seeing a blank screen.
   =================================================================== */
export class ErrorBoundary extends React.Component {
  constructor(p) { super(p); this.state = { crashed: false, sent: false, note: "" }; }
  static getDerivedStateFromError() { return { crashed: true }; }
  componentDidCatch(error, info) {
    logIssue({
      kind: "error",
      message: error?.message || "Render crash",
      stack: `${error?.stack || ""}\n--- componentStack ---${info?.componentStack || ""}`,
      action: "react render crash",
    });
  }
  render() {
    if (!this.state.crashed) return this.props.children;
    return (
      <div className="sb-pending">
        <div className="box">
          <div className="sb-lwordmark"><span className="ifc">IFC</span>Creatives Board</div>
          <div className="sb-statuscard">
            <div className="ic warn"><ExclamationTriangleIcon className="hi" aria-hidden="true"/></div>
            <h1>Something went wrong</h1>
            <p>We ran into an unexpected problem. The error has already been logged.
               If you have a moment, tell us what happened and we'll investigate.</p>
            {this.state.sent ? (
              <>
                <div className="sb-statusnote" role="status">Thanks — your report was sent.</div>
                <div className="sb-btnrow">
                  <button className="sb-btn" onClick={()=>location.reload()}>Reload app</button>
                </div>
              </>
            ) : (
              <>
                <div className="sb-field">
                  <label htmlFor="sb-crash-note">What happened? (optional)</label>
                  <textarea id="sb-crash-note" rows={3} value={this.state.note}
                    placeholder="e.g. I tapped Approve on a task and the screen went blank."
                    onChange={(e)=>this.setState({ note: e.target.value })} />
                </div>
                <div className="sb-btnrow">
                  <button className="sb-btn ghost" onClick={()=>location.reload()}>Reload app</button>
                  <button className="sb-btn" onClick={async ()=>{ await reportIssue({ note: this.state.note, action: "crash report" }); this.setState({ sent: true }); }}>Send report</button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    );
  }
}

/* ===================================================================
   DATA LAYER — Firebase Auth + Firestore (real-time)
   =================================================================== */

// Is this failure a transient network/offline problem (vs. a real app error)?
function isNetworkError(e) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  const c = (e && e.code) || "";
  const m = (e && e.message) || "";
  return /unavailable|deadline-exceeded|network|offline/i.test(c)
      || /offline|network|unavailable|failed to get document/i.test(m);
}

// Track browser connectivity so we can show an offline banner + react to it.
function useOnline() {
  const [online, setOnline] = useState(typeof navigator === "undefined" ? true : navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true), off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); };
  }, []);
  return online;
}

function useAuthUser() {
  const [user, setUser] = useState(undefined); // undefined=loading, null=signed out
  useEffect(() => onAuthStateChanged(auth, setUser), []);
  return user;
}

// Make sure a signed-in user has a profile doc. First sign-in → pending.
// Throws on network failure; callers must catch (no floating promises).
async function ensureProfile(user) {
  const ref = doc(db, "users", user.uid);
  const snap = await getDoc(ref);
  if (!snap.exists()) {
    await setDoc(ref, {
      name: user.displayName || (user.email || "").split("@")[0],
      email: user.email || "",
      role: "member",
      status: "pending",
      skills: [],
      location: [],
      deprioritize: false, limited: false, manualSchedule: false,
      createdAt: serverTimestamp(),
    });
  }
}

// Live-subscribe to the signed-in user's own profile doc. Re-renders whenever
// an admin approves them or edits their skills, etc. Returns explicit states:
//   profile: undefined (loading) | null (no doc yet) | object
//   error: null | the Firestore error (e.g. offline) — so a network failure
//          surfaces a friendly retry screen instead of looking like "no profile".
function useProfile(uid, retryKey) {
  const [state, setState] = useState({ profile: undefined, error: null });
  useEffect(() => {
    if (!uid) { setState({ profile: null, error: null }); return; }
    setState({ profile: undefined, error: null });
    return onSnapshot(doc(db, "users", uid),
      (s) => setState({ profile: s.exists() ? { id: s.id, ...s.data() } : null, error: null }),
      (err) => {
        logIssue({ kind: "error", action: "login: profile read failed",
          message: err.message, code: err.code, note: "authenticated=true (Firestore read failed)" });
        setState({ profile: undefined, error: err });
      });
  }, [uid, retryKey]);
  return state;
}

// Live-subscribe to a whole collection ("users" or "tasks"). `canRead` gates
// the subscription so we don't query before the user is allowed (Firestore
// rules would reject it). A listener error leaves the last data in place and is
// logged — it never throws or crashes the dashboard.
// Returns [docs, loaded]. `loaded` distinguishes "the first snapshot has
// arrived" (whether it had rows or not) from "still waiting" — so callers can
// tell an empty result apart from an unloaded one and never render a "nothing
// here" state during hydration. Docs are preserved across a re-subscribe
// (path/canRead change) so switching filters doesn't flash empty.
function useCollection(path, canRead) {
  const [state, setState] = useState({ docs: [], loaded: false });
  useEffect(() => {
    if (!canRead) { setState({ docs: [], loaded: true }); return; }
    setState((s) => ({ docs: s.docs, loaded: false }));
    return onSnapshot(collection(db, path),
      (snap) => setState({ docs: snap.docs.map((d) => ({ id: d.id, ...d.data() })), loaded: true }),
      (err) => { setState((s) => ({ docs: s.docs, loaded: true }));   // surface (log) the error; don't hang on loading
        logIssue({ kind: "error", action: `collection read failed: ${path}`,
          message: err.message, code: err.code }); });
  }, [path, canRead]);
  return [state.docs, state.loaded];
}


/* Unsaved-changes guard for an editable modal/sheet.
   - Installs a browser `beforeunload` warning ONLY while `isDirty` (never when
     clean) — the one native confirmation we allow, for refresh / tab-close.
   - Returns `requestClose`: use it for every in-app close affordance (scrim, ✕,
     Escape, Cancel). When dirty it opens a branded "Leave without saving?"
     confirm instead of closing; when clean it closes immediately.
   - Render {leaveGuard} once inside the modal to mount that confirm dialog. */
export function useUnsavedGuard(isDirty, onClose) {
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    if (!isDirty) return;                       // no listener while the form is clean
    const h = (e) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [isDirty]);
  const requestClose = () => { if (isDirty) setLeaving(true); else onClose(); };
  const leaveGuard = leaving ? (
    <ConfirmDialog tone="warning" icon="warning"
      title="Leave without saving?"
      body="You have unsaved changes. If you leave now, your changes will be lost."
      cancelLabel="Keep editing" confirmLabel="Leave without saving"
      onConfirm={onClose} onClose={() => setLeaving(false)} />
  ) : null;
  return { requestClose, leaveGuard };
}

/* Router-aware unsaved guard for URL-backed editors (the content editor).
   Closing is a NAVIGATION, so ONE guard covers every path out — the ✕, scrim,
   drag, Cancel, AND Android/browser Back — while dirty. The pending-navigation
   model (useDirtyNavGuard) holds the navigation and, after Discard, completes it
   exactly as requested (blocker.proceed() replays a held Back/Forward by its real
   distance), so a confirmed Back completes in ONE press. This renders the confirm
   dialog; the hook owns the history mechanics. */
function useUnsavedRouteGuard(isDirty) {
  const { blocked, discard, keep } = useDirtyNavGuard(isDirty);
  const leaveGuard = blocked ? (
    <ConfirmDialog tone="warning" icon="warning"
      title="Leave without saving?"
      body="You have unsaved changes. If you leave now, your changes will be lost."
      cancelLabel="Keep editing" confirmLabel="Leave without saving"
      onConfirm={discard} onClose={keep} />
  ) : null;
  return { leaveGuard };
}

// Live subscription to a single document. undefined=loading, null=absent, object=data.
function useDoc(path, canRead) {
  const [data, setData] = useState(undefined);
  useEffect(() => {
    if (!canRead) { setData(null); return; }
    return onSnapshot(doc(db, path),
      (s) => setData(s.exists() ? { id: s.id, ...s.data() } : null),
      (err) => { logIssue({ kind: "error", action: `doc read failed: ${path}`, message: err.message, code: err.code }); setData(null); });
  }, [path, canRead]);
  return data;
}

/* ===================================================================
   ROOT
   =================================================================== */
// Shared inline icons (nav icons live in the mainNav/mgmtNav model below).
// CSV import is hidden from navigation but fully implemented.
// Flip to true to restore Admin -> Import (see README).
export const ENABLE_CSV_IMPORT = false;

const Ic = {
  chat: <ChatBubbleLeftRightIcon className="hi hi-sm" aria-hidden="true" style={{verticalAlign:"-4px"}} />,
};

export default function App() {
  const user = useAuthUser();                          // Firebase Auth user (or null)
  const online = useOnline();
  const [retryKey, setRetryKey] = useState(0);         // bump to re-subscribe / re-create
  const [setupError, setSetupError] = useState(null);  // profile-creation failure (offline)
  const [slow, setSlow] = useState(false);             // profile load is taking too long
  const creating = useRef(false);
  const { profile, error: profileError } = useProfile(user?.uid, retryKey);

  // Opening the app ON a Learn page: start downloading the Learn CODE at once,
  // in parallel with sign-in and the profile read (the same code-only prefetch
  // used elsewhere; no Academy data is read until Learn renders).
  const startsOnLearn = useRef(typeof window !== "undefined" && /^\/learn(\/|$)/.test(window.location.pathname)).current;
  useEffect(() => { if (startsOnLearn) prefetchAcademy(); }, [startsOnLearn]);
  // Warm the Firestore cache in PARALLEL with the profile read: the moment we're
  // authenticated, start fetching the collections Board needs so their data is
  // already local by the time Board mounts — instead of profile → then → data
  // as two sequential round-trips. Best-effort (errors ignored: e.g. a still-
  // pending user can't read eventSeries yet). Skipped when the app opens on a
  // Learn page: the shell's own live subscriptions read these collections anyway,
  // and a second full download would compete with Learn's first reads.
  useEffect(() => {
    if (!user?.uid || startsOnLearn) return;
    for (const c of ["tasks", "users", "eventSeries"]) getDocs(collection(db, c)).catch(() => {});
  }, [user?.uid, startsOnLearn]);
  // Account change (sign-out, or a different person signing in) or a change to
  // what this account may access (role, approval, editor flag, disabled): start a
  // new Academy session, dropping shared listeners and cached images, so nothing
  // read under the old identity or access carries over. A layout effect, so it
  // runs before the new session's screens subscribe (their effects run later).
  const lastAccess = useRef(undefined);
  const accessKey = user === undefined ? undefined
    : !user ? "signed-out"
    : `${user.uid}|${profile ? [profile.role, profile.status, profile.academyEditor === true, profile.lead === true, profile.disabled === true].join(",") : "-"}`;
  useLayoutEffect(() => {
    if (accessKey === undefined) return;
    if (lastAccess.current !== undefined && lastAccess.current !== accessKey && !(lastAccess.current.endsWith("|-") && accessKey.startsWith(lastAccess.current.slice(0, -1)))) clearAcademySession();
    lastAccess.current = accessKey;
  }, [accessKey]);

  // First sign-in: create the pending profile doc if it doesn't exist yet.
  // Properly awaited + caught so an offline failure can never become an
  // unhandled promise rejection (the original crash).
  useEffect(() => {
    if (!(user && profile === null) || creating.current) return;
    creating.current = true;
    ensureProfile(user)
      .then(() => setSetupError(null))
      .catch((e) => {
        logIssue({ kind: "error", action: "login: create profile failed",
          message: e.message, code: e.code, note: "authenticated=true (Firestore write failed)" });
        setSetupError(e);
      })
      .finally(() => { creating.current = false; });
  }, [user, profile, retryKey]);

  // If we're stuck loading for a while — whether resolving the auth session
  // (Google sign-in / token refresh) OR reading the profile — surface the retry
  // screen instead of an endless spinner. This also covers iOS "zombie
  // connection" hangs after a mid-request network drop, where the SDK can sit on
  // a dead socket for minutes.
  useEffect(() => {
    setSlow(false);
    const loading = user === undefined || (user && profile === undefined && !profileError);
    if (!loading) return;
    const t = setTimeout(() => setSlow(true), 15000);
    return () => clearTimeout(t);
  }, [user, profile, profileError, retryKey]);

  // Signing out from the error screen should drop any stale profile-setup error.
  useEffect(() => { if (!user) setSetupError(null); }, [user]);

  // A full reload re-initializes Firebase with fresh connections — the most
  // reliable way to recover a stuck Auth/Firestore channel.
  const retry = () => { try { window.location.reload(); } catch { setSetupError(null); setSlow(false); setRetryKey((k) => k + 1); } };

  // Gating ladder. The "stuck/failed" check comes first so a hung Auth or
  // Firestore connection always yields a retry screen, never an endless spinner.
  let screen;
  if (profileError || setupError || slow)
    screen = <ConnError online={online} onRetry={retry} onSignOut={signOutClean} />;
  else if (user === undefined) screen = <Loading />;
  else if (!user) screen = <Login online={online} />;
  else if (profile === undefined) screen = <Loading label="Loading your account…" />;
  else if (profile === null) screen = <Loading label="Setting up your account…" />;
  else {
    // pending → waiting screen; rejected → its own screen (never back in the queue
    // on sign-in); removed/disabled → no access; approved or admin → the board.
    const access = accessScreenFor(profile);
    screen = access === "board" ? <Board profile={profile} isAdmin={profile.role === "admin"} />
      : access === "rejected" ? <Rejected profile={profile} />
      : access === "no-access" ? <NoAccess />
      : <Pending profile={profile} />;
  }

  return <><OfflineBanner online={online} />{screen}</>;
}

// A small top banner that announces connectivity changes.
function OfflineBanner({ online }) {
  const [show, setShow] = useState(!online);
  const [back, setBack] = useState(false);
  const prev = useRef(online);
  useEffect(() => {
    if (!online) { setBack(false); setShow(true); }
    else if (prev.current === false) {
      setBack(true); setShow(true);
      const t = setTimeout(() => setShow(false), 3000);
      prev.current = online;
      return () => clearTimeout(t);
    }
    prev.current = online;
  }, [online]);
  if (!show) return null;
  return <div className={"sb-netbar" + (online ? " ok" : "")}>
    {online ? <><CheckCircleIcon className="hi hi-sm" aria-hidden="true"/> Back online.</> : <><ExclamationTriangleIcon className="hi hi-sm" aria-hidden="true"/> You appear to be offline.</>}</div>;
}

// Friendly, recoverable screen for a login-time network failure.
function ConnError({ online, onRetry, onSignOut }) {
  return (
    <div className="sb-pending">
      <div className="box">
        <div className="sb-lwordmark"><span className="ifc">IFC</span>Creatives Board</div>
        <div className="sb-statuscard">
          <div className="ic" aria-hidden="true"><SignalSlashIcon className="hi" /></div>
          <h1>Can't connect</h1>
          <p>Unable to connect right now. Please check your internet connection and try again.</p>
          {!online && <p>Your device is currently offline.</p>}
          <div className="sb-btnrow">
            <button className="sb-btn ghost" onClick={onSignOut}>Sign out</button>
            <button className="sb-btn" onClick={onRetry}>Try again</button>
          </div>
        </div>
      </div>
    </div>
  );
}

function Loading({ label = "Loading IFC Creatives Board…" }) {
  // role=status + polite live region announces the boot state; the ring is
  // decorative (aria-hidden) and goes static under reduced motion (see .sb-spin).
  return <div className="sb-loading" role="status" aria-live="polite">
    <div><div className="sb-spin" aria-hidden="true" />{label}</div></div>;
}

/* ===================================================================
   LOGIN  (email/password + register + Google)
   =================================================================== */
function Login({ online = true }) {
  useEffect(() => setView("login"), []);
  const [mode, setMode] = useState("signin"); // signin | register
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [pw, setPw] = useState("");
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");
  const [busy, setBusy] = useState(false);
  const [emailErr, setEmailErr] = useState("");
  const [showPw, setShowPw] = useState(false);
  const emailRef = useRef(null);

  const friendly = (e) => {
    const c = (e && e.code) || "";
    if (isNetworkError(e)) return "Unable to connect right now. Please check your internet connection and try again.";
    if (c.includes("invalid-credential") || c.includes("wrong-password") || c.includes("user-not-found"))
      return "Email or password isn't right.";
    if (c.includes("email-already-in-use")) return "That email already has an account. Try signing in.";
    if (c.includes("weak-password")) return "Password should be at least 6 characters.";
    if (c.includes("invalid-email")) return "That doesn't look like a valid email.";
    if (c.includes("too-many-requests")) return "Too many attempts. Please wait a moment and try again.";
    if (c.includes("popup-closed") || c.includes("cancelled-popup")) return "Google sign-in was cancelled.";
    if (c.includes("popup-blocked")) return "Your browser blocked the sign-in window. Allow pop-ups for this site, or use email sign-in.";
    // Safari/iOS storage-partitioning: the OAuth handoff lost its state. Retrying
    // in the same tab usually clears it; email sign-in always works.
    if (c.includes("missing-initial-state") || /missing initial state/i.test((e && e.message) || ""))
      return "Google sign-in couldn't complete on this browser. Please tap it again, or sign in with email.";
    return "Something went wrong. Please try again.";
  };

  const doEmail = async () => {
    setErr(""); setOk(""); setEmailErr("");
    if (!isValidEmail(email)) { setEmailErr("Enter a valid email address, such as name@example.com."); return; }
    // Dismiss the keyboard/focus before the auth navigation, so iOS never leaves
    // the page in a focused-input state as the app mounts.
    try { document.activeElement?.blur?.(); } catch {}
    setBusy(true);
    try {
      if (mode === "register") {
        if (!name.trim()) throw { code: "name" };
        const cred = await createUserWithEmailAndPassword(auth, email.trim(), pw);
        await updateProfile(cred.user, { displayName: name.trim() });
        await ensureProfile({ ...cred.user, displayName: name.trim() });
        setOk("Account created! An admin needs to approve you before you can see the board.");
      } else {
        await signInWithEmailAndPassword(auth, email.trim(), pw);
      }
    } catch (e) {
      setErr(e.code === "name" ? "Please enter your name." : friendly(e));
    } finally { setBusy(false); }
  };

  const doGoogle = async () => {
    setErr(""); setOk(""); setBusy(true);
    try { await signInWithPopup(auth, googleProvider); }
    catch (e) { setErr(friendly(e)); }
    finally { setBusy(false); }
  };

  const toggleMode = () => { setMode(m=>m==="register"?"signin":"register"); setErr(""); setOk(""); setEmailErr(""); };
  const doReset = async () => {
    setErr(""); setOk("");
    // Guide, don't scold: if there's no valid email yet, move focus to the email
    // field so it's obvious what to do next (not just a warning appearing).
    if (!isValidEmail(email)) {
      setEmailErr("Enter your email above and we'll send a reset link.");
      emailRef.current?.focus();
      return;
    }
    try { await sendPasswordResetEmail(auth, email.trim()); setOk(`Password reset link sent to ${email.trim()}. Check your inbox.`); }
    catch (e) { setErr(friendly(e)); }
  };
  return (
    <div className="sb-login">
      <div className="sb-loginbox">
        <div className="sb-lbrand">
          <div className="sb-lwordmark"><span className="ifc">IFC</span>Creatives Board</div>
          <div className="sb-tagline">Plan. Create. Review. Publish.</div>
          <p>The home of the IFC Creative Team.</p>
        </div>

        <div className="sb-lcard">
          <div className="sb-lcardhd">{mode === "register" ? "Create your account" : "Welcome back"}</div>
          {err && <div className="sb-lerr">{err}</div>}
          {ok && <div className="sb-lok">{ok}</div>}

          <button className="sb-gbtn" onClick={doGoogle} disabled={busy}>
            <GoogleIcon /> Continue with Google
          </button>
          <div className="sb-ldiv">or with email</div>

          {mode === "register" && (
            <div className="sb-field"><label htmlFor="login-name">Your name</label>
              <input id="login-name" name="name" autoComplete="name" value={name} onChange={(e)=>setName(e.target.value)} placeholder="e.g. John Smith" /></div>
          )}
          <div className="sb-field"><label htmlFor="login-email">Email<span className="sb-req" aria-hidden="true">*</span></label>
            <input id="login-email" name="email" ref={emailRef} type="email" required inputMode="email" autoComplete="username" value={email}
              aria-invalid={emailErr?true:undefined} aria-describedby={emailErr?"login-email-err":undefined}
              onChange={(e)=>{ setEmail(e.target.value); if(emailErr) setEmailErr(""); }} placeholder="you@email.com" />
            {emailErr && <div className="sb-fielderr" id="login-email-err" role="alert">{emailErr}</div>}</div>
          <PasswordField id="login-password" label="Password" required value={pw}
            autoComplete={mode==="register"?"new-password":"current-password"}
            onChange={(e)=>setPw(e.target.value)} onEnter={doEmail}
            labelAction={mode!=="register" && <button type="button" className="sb-fieldlink" onClick={doReset}>Forgot?</button>} />

          <button className="sb-btn sb-lprimary" onClick={doEmail} disabled={busy}>
            {busy ? "Please wait…" : mode === "register" ? "Create account" : "Sign in"}
          </button>

          <div className="sb-lswitch">
            <span>{mode === "register" ? "Already have an account?" : "New to the creative team?"}</span>
            <button className="sb-btn ghost" type="button" onClick={toggleMode}>
              {mode === "register" ? "Sign in instead" : "Create your account"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function GoogleIcon() {
  return (
    <svg className="sb-gicon" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9 3.6l6.7-6.7C35.6 2.6 30.2 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.8 6.1C12.2 13.3 17.6 9.5 24 9.5z"/>
      <path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.1 5.3-4.6 7l7.1 5.5c4.2-3.9 6.7-9.6 6.7-16.6z"/>
      <path fill="#FBBC05" d="M10.4 28.3c-.5-1.4-.7-2.9-.7-4.3s.3-2.9.7-4.3l-7.8-6.1C1 16.6 0 20.2 0 24s1 7.4 2.6 10.4l7.8-6.1z"/>
      <path fill="#34A853" d="M24 48c6.2 0 11.4-2 15.2-5.5l-7.1-5.5c-2 1.3-4.6 2.1-8.1 2.1-6.4 0-11.8-3.8-13.6-9.3l-7.8 6.1C6.5 42.6 14.6 48 24 48z"/>
    </svg>
  );
}

/* ===================================================================
   PENDING APPROVAL
   =================================================================== */
function Pending({ profile }) {
  useEffect(() => setView("pending"), []);
  return (
    <div className="sb-pending">
      <div className="box">
        <div className="sb-lwordmark"><span className="ifc">IFC</span>Creatives Board</div>
        <div className="sb-statuscard">
          <div className="ic" aria-hidden="true"><IdentificationIcon className="hi" /></div>
          <h1>You're on the list, {profile.name.split(" ")[0]}</h1>
          <p>Your account is waiting for an admin to approve it. Once you're in, you'll see
             every reel and poster the team is working on. Hang tight — this usually doesn't take long.</p>
          <div className="sb-btnrow">
            <button className="sb-btn ghost" onClick={signOutClean}>Sign out</button>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ===================================================================
   REJECTED APPLICATION
   The applicant keeps their sign-in but has no access. They can ask for another
   review once the server's date has passed (requestRegistrationReview checks it
   again); on success their profile turns pending and the waiting screen shows.
   Only the applicant-visible message is shown — never an admin's private note.
   =================================================================== */
export function Rejected({ profile, request = (p) => callFunction("requestRegistrationReview", p), now = () => Date.now() }) {
  useEffect(() => setView("rejected"), []);
  const [tick, setTick] = useState(0);
  const st = reapplyState(profile, now());
  const [state, setState] = useState({ busy: false, err: "", sent: false });
  // Set on every mount (StrictMode mounts, unmounts and mounts again in development),
  // so a reply after a real unmount is ignored but a reply after the StrictMode
  // re-mount still lands.
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  // One request at a time, even if the button is pressed twice before React re-renders.
  const inFlight = useRef(false);
  // The button turns on by itself when the date passes while this screen is open.
  useEffect(() => {
    if (st.canRequest || st.after == null) return undefined;
    const t = setTimeout(() => setTick((n) => n + 1), Math.min(Math.max(st.after - now(), 0) + 500, 2147483000));
    return () => clearTimeout(t);
  }, [st.canRequest, st.after, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const ask = async () => {
    if (inFlight.current || state.busy || !st.canRequest) return;
    inFlight.current = true;
    setState({ busy: true, err: "", sent: false });
    try {
      await request({});
      if (mounted.current) setState({ busy: false, err: "", sent: true });
    } catch (e) {
      if (mounted.current) setState({ busy: false, err: registrationErrorText(e, "reapply"), sent: false });
    } finally {
      inFlight.current = false;
    }
  };
  const first = String(profile.name || "").split(" ")[0];
  const message = typeof profile.rejectionMessage === "string" ? profile.rejectionMessage.trim() : "";
  return (
    <div className="sb-pending">
      <div className="box">
        <div className="sb-lwordmark"><span className="ifc">IFC</span>Creatives Board</div>
        <div className="sb-statuscard" aria-labelledby="sb-rejected-t">
          <div className="ic" aria-hidden="true"><InformationCircleIcon className="hi" /></div>
          <h1 id="sb-rejected-t">Your application wasn't approved{first ? `, ${first}` : ""}</h1>
          <p>You don't currently have access to IFC Creatives Board.</p>
          {message && <div className="sb-rejectmsg"><b>Message from the team</b><p dir="auto">{message}</p></div>}
          <p>{st.canRequest ? "You can request another review now." : st.dateText ? `You can request another review after ${st.dateText}.` : "You'll be able to request another review soon."}
            {" "}If you believe this was a mistake, please contact your creative team lead.</p>
          {state.err && <div className="sb-lerr" role="alert">{state.err}</div>}
          {state.sent && <div className="sb-lok" role="status">Request sent. An admin will review your application again.</div>}
          <div className="sb-btnrow">
            <button className="sb-btn" onClick={ask} disabled={!st.canRequest || state.busy || state.sent}
              aria-busy={state.busy} aria-describedby={!st.canRequest ? "sb-rejected-when" : undefined}>
              {state.busy ? "Sending…" : "Request review again"}</button>
            <button className="sb-btn ghost" onClick={signOutClean}>Sign out</button>
          </div>
          {!st.canRequest && <p id="sb-rejected-when" className="sb-visually-hidden">{st.dateText ? `Available after ${st.dateText}.` : "Not available yet."}</p>}
        </div>
      </div>
    </div>
  );
}

/* A removed or disabled account that still has a session open on this device. */
export function NoAccess() {
  useEffect(() => setView("no-access"), []);
  return (
    <div className="sb-pending">
      <div className="box">
        <div className="sb-lwordmark"><span className="ifc">IFC</span>Creatives Board</div>
        <div className="sb-statuscard">
          <div className="ic warn" aria-hidden="true"><ExclamationTriangleIcon className="hi" /></div>
          <h1>This account no longer has access</h1>
          <p>If you think this is a mistake, please contact your creative team lead.</p>
          <div className="sb-btnrow"><button className="sb-btn ghost" onClick={signOutClean}>Sign out</button></div>
        </div>
      </div>
    </div>
  );
}

/* A light page skeleton shown briefly during tab transitions — shimmer rows
   instead of a blank flash. */
/* Drag-to-dismiss for bottom sheets: the sheet follows the finger downward from
   a grab handle, then either flings closed (enough distance or downward
   velocity) or springs back. Pointer/touch based; scrolling is unaffected
   because only the handle starts a drag. */
/* useSheetDrag moved to overlay.jsx (firebase-free) — imported above and shared
   with the extracted NotifPanelShell. */

/* Bounded-concurrency runner: process `items` with at most `size` workers in
   flight at once (a small pool, not one burst of N parallel writes). Preserves
   ordering of side effects per worker; each item's worker is awaited. Used by the
   bulk import so a large CSV doesn't fire hundreds of simultaneous Firestore
   writes (which is a real cause of write backpressure/stalls). */
async function runWritePool(items, worker, size = 4) {
  let next = 0;
  const lanes = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      await worker(items[i], i);
    }
  });
  await Promise.all(lanes);
}

// A short, safe-to-surface label for a failed import write — the Firestore error
// CODE (e.g. "permission-denied", "unavailable"), never raw internals/PII.
function importErrLabel(e) {
  const code = e && (e.code || e.name);
  return code ? String(code) : "write failed";
}

/* ===================================================================
   MAIN BOARD (approved users)
   =================================================================== */
function Board({ profile, isAdmin }) {
  const me = profile;
  const isReviewer = isQA(me);   // QA reviewer → a review-only experience (used by effects below)
  // `users` = the active team (used for assignment, capacity, owner pickers).
  // `allUsers` = everyone incl. pending — admins only, for the approval queue.
  const [usersAll] = useCollection("users", true);
  const users = usersAll.filter(u => u.status === "approved" || u.role === "admin");
  const [allUsers] = useCollection("users", isAdmin);
  const [tasksRaw, tasksLoaded] = useCollection("tasks", true);
  // Titles always DISPLAY in Title Case, whatever the user typed. Formatting
  // here at the source means every downstream surface (cards, modal, search,
  // activity, admin, reminder summaries) inherits it. We keep the untouched
  // original on `_rawTitle` so the editor edits/saves the real value — Firestore
  // is never mutated by presentation formatting (spec #3).
  const tasks = useMemo(() => tasksRaw.map(t =>
    t.title ? { ...t, title: formatContentTitle(t.title), _rawTitle: t.title } : t), [tasksRaw]);
  // THE shared exclusion boundary: every ACTIVE surface (Home, My Day, Workflow,
  // My Work, Team capacity/workload, Search, QA, dashboards, auto-assign) consumes
  // `activeTasks`, so a trashed task can never affect counts, load, or reminders.
  // Only Admin receives the full `tasks` (to render Trash + Restore).
  const activeTasks = useMemo(() => visibleTasks(tasks), [tasks]);
  const [issues] = useCollection("issues", isAdmin); // admin-only (rules)
  const notifSettings = useDoc("settings/notifications", true); // reminder defaults
  const [eventSeries] = useCollection("eventSeries", true); // admin-managed recurring events

  // ---- URL is the source of truth for navigation. Everything below is
  // DERIVED from the current route; setters are navigation actions. ----
  const R = useNav();
  const { nav } = R;
  // The visible top-level screen. On /content/:id the detail sheet renders over
  // Workflow as its natural background; a non-admin on /admin can't be here.
  const tab = nav.screen === "content" ? "board"
    : (nav.screen === "admin" && !isAdmin) ? "home"
    : nav.screen;

  // One-time migration of legacy deep links (?task=, ?tab=&sec=) to canonical
  // URLs, via replace so the legacy URL never lingers in history. Runs before
  // the redirect effect below so a legacy URL is canonicalised, not bounced.
  const migrated = useRef(false);
  const legacy = !migrated.current && migrate(R.location.pathname, R.location.search);
  useEffect(() => {
    if (migrated.current) return;
    migrated.current = true;
    if (legacy) R.replace(legacy.pathname + (legacy.search || ""));
  }, []);

  // Redirects/normalisation (replace, never a new entry): /home → /, the
  // reserved /team/:memberId → /team, unknown → /, and /admin for a non-admin.
  useEffect(() => {
    if (legacy) return;                              // migration handles this tick
    if (nav.redirect && nav.redirect !== R.location.pathname) R.replace(nav.redirect);
    else if (nav.screen === "admin" && !isAdmin) R.replace("/");
    // QA reviewers have no production dashboards — Home / My Day route to Reviews.
    else if (isReviewer && (nav.screen === "home" || nav.screen === "myday")) R.replace("/my-work");
  }, [nav.redirect, nav.screen, isAdmin, isReviewer, R.location.pathname]);

  // Navigation responds immediately: switching tabs renders already-loaded
  // Firestore data, so there is no genuine wait to mask. Real loading is
  // handled where it actually occurs — per-screen skeletons keyed off
  // `tasksLoaded`, and Suspense/ScreenFallback for the lazy Admin chunk. (A
  // former 280ms artificial skeleton delay was removed — it only added latency.)

  // Derived overlay/detail state (read the URL; never stored in parallel).
  const openId = nav.screen === "content" ? nav.contentId : null;
  const editTask = nav.overlay.editor
    ? (nav.overlay.editor.mode === "new" ? "new" : (nav.overlay.editor.id || "new"))
    : null;
  const editPrefill = R.location.state?.composePrefill || null;
  const boardEvent = nav.event
    ? (R.location.state?.eventOcc
        ? { id: nav.event, label: R.location.state.eventOcc.name, annual: R.location.state.eventOcc.annual, name: R.location.state.eventOcc.name }
        : { id: nav.event, label: "Event", annual: false, name: "" })
    : null;
  const searchOpen = nav.overlay.panel === "search";
  const showDrawer = nav.overlay.panel === "profile";
  const notifOpenPanel = nav.overlay.panel === "notifications";
  // Header Search: global app search. Omitted only where the page already shows a
  // prominent Academy search field (the Learn landing and the Academy catalogue);
  // every other page, Learn sub-pages included, keeps it.
  const academySearchOnPage = nav.screen === "learn" && (nav.browse
    ? nav.browse.view !== "categories"   // the catalogue has its own search field; All categories doesn't
    : (!nav.courseId && !nav.guideId && !nav.pathId && !nav.categoryId && !nav.manage && !nav.preview)); // the Learn landing
  // Memoised so its identity changes ONLY when the section changes — otherwise
  // Admin's [secReq] effect would re-fire every render and override the user's
  // in-panel tab clicks (which stay local, non-shareable).
  const adminSecReq = useMemo(() => nav.section ? { sec: nav.section, n: nav.section } : null, [nav.section]);

  // Navigation actions used throughout Board (thin wrappers over useNav).
  const setTab = (t) => R.goScreen(t);
  const setOpenId = (id) => { if (id) R.openContent(id); else R.goBack(); };
  const setEditTask = (t) => {
    if (!t) { R.closeOverlay(); return; }
    if (t === "new") R.openComposeNew();
    else R.openComposeEdit(t.id || t);
  };
  const newForEvent = (prefill) =>
    R.navigateWithState({ pathname: R.location.pathname, search: openComposeNew(R.location.search) }, { composePrefill: prefill });
  const viewEvent = (occ) => R.setEventFilter(occ.eventOccurrenceId, occ);
  const setBoardEvent = (v) => { if (!v) R.clearEventFilter(); };
  const setAdminSecReq = (req) => R.setAdminSection(req?.sec || null);
  // One URL panel at a time: opening a panel while another is open SWAPS it
  // (replace), so closing the new one returns to the page, not the old panel.
  const showPanel = (name) => nav.overlay.panel ? R.replacePanel(name) : R.openPanel(name);
  const setSearchOpen = (v) => v ? showPanel("search") : R.closeOverlay();
  const setShowDrawer = (v) => v ? showPanel("profile") : R.closeOverlay();
  const setNotifOpen = (v) => v ? showPanel("notifications") : R.closeOverlay();
  // The global shortcut listener is registered once; it calls through this ref
  // so it always acts on the CURRENT page (not the one first rendered).
  const openSearchRef = useRef(null);
  openSearchRef.current = () => setSearchOpen(true);
  const notifOpen = notifOpenPanel;

  // A non-URL utility sheet (admin) — stays local, never in history.
  const [editUser, setEditUser] = useState(null);
  const [showReport, setShowReport] = useState(false);

  // Stamp the active screen onto any error/report logged from here.
  useEffect(() => setView(tab), [tab]);

  // Keep the document title in sync with the route (a11y + browser history).
  // A trashed task's title must NOT leak into the browser tab for a non-admin
  // (who only ever sees the safe "unavailable" state). Admins may see it — their
  // recovery notice intentionally names the content they can restore.
  useEffect(() => {
    let ct = null;
    if (openId) {
      const t = tasks.find(t => t.id === openId);
      if (t) ct = !isDeleted(t) ? t.title : (isAdmin ? t.title : null);
    }
    document.title = titleFor(nav, ct);
  }, [nav, openId, tasks, isAdmin]);

  // Route-aware scroll restoration for the single scroll region (.sb-content):
  // new top-level pages start at the top; returning restores the prior offset.
  useScrollRestoration(R.location, nav);

  // A11y: on a genuine PAGE navigation (pathname change, no overlay open), move
  // focus to the main region so keyboard/SR focus is never stranded on a link
  // in the page we just left. Skipped while an overlay is up — the overlay owns
  // focus (its Portal traps it and restores to the trigger on close).
  const contentRef = useRef(null);
  const focusPath = useRef(R.location.pathname);
  useEffect(() => {
    if (focusPath.current === R.location.pathname) return;   // overlay/filter change
    focusPath.current = R.location.pathname;
    if (nav.screen !== "content" && !hasOverlay(nav.overlay))
      contentRef.current?.focus({ preventScroll: true });
  }, [R.location.pathname, nav.screen]);

  // Global search shortcuts: "/" or ⌘K / Ctrl+K from anywhere (but not while
  // typing in a field, so "/" stays usable in inputs).
  useEffect(() => {
    const onKey = (e) => {
      // A component that handles the shortcut itself (e.g. the Academy editor's
      // Ctrl/Cmd+K = insert link) claims it with preventDefault.
      if (e.defaultPrevented) return;
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
      if ((e.key === "k" || e.key === "K") && (e.metaKey || e.ctrlKey)) {
        e.preventDefault(); openSearchRef.current?.();
      } else if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey) {
        e.preventDefault(); openSearchRef.current?.();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const pendingCount = allUsers.filter(u => u.status === "pending").length;
  // The floating New action creates WORKFLOW content. Not on Learn (Academy has its
  // own contextual Add actions) and not on Admin (it has an in-page button).
  const showFab = isAdmin && !isReviewer && tab!=="admin" && tab!=="learn";

  // Notification Center (reads my notifications; backend writes them in Slice 3).
  // `notifOpen` is derived from the URL (?panel=notifications) up top — not
  // stored here. notifSettings/whatsNew/featureReq are minor local sub-dialogs.
  const notif = useNotifications(me.id);
  const [notifSettingsOpen, setNotifSettingsOpen] = useState(false);
  const [whatsNewOpen, setWhatsNewOpen] = useState(false);
  const [featureReqOpen, setFeatureReqOpen] = useState(false);
  // Appearance is chosen inline in the account menu (one tap; no second sheet).
  const [appearancePref, setAppearancePref] = useState(getThemePref());
  useEffect(() => subscribeTheme(() => setAppearancePref(getThemePref())), []);
  const chooseAppearance = (p) => {
    setThemePref(p); setAppearancePref(p);
    if (me?.id) updateDoc(doc(db, "users", me.id), { appearance: p }).catch(() => {});
  };
  // Launch a LOCAL (App-state) modal from a URL-backed panel (Profile OR
  // Notifications): open the destination, then drop the ?panel query with REPLACE
  // (never a Back navigation) — this UNMOUNTS the source panel, so its Portal
  // releases the inert + scroll-lock naturally. Same pathname, other params kept.
  const openLocalFromPanel = (openFn) => { openFn(); R.dismissPanel(); };
  const saveNotifPrefs = async (prefs) => {
    try { await updateDoc(doc(db, "users", me.id), { notifPrefs: prefs }); return true; }
    catch (e) { logIssue({ kind: "error", action: "save notif prefs", message: e.message, code: e.code }); return false; }
  };
  // Foreground push → brief toast (the bell also updates live via onSnapshot).
  const [toast, setToast] = useState(null);
  useEffect(() => {
    // listenForeground returns a synchronous cleanup (the messaging chunk loads in
    // the background; the subscription tears down correctly even on a fast unmount).
    const unsub = listenForeground((payload) => {
      const n = (payload && payload.notification) || {};
      setToast(n.title || "New notification");
      setTimeout(() => setToast(null), 4000);
    });
    return unsub;
  }, []);

  // Global action-feedback banner. Shows what's happening in the background:
  //   kind "pending" → persistent "Creating…/Saving…/Deleting…" (no auto-dismiss)
  //   kind "ok"/"err" → result, auto-dismisses; may carry an action (e.g. "View").
  // Fades in on show and out before unmounting, so re-triggers don't snap.
  // The toast is a value now: the parent just SETS it; <SaveBanner> owns the
  // auto-dismiss timers + pause-on-hover/focus, so those behaviors are wired to the
  // rendered element (no orphaned helpers). { msg, kind, action } | null.
  const [banner, setBanner] = useState(null);
  const showPending = (msg) => setBanner({ msg, kind: "pending", action: null });
  const flashBanner = (msg, kind = "ok", action = null) => setBanner({ msg, kind, action });

  // Keep this device's FCM token alive. Tokens rotate/expire and stale ones get
  // pruned server-side; re-registering silently on each load (only when the user
  // already granted permission) prevents "push stops arriving even though the UI
  // says it's on." No prompt — enabling push is still an explicit opt-in.
  useEffect(() => { if (me?.id) refreshPushToken(me.id); }, [me?.id]);

  // Apply the appearance preference saved on the profile (so it follows the user
  // across devices). localStorage already handled the pre-auth / flash-free boot;
  // this only re-applies when Firestore disagrees. Never writes back here.
  useEffect(() => {
    const p = me?.appearance;
    if ((p === "system" || p === "light" || p === "dark") && p !== getThemePref()) setThemePref(p);
  }, [me?.appearance]);

  // Navigation model (v1.1.2): outline icon at rest, solid when active.
  // Mobile bottom nav = the 4 main destinations + Profile (Team/Admin live in
  // the profile sheet); desktop sidebar shows Main + Management groups.
  // Outline icons throughout (active state = colour + soft background).
  const navIco = (Out) => <Out className="hi hi-nav" aria-hidden="true" />;
  // QA reviewers get a REVIEW-centric app: their queue leads, then a read-only
  // review-filtered Workflow — no production dashboards (Home / My Day).
  // Prefetch the Learn code once the shell has settled (idle time, a few
  // seconds after load), so the first Learn visit doesn't wait for it.
  useEffect(() => {
    const t = setTimeout(() => {
      if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(prefetchAcademy, { timeout: 5000 });
      else prefetchAcademy();
    }, 2500);
    return () => clearTimeout(t);
  }, []);
  const mainNav = isReviewer
    ? [
        { id:"mine",  label:"Reviews",  ico:()=>navIco(ClipboardDocumentCheckIcon) },
        { id:"board", label:"Workflow", ico:()=>navIco(ViewColumnsIcon) },
        { id:"learn", label:"Learn",    ico:()=>navIco(AcademicCapIcon) },
      ]
    : [
        { id:"home",  label:"Home",    ico:()=>navIco(HomeIcon) },
        { id:"myday", label:"My Day",  ico:()=>navIco(ClockIcon) },
        { id:"board", label:"Workflow", ico:()=>navIco(ViewColumnsIcon) },
        { id:"mine",  label:"My Work", ico:()=>navIco(ClipboardDocumentListIcon) },
        { id:"learn", label:"Learn",   ico:()=>navIco(AcademicCapIcon) },
      ];
  const mgmtNav = [
    { id:"team", label:"Team", ico:()=>navIco(UserGroupIcon) },
    ...(isAdmin ? [{ id:"admin", label:"Admin", badge: pendingCount, ico:()=>navIco(Cog6ToothIcon) }] : []),
  ];

  // Desktop sidebar: one shared active indicator that glides between items.
  // We measure the active button's position (robust to the Management group
  // gap + the 900–1139px icon-collapse) and drive a CSS-transitioned pill —
  // same "sliding indicator" language as the mobile bottom nav, no JS animation
  // library. Runs before paint so there's no first-mount slide.
  const navRef = useRef(null);
  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const place = () => {
      const active = nav.querySelector("button.on");
      if (!active) { nav.style.setProperty("--ind-o", "0"); return; }
      nav.style.setProperty("--ind-y", active.offsetTop + "px");
      nav.style.setProperty("--ind-h", active.offsetHeight + "px");
      nav.style.setProperty("--ind-o", "1");
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [tab, isAdmin, isReviewer, pendingCount]);   // isReviewer: the nav items change when the QA flag does (live profile)

  /* ---- task writes ---- */
  // edit (existing tasks only): { baseline, force } from the editor — see src/taskEdit.js.
  const saveTask = async (t, edit = {}) => {
    const creating = !t.id;
    showPending(creating ? "Creating content…" : "Saving changes…");
    let unresolved = [];
    try {
      let newId = t.id;
      if (t.id) {
        // Write ONLY the fields the admin changed, planned against the CURRENT document in a
        // transaction: concurrent links, blockers, reactions, transitions and assignment
        // changes by others are kept, and a field both people changed is a conflict.
        const ref = doc(db, "tasks", t.id);
        const plan = await runTransaction(db, async (tx) => {
          const snap = await tx.get(ref);
          const p = planTaskEdit(snap.exists() ? snap.data() : null, edit.baseline || editorSnapshot(t), t, users,
            { force: edit.force || [], defaultReminders: notifSettings?.defaultReminders });
          if (p.ok && !p.noop) tx.update(ref, { ...p.update, updatedAt: serverTimestamp() });
          return p;
        });
        if (!plan.ok) {
          const err = new Error(plan.reason);
          err.code = `task-edit/${plan.reason}`; err.conflicts = plan.conflicts || [];
          throw err;
        }
        if (plan.noop) { setEditTask(null); flashBanner("No changes to save", "ok"); return; }
        unresolved = plan.unresolved;
      } else {
        // Stamp STABLE assignment identity (ownerUid / support[].uid / assigneeUids) from
        // the current team roster. Duplicate or unmatched names are left unresolved and
        // surfaced — never silently mapped to the wrong person (an admin can fix the name).
        const r = withAssigneeUids(t, users);
        const stamped = r.task; unresolved = r.unresolved;
        const ref = await addDoc(collection(db, "tasks"), {
          ...stamped, comments: [], reactions: {}, activity: [activityEntry("created", me.name)],
          createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
        });
        newId = ref.id;
      }
      setEditTask(null);
      if (unresolved.length) {
        const names = [...new Set(unresolved.map((u) => u.name))].join(", ");
        flashBanner(`Saved. Couldn't match to a team member: ${names}. An admin should confirm the assignment.`, "err");
      } else if (creating) flashBanner("Content created", "ok", { label: "View", onClick: () => setOpenId(newId) });
      else flashBanner("Changes saved", "ok");
    } catch (e) {
      const code = String((e && e.code) || "");
      if (code === "task-edit/conflict") flashBanner("Someone else changed this content while you were editing — review the highlighted fields.", "err");
      else if (code === "task-edit/trashed" || code === "task-edit/gone") flashBanner("This content was moved to Trash or deleted — your changes were not saved.", "err");
      else if (code.includes("permission-denied")) flashBanner("You no longer have permission to make these changes — your edits are still in the form.", "err");
      else if (code.includes("unavailable") || code.includes("failed-precondition")) flashBanner("Couldn't reach the server — your edits are still in the form. Try again when you're back online.", "err");
      else flashBanner("Couldn't save — please try again.", "err");
      throw e;   // let the editor keep the form open and reset its saving state
    }
  };
  // Wrap a mutation with consistent feedback: an optional "in progress" banner
  // while it runs, then a success (or error) banner.
  const withFeedback = async (p, okMsg, pendingMsg) => {
    if (pendingMsg) showPending(pendingMsg);
    try { await p; flashBanner(okMsg, "ok"); }
    catch (e) { flashBanner("Something went wrong — please try again.", "err"); throw e; }
  };

  // SOFT-DELETE (Trash): routine content deletion moves the task to Trash instead
  // of destroying it — a server-persisted, concurrency-safe change that PRESERVES
  // the task's real status/fields so Restore returns the exact prior state.
  // Transactional so it's idempotent (re-trashing a trashed task is a no-op) and a
  // stale client can't clobber newer data. Returns a summary; NO optimistic claim.
  const trashTask = (id) => runTransaction(db, async (tx) => {
    const ref = doc(db, "tasks", id);
    const snap = await tx.get(ref);
    if (!snap.exists()) return { ok: false, reason: "gone" };
    if (snap.data().deletedAt) return { ok: true, already: true };   // idempotent
    tx.update(ref, {
      deletedAt: serverTimestamp(), deletedBy: me.id, deletedByName: me.name,
      updatedAt: serverTimestamp(),
    });
    return { ok: true };
  });
  // RESTORE from Trash: remove the deletion markers with real field-deletion (not
  // ambiguous empty strings). Transactional + idempotent (restoring an active task
  // is a no-op). Only admins reach this (UI-gated + rules: deletedAt isn't in the
  // member update allowlist).
  const restoreTask = (id) => runTransaction(db, async (tx) => {
    const ref = doc(db, "tasks", id);
    const snap = await tx.get(ref);
    if (!snap.exists()) return { ok: false, reason: "gone" };
    if (!snap.data().deletedAt) return { ok: true, already: true };  // already active
    tx.update(ref, {
      deletedAt: deleteField(), deletedBy: deleteField(), deletedByName: deleteField(),
      updatedAt: serverTimestamp(),
    });
    return { ok: true };
  });

  // Move content to Trash + a REAL-restore Undo. Feedback is only shown AFTER the
  // server transaction resolves (never optimistic). The toast's Undo runs a real
  // restore; Trash (Admin) is the durable recovery path if the toast is missed.
  const undoTrash = async (id) => {
    showPending("Restoring…");
    try {
      const res = await restoreTask(id);
      if (!res || !res.ok) { flashBanner("Couldn't restore — it's still in Trash.", "err"); return; }
      flashBanner("Content restored", "ok");
    } catch { flashBanner("Couldn't restore — it's still in Trash.", "err"); }
  };
  const moveToTrash = async (task) => {
    const id = typeof task === "string" ? task : task && task.id;
    if (!id) return;
    if (openId === id) setOpenId(null);            // close the detail if it's open
    showPending("Moving to Trash…");
    try {
      const res = await trashTask(id);
      if (!res || !res.ok) { flashBanner("Couldn't move to Trash — please try again.", "err"); return res; }
      flashBanner("Content moved to Trash", "ok", { label: "Undo", onClick: () => undoTrash(id) });
      return res;
    } catch { flashBanner("Couldn't move to Trash — please try again.", "err"); }
  };

  // (No admin "Mark posted" shortcut: forcing Posted out of the normal
  // Ready-to-Post→Posted step is an exceptional jump and must go through the
  // Administrative override panel — with a real reason and confirmation — not a
  // one-click canned-reason action. Normal posting uses the guided workflow.)

  // Duplicate = fresh copy at the start of the workflow, no produced artifacts.
  const duplicateTask = (task) => {
    const { id, _rawTitle, comments, reactions, activity, createdAt, updatedAt,
            caption, postLink, links, blockedOn, ...rest } = task;
    return withFeedback(addDoc(collection(db, "tasks"), {
      ...rest, title: `Copy of ${_rawTitle ?? task.title}`, status: "Planned",
      caption: "", postLink: "", links: {}, blockedOn: "",
      comments: [], reactions: {}, activity: [activityEntry("created", me.name)],
      createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
    }), "Content duplicated", "Duplicating content…");
  };
  // Bulk import — data-safe + idempotent.
  //   rows: [{ key, id, task, fingerprint, source }] — `id` is a DETERMINISTIC
  //   document id (SHA-256 of row content, see buildRowKeys), so a row always
  //   targets the same doc. Before writing we
  //   getDoc(id): if it already exists (a prior attempt whose ack was lost, or a
  //   re-uploaded identical CSV) we count it succeeded WITHOUT writing again — so
  //   a retry can never create a duplicate, and we never hit the strict `update`
  //   rule. Writes run with BOUNDED CONCURRENCY (see runWritePool) instead of all
  //   at once, and report DETERMINATE progress + per-row results as each settles.
  //   A slow write is left `pending` (never marked failed); only a definitive
  //   error marks a row `failed`, and only failed rows are retryable.
  const importTasks = (rows, onProgress) => {
    const total = rows.length;
    const results = rows.map((r) => ({ key: r.key, status: "pending", id: r.id, error: null }));
    let done = 0, failed = 0;
    const emit = () => onProgress?.({ done, failed, total, results: results.map((x) => ({ ...x })) });
    emit();
    const writeOne = async (r, i) => {
      const ref = doc(db, "tasks", r.id);
      try {
        const snap = await getDoc(ref);
        if (snap.exists()) {
          // A doc already lives at this deterministic id. Only skip it as an
          // idempotent success if its stored fingerprint MATCHES this row; a
          // mismatch means a different row collided onto the id — never mark that
          // succeeded (it would silently drop a distinct task).
          const cls = classifyExisting(snap.data(), r);
          results[i] = cls === "match"
            ? { key: r.key, status: "succeeded", id: r.id, error: null }
            : { key: r.key, status: "failed", id: r.id, error: "import identity conflict" };
          cls === "match" ? done++ : failed++;
          emit();
          return;
        }
        await setDoc(ref, {
          ...r.task, comments: [], reactions: {},
          importKey: r.key, importFp: r.fingerprint, importSource: r.source ?? null,
          createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
        });
        results[i] = { key: r.key, status: "succeeded", id: r.id, error: null };
        done++;
      } catch (e) {
        results[i] = { key: r.key, status: "failed", id: r.id, error: importErrLabel(e) };
        failed++;
      }
      emit();
    };
    return runWritePool(rows, writeOne, 4).then(() => ({
      total, ok: done, failed, results: results.map((x) => ({ ...x })),
    }));
  };

  // Map a destination status → the activity-timeline event type.
  const eventType = (status) => ({
    "In Progress":"started", "In Review":"qa_sent", "Approved":"approved",
    "Changes Requested":"changes_requested", "Ready to Post":"ready", "Posted":"posted",
  }[status] || "status");
  // CONCURRENCY-SAFE workflow advance. Re-reads the task INSIDE a transaction and
  // delegates the idempotent/stale/links/append decision to the SHARED core
  // (planTransition) — the identical implementation the emulator concurrency test
  // drives, so there is no simulation drift. Two simultaneous actions can't lose or
  // duplicate history: the loser's write is either retried by Firestore on the write
  // conflict or refused by the rules (it was planned from the pre-race state); either
  // way it is re-run (retryTransitionOnce), re-reads the winner's status, and
  // planTransition returns an idempotent no-op. The appended
  // entry carries the caller's uid + name + ACTION-SPECIFIC capability + type; the
  // required-link precondition (submit → In Review) is enforced here AND at the rules
  // boundary.
  const advanceTask = (taskId, opts) => retryTransitionOnce(() =>
    runTransaction(db, async (tx) => {
      const ref = doc(db, "tasks", taskId);
      const snap = await tx.get(ref);
      const actor = { uid: me.id, name: me.name, cap: workflowCapability(me, opts.kind) };
      const plan = planTransition(snap.exists() ? snap.data() : null, { ...opts, actor });
      if (!plan.ok) return plan;
      if (plan.idempotent) return plan;
      tx.update(ref, {
        ...plan.update,
        ...(plan.archive ? { archivedAt: serverTimestamp() } : {}),
        updatedAt: serverTimestamp(),
      });
      return { ok: true };
    }));
  const runAdvance = async (taskId, opts, okMsg) => {
    showPending("Saving…");
    try {
      const res = await advanceTask(taskId, opts);
      if (res && res.idempotent) { flashBanner(`Already ${res.current}.`, "ok"); return res; }
      if (!res || !res.ok) {
        flashBanner(res && res.reason === "links" ? "This content is missing a valid required link — add it before it can move forward."
          : res && res.reason === "invalid-link" ? `The ${LINK_FIELDS[res.key] || "content"} link isn't a valid URL — fix it before moving forward.`
          : res && res.reason === "stale" ? `Already moved to ${res.current} by someone else — refresh to continue.`
          : res && res.reason === "trashed" ? "This content is in Trash — restore it first."
          : "That content no longer exists.", "err");
        return res;
      }
      flashBanner(okMsg, "ok");
      return res;
    } catch (e) {
      const why = classifySaveError(e);
      flashBanner(why === "permission" ? "You don't have permission to do that any more."
        : why === "unavailable" ? "Couldn't reach the server — nothing was changed. Try again when you're back online."
        : "Something went wrong — please try again.", "err");
      return { ok: false, reason: "error" };
    }
  };
  // Status change that a legal transition permits (assignee/QA/captions per the rules).
  const setStatus = (task, status) => runAdvance(task.id, { fromStatus: task.status, toStatus: status, kind: eventType(status) }, `Moved to ${status}`);
  // The guided workflow action (Start work / Submit for QA / Mark ready / Posted).
  // `extra` carries links / caption / postLink when the step requires them.
  // `linkEdits` = the user's unsaved content-link edits, merged onto the links read in the
  // transaction (planTransition) — never a whole links map from client state.
  const runWorkflow = (task, action, extra = {}, linkEdits) => runAdvance(task.id, { fromStatus: task.status, toStatus: action.to, kind: action.kind, extra, linkEdits }, `Moved to ${action.to}`);
  // QA "request changes": the QA decision (qa === true only — the rules enforce it).
  const qaRequestChanges = (task, note) => runAdvance(task.id, { fromStatus: task.status, toStatus: "Changes Requested", kind: "changes_requested", note }, "Changes requested");
  // Administrative override — a server-controlled callable, NOT a client status
  // write. The normal client path denies an admin the In Review→Approved /
  // Changes Requested transition, so this is the ONLY admin route to it; the server
  // records an explicit admin_override audit event + activity with its own
  // attribution and timestamp. Never presented as a QA decision.
  const adminOverride = (task, { toStatus, reason, requestedChanges }) => withFeedback(
    callFunction("adminOverrideStatus", { taskId: task.id, toStatus, reason, requestedChanges }).then((r) => r && r.data),
    `Administratively moved to ${toStatus}`);
  // Collaborative fields any approved member can set from a task's detail view.
  // Both RETURN the write promise: the detail view shows "Saved" only once the server has
  // accepted the write, and reports a rejection. A link is written per key (links.<key>),
  // so a concurrent edit to another link is never overwritten.
  const setBlocked = (id, blockedOn) =>
    updateDoc(doc(db, "tasks", id), { blockedOn, updatedAt: serverTimestamp() });
  const setLinkField = (id, key, value) => {
    if (!LINK_KEYS.includes(key)) return Promise.reject(new Error(`unknown link field ${key}`));
    return updateDoc(doc(db, "tasks", id), { [`links.${key}`]: value, updatedAt: serverTimestamp() });
  };
  // Comments live in the tasks/{id}/comments subcollection (the canonical store).
  // The author is the trusted signed-in uid — never a client-supplied name — and
  // the timestamp is server-set; rules reject anything else.
  // meta = { mentions:[uid], mentionNames:[string], mentionAll:bool } from the
  // composer (already deduped + aligned + reconciled with the visible draft text).
  // UIDs are the identity the server re-validates + notifies; mentionNames records
  // the exact selected text so highlighting survives a later display-name change;
  // mentionAll is the group token the trigger expands from the task's assignees.
  const addComment = (task, txt, meta = {}) => {
    const mentions = (Array.isArray(meta.mentions) ? meta.mentions : []).slice(0, 20);
    const mentionNames = (Array.isArray(meta.mentionNames) ? meta.mentionNames : []).slice(0, 20);
    // Rendering-only token positions [start,end,…] in `txt` — so a mention still
    // highlights after its trailing space is deleted (@Tofunmihey). NEVER an
    // identity source; the trigger notifies from `mentions`/`mentionAll` only.
    const mentionRanges = (Array.isArray(meta.mentionRanges) ? meta.mentionRanges : []).slice(0, 42);
    const body = { uid: me.id, who: me.name, txt, tm: serverTimestamp(), mentions };
    if (mentionNames.length) body.mentionNames = mentionNames;   // omit empties → keep legacy docs minimal
    if (mentionRanges.length) body.mentionRanges = mentionRanges;
    if (meta.mentionAll) body.mentionAll = true;
    return withFeedback(addDoc(collection(db, "tasks", task.id, "comments"), body), "Note posted");
  };
  // Reactions are a read-modify-write on one shared map, so concurrent taps from
  // different people would clobber each other. Run it in a transaction: Firestore
  // retries on a conflicting write, so every toggle survives.
  const toggleReact = (task, emo) => runTransaction(db, async (tx) => {
    const ref = doc(db, "tasks", task.id);
    const snap = await tx.get(ref);
    if (!snap.exists()) return;
    const r = { ...(snap.data().reactions || {}) };
    const arr = new Set(r[emo] || []);
    arr.has(me.name) ? arr.delete(me.name) : arr.add(me.name);
    r[emo] = [...arr];
    tx.update(ref, { reactions: r, updatedAt: serverTimestamp() });
  });
  // Bulk auto-assign runs on the trusted backend: the client suggests the crew
  // (heuristic only), the server validates every assignment and applies them in
  // bounded resumable chunks, returning explicit applied/skipped counts.
  const autoAll = async () => {
    const targets = activeTasks.filter(t => !(t.support && t.support.length) && t.status !== "Posted");
    if (!targets.length) { flashBanner("Nothing to auto-assign right now."); return; }
    const assignments = targets.map(t => ({ taskId: t.id, support: autoAssign(t, users, activeTasks) }));
    showPending("Auto-assigning crew…");
    try {
      const { data } = await callFunction("bulkAssign", { opId: `auto_${Date.now()}`, assignments });
      flashBanner(data.failed
        ? `Assigned ${data.applied} · ${data.failed} skipped`
        : `Auto-assigned crew to ${data.applied} task${data.applied !== 1 ? "s" : ""}`);
    } catch (e) { flashBanner("Couldn't auto-assign crew — please try again.", "err"); }
  };
  const autoOne = (task) => {
    const support = autoAssign(task, users, activeTasks);   // support entries carry uids
    return withFeedback(
      updateDoc(doc(db, "tasks", task.id),
        { support, assigneeUids: computeAssigneeUids({ ...task, support }), updatedAt: serverTimestamp() }),
      "Crew auto-assigned", "Assigning crew…");
  };

  /* ---- user writes ---- */
  // Edit / approve a profile: only the changed fields, checked against the CURRENT profile in
  // a transaction (src/userEdit.js). Throws a coded error the editor shows; the editor stays
  // open with everything typed until the save is confirmed.
  const saveUserProfile = async (id, { baseline, payload, approve = false, expectedRound = null }) => {
    const activeAdmins = (users || []).filter((x) => x.role === "admin" && x.status === "approved" && x.disabled !== true).length;
    const res = await runTransaction(db, async (tx) => {
      const ref = doc(db, "users", id);
      const snap = await tx.get(ref);
      const plan = planUserSave({ current: snap.exists() ? snap.data() : null, baseline, payload, approve, activeAdmins, expectedRound });
      if (!plan.ok) throw Object.assign(new Error(plan.message), { code: plan.code });
      const write = approve ? { ...plan.patch, status: "approved" } : plan.patch;
      if (Object.keys(write).length) tx.update(ref, write);
      return { changed: Object.keys(write).length > 0 };
    });
    setEditUser(null);
    flashBanner(approve ? "Member approved" : res.changed ? "Team member updated" : "No changes to save", "ok");
  };
  // Registration decisions are server callables (functions/registration.js), each in a
  // transaction that refuses a stale decision (someone else already approved, rejected
  // or removed the person). A failure is THROWN in words, so the confirmation dialog
  // stays open, shows why and can be retried (src/registration.js).
  //   reject: the application is rejected; sign-in stays on; they may ask again later.
  //   block:  rejected AND the account removed (the removal saga: sign-in disabled).
  const registrationActions = makeRegistrationActions({ call: callFunction, flash: (msg) => flashBanner(msg, "ok") });
  // Team removal: runs the server-side removal saga (tombstone + Auth DISABLE +
  // chunked task detachment + audit). The client never mutates tasks or deletes the
  // profile directly — that's all trusted backend work. NOTE: this is recoverable in
  // theory (the Auth account is disabled, not deleted) but NOT operationally
  // reversible — there is no restore callable and email/prefs are stripped.
  const removeUserWithTasks = async (user, { mode, target } = {}) => {
    const call = (p) => callFunction("removeUser", p);
    let res = null;
    await withFeedback(
      call({ targetUid: user.id, expectedStatus: "approved", policy: { mode: mode || "unassign", reassignToUid: mode === "reassign" ? target : undefined } }).then((r) => { res = r; }),
      "Removed from team", "Removing from team…");
    // The chosen person could no longer take the work by the time it was moved
    // (server re-check): their tasks were left needing an owner instead.
    const fallback = res && res.data && res.data.reassignFallback;
    if (fallback) flashBanner(`Removed from team. Their tasks were left unassigned: ${fallback.replace(/\.$/, "")}.`, "err");
  };

  /* ---- bulk-assign imported "Pending" tasks to a newly-matched user ---- */
  const assignSuggested = async (user) => {
    // Suggested assignment is active business logic — a trashed pending-import
    // task must never be matched or reassigned.
    const matches = pendingMatches(user, activeTasks);
    if (!matches.length) return;
    await withFeedback(Promise.all(matches.map((t) => {
      const u = applyAssignment(t, user);   // fills Pending slots + stamps uids
      return updateDoc(doc(db, "tasks", t.id),
        { owner: u.owner, ownerUid: u.ownerUid || "", ownerSuggested: u.ownerSuggested || "",
          support: u.support, assigneeUids: u.assigneeUids || [], updatedAt: serverTimestamp() });
    })), `Assigned ${matches.length} task${matches.length!==1?"s":""}`, "Assigning tasks…");
  };

  /* ---- issue log (admin triage) ---- */
  const resolveIssue = (id, status) =>
    withFeedback(updateDoc(doc(db, "issues", id), { status }), status==="resolved"?"Issue resolved":"Issue reopened");

  const openTask = tasks.find(t => t.id === openId);
  // A deep link (or a live update) can land on trashed content. Never render the
  // normal editable detail for it: admins get a recovery notice with Restore;
  // everyone else gets the same "unavailable" dead-end as truly missing content.
  const openTrashed = !!(openTask && isDeleted(openTask));
  const openVisible = openTask && !openTrashed;   // the only case that opens TaskDetail
  // Editor target resolves from ACTIVE tasks only — a trashed id yields undefined,
  // so the editor overlay simply never opens on Trash (see the render guard below).
  const liveEditObj = editTask && editTask !== "new" ? activeTasks.find(t => t.id === editTask) : null;
  // If the task is trashed (or deleted) while its editor is OPEN, keep the editor mounted on
  // the last known copy so the admin's input isn't lost; saving is then refused with a notice.
  // Only an editor that was already open for this id can be kept — a deep link to a trashed
  // task still never opens one.
  const lastEditObj = useRef(null);
  if (liveEditObj) lastEditObj.current = liveEditObj;
  else if (!lastEditObj.current || lastEditObj.current.id !== editTask) lastEditObj.current = null;
  const editTaskObj = liveEditObj || lastEditObj.current;
  const editTaskGone = !!editTaskObj && !liveEditObj;

  // Admin quick-actions available on every task card + the detail sheet.
  const taskAdmin = useMemo(() => isAdmin ? {
    onEdit: (t) => { setOpenId(null); setEditTask(t); },
    onDuplicate: (t) => duplicateTask(t),
    onDelete: (t) => moveToTrash(t),
  } : null, [isAdmin, openId, me]);

  return (
    <TaskAdminContext.Provider value={taskAdmin}>
    <div className="sb-root">
      <div className="sb-shell">
        <a href="#sb-main" className="sb-skip">Skip to main content</a>
        <aside className="sb-side">
          <div className="sb-sbrand">
            <span className="sb-brandtext"><span className="ifc">IFC</span>Creatives Board</span></div>
          <button className="sb-searchbtn" onClick={()=>setSearchOpen(true)} aria-label="Search">
            <span className="ico"><MagnifyingGlassIcon className="hi hi-sm" aria-hidden="true"/></span><span className="lbl">Search…</span><kbd className="sb-kbd">/</kbd>
          </button>
          <nav className="sb-snav" aria-label="Main" ref={navRef}>
            <span className="sb-snav-ind" aria-hidden="true" />
            {mainNav.map(n => (
              <button key={n.id} className={tab===n.id?"on":""} onClick={()=>setTab(n.id)} aria-current={tab===n.id?"page":undefined}
                onPointerEnter={n.id==="learn"?prefetchAcademy:undefined} onFocus={n.id==="learn"?prefetchAcademy:undefined}>
                <span className="ico">{n.ico(tab===n.id)}</span><span className="lbl">{n.label}</span>
                {n.badge>0 && <span className="pill">{n.badge}</span>}
              </button>
            ))}
            <div className="sb-navgroup lbl">Management</div>
            {mgmtNav.map(n => (
              <button key={n.id} className={tab===n.id?"on":""} onClick={()=>setTab(n.id)} aria-current={tab===n.id?"page":undefined}
                onPointerEnter={n.id==="learn"?prefetchAcademy:undefined} onFocus={n.id==="learn"?prefetchAcademy:undefined}>
                <span className="ico">{n.ico(tab===n.id)}</span><span className="lbl">{n.label}</span>
                {n.badge>0 && <span className="pill">{n.badge}</span>}
              </button>
            ))}
          </nav>
          {isAdmin && !isReviewer && <button className="sb-newbtn" onClick={()=>setEditTask("new")} aria-label="New content">
            <PlusIcon className="hi" aria-hidden="true"/><span className="lbl">New content</span></button>}
          {/* Personal area: Notifications, then Profile, then the quiet Report link. */}
          <div className="sb-sfoot">
            <button className="sb-report" onClick={()=>setNotifOpen(true)} aria-label="Notifications">
              <span className="sb-bellwrap"><BellIcon className="hi hi-sm" aria-hidden="true"/>
                <HeaderBadge count={notif.unread} /></span>
              <span className="lbl">Notifications</span>
            </button>
            {/* The same account menu as the mobile avatar (appearance, notification
                preferences, Team/Admin, help, sign out) */}
            <button className="sb-suser sb-suserbtn" onClick={()=>setShowDrawer(true)} aria-label="Open account menu" aria-haspopup="dialog" aria-expanded={showDrawer} title="Account and settings">
              <span className="sb-av" style={{width:34,height:34,fontSize:12}}>{initials(me.name)}</span>
              <span className="lbl"><div className="nm">{me.name}</div><div className="rl">{isAdmin?"Admin":"Member"}</div></span>
              <ChevronRightIcon className="chev lbl hi hi-sm" aria-hidden="true"/>
            </button>
            <button className="sb-quietlink lbl" onClick={()=>setShowReport(true)}>Report an issue</button>
          </div>
        </aside>

        <div className="sb-main">
          {/* Mobile header: brand, then Search (except on Learn pages that already
              have an Academy search field), Notifications (the inbox) and the avatar,
              which opens the one account menu. The pending-approvals count rides on
              the avatar, apart from the bell. The full name shows where it fits;
              narrow phones get the compact IFC mark. */}
          <header className="sb-top">
            <span className="brand"><span className="brandwm" aria-label="IFC Creatives Board"><span className="ifc-sm">IFC</span><span className="brandname" aria-hidden="true">Creatives Board</span></span></span>
            <div className="sb-topactions">
              {!academySearchOnPage && <button className="sb-hbtn" onClick={()=>setSearchOpen(true)} aria-label="Search"><MagnifyingGlassIcon className="hi" aria-hidden="true"/></button>}
              <button className="sb-hbtn sb-bellbtn" onClick={()=>setNotifOpen(true)}
                aria-label={notif.unread>0?`Notifications, ${notif.unread} unread`:"Notifications"}>
                <BellIcon className="hi" aria-hidden="true"/>
                <HeaderBadge count={notif.unread} />
              </button>
              <button className="sb-avbtn" onClick={()=>setShowDrawer(true)} aria-haspopup="dialog" aria-expanded={showDrawer}
                aria-label={isAdmin && pendingCount>0 ? `Open account menu. ${pendingCount} account${pendingCount===1?"":"s"} waiting for approval` : "Open account menu"}>
                <span className="sb-av">{initials(me.name)}</span>
                {isAdmin && <HeaderBadge count={pendingCount} />}
              </button>
            </div>
          </header>

          <main id="sb-main" role="main" className={"sb-content"+(["home","board","team","admin","learn"].includes(tab)?" wide":"")+(showFab?" has-fab":"")} ref={contentRef} tabIndex={-1}>
            <BetaBanner onReport={()=>setShowReport(true)} />
            <UpdateBanner />
            <div className="sb-pageshow">
            {tab==="home"  && <Home tasks={activeTasks} tasksLoaded={tasksLoaded} users={users} me={me} goTab={setTab} isAdmin={isAdmin} onNewForEvent={newForEvent} onViewEvent={viewEvent} openTask={setOpenId} eventSeries={eventSeries} />}
            {tab==="myday" && <MyDay tasks={activeTasks} me={me} openTask={setOpenId} goTab={setTab} />}
            {tab==="board" && <BoardList tasks={activeTasks} openTask={setOpenId} me={me} isAdmin={isAdmin} eventFilter={boardEvent} onClearEventFilter={()=>setBoardEvent(null)} urlFilter={nav.filter} />}
            {tab==="mine"  && <Mine tasks={activeTasks} me={me} openTask={setOpenId} />}
            {tab==="team"  && <Team tasks={activeTasks} users={users} />}
            {tab==="learn" && (
              <ChunkBoundary label="Learn">
                <Suspense fallback={<ScreenFallback label="Learn" />}>
                  <Academy me={me} users={users} isAdmin={isAdmin} nav={nav} R={R} />
                </Suspense>
              </ChunkBoundary>
            )}
            {tab==="admin" && isAdmin && (
              <ChunkBoundary label="Admin">
                <Suspense fallback={<ScreenFallback label="Admin" />}>
                  <Admin me={me} users={allUsers} tasks={activeTasks} trashed={trashedTasks(tasks)} teamUsers={users} issues={issues} eventSeries={eventSeries}
                    secReq={adminSecReq} focusUser={nav.user}
                    onEditUser={setEditUser} onEditTask={setEditTask}
                    onRejectApplication={registrationActions.reject} onBlockApplication={registrationActions.block} onReconsiderApplication={registrationActions.reconsider} onFinishRemoval={registrationActions.finishRemoval} onRemoveUser={removeUserWithTasks} onDeleteTask={moveToTrash} onRestoreTask={restoreTask}
                    onDuplicateTask={duplicateTask} onOpenTask={setOpenId}
                    onAutoAll={autoAll} onAutoOne={autoOne} onImport={importTasks} onResolveIssue={resolveIssue}
                    onAssignSuggested={assignSuggested} onNewForEvent={newForEvent} />
                </Suspense>
              </ChunkBoundary>
            )}
            </div>
          </main>

          {/* Reserved bottom dock (mobile only, hidden >=900px): the nav and the
              New action live in real layout space at the end of the flex column,
              so .sb-content ends ABOVE them and neither ever floats over content.
              Admin has its own in-page "New content" button; QA reviewers never
              create content — so the FAB row only renders when it's genuinely used. */}
          <div className="sb-dock">
            {showFab && (
              <div className="sb-fabrow">
                <button className="sb-fab" onClick={()=>setEditTask("new")} aria-label="New content"><PlusIcon className="hi hi-nav" aria-hidden="true"/></button>
              </div>
            )}
            <nav className={"sb-nav"+(mainNav.some(n=>n.id===tab)?"":" noactive")} aria-label="Main" style={{ "--nav-i": Math.max(0, mainNav.findIndex(n=>n.id===tab)), "--nav-cols": mainNav.length }}>
              <span className="sb-nav-ind" aria-hidden="true" />
              {mainNav.map(n => (
                <button key={n.id} className={"sb-navbtn"+(tab===n.id?" on":"")} onClick={()=>setTab(n.id)} aria-current={tab===n.id?"page":undefined}
                  onPointerDown={n.id==="learn"?prefetchAcademy:undefined} onFocus={n.id==="learn"?prefetchAcademy:undefined}>
                  <span className="ico">{n.ico(tab===n.id)}</span><span className="lblx">{n.label}</span>
                  {n.badge>0 && <span className="pill">{n.badge}</span>}
                </button>
              ))}
            </nav>
          </div>
        </div>
      </div>

      {showDrawer && (
        // THE account menu (one implementation for phones and desktop). A LAUNCHER:
        // destinations replace the ?panel=profile entry, so Back from them returns
        // to the underlying page; local settings (preferences, what's new, report)
        // drop the panel and open their own form.
        <AppMenu me={me} roleLabel={isAdmin?"Admin":isReviewer?"QA reviewer":"Member"} isAdmin={isAdmin} canCreate={isAdmin && !isReviewer} pendingCount={pendingCount}
          appearance={appearancePref} appearanceOptions={APPEARANCE_OPTIONS} onAppearance={chooseAppearance}
          whatsNewIsNew={seenRelease()!==LATEST_RELEASE}
          onClose={()=>R.closeOverlay()}
          onNewContent={()=>R.launch({ pathname: R.location.pathname, search: openComposeNew(R.location.search) })}
          onGoTab={R.launchScreen}
          onNotifPrefs={()=>openLocalFromPanel(()=>setNotifSettingsOpen(true))}
          onWhatsNew={()=>openLocalFromPanel(()=>setWhatsNewOpen(true))}
          onFeatureRequest={()=>openLocalFromPanel(()=>setFeatureReqOpen(true))}
          onReport={()=>openLocalFromPanel(()=>setShowReport(true))}
          onSignOut={signOutClean} />
      )}

      {notifOpen && (
        // The Notification Center is a LAUNCHER: selecting a notification
        // replaces the ?panel=notifications entry (R.launch), so Close/Back from
        // the destination returns to the underlying page — the drawer does not
        // reopen. (This was the originally reported bug, fixed for all launchers.)
        <NotifCenter notif={notif} isAdmin={isAdmin}
          onClose={()=>setNotifOpen(false)}
          onNavigate={R.launch}
          onSettings={()=>openLocalFromPanel(()=>setNotifSettingsOpen(true))} />
      )}

      {notifSettingsOpen && (
        <NotifSettings me={me} isAdmin={isAdmin} onSave={saveNotifPrefs} onClose={()=>setNotifSettingsOpen(false)} />
      )}

      {whatsNewOpen && <WhatsNew onClose={()=>setWhatsNewOpen(false)} />}
      {featureReqOpen && <FeatureRequestModal onClose={()=>setFeatureReqOpen(false)} />}
      {/* Appearance owned at App level so it survives the Profile drawer closing. */}

      {toast && (
        <button className="sb-toast" onClick={()=>{ setToast(null); setNotifOpen(true); }}><BellIcon className="hi hi-sm" aria-hidden="true"/> {toast}</button>
      )}

      <SaveBanner banner={banner} onClose={()=>setBanner(null)} />

      {searchOpen && (
        // Search is a LAUNCHER: opening a result replaces the ?panel=search
        // entry, so Back returns to the page you searched from, not the overlay.
        <GlobalSearch tasks={activeTasks} users={isAdmin ? allUsers : users}
          onClose={()=>setSearchOpen(false)}
          onOpenTask={R.launchContent}
          goTab={R.launchScreen} />
      )}

      {openVisible && (
        <TaskDetail key={openTask.id} task={openTask} me={me} isAdmin={isAdmin}
          isQA={!!me.qa}
          users={users}
          focus={nav.focus} highlightComment={nav.comment}
          onClose={()=>setOpenId(null)}
          onStatus={(s)=>setStatus(openTask, s)}
          onAction={(action, extra, linkEdits)=>runWorkflow(openTask, action, extra, linkEdits)}
          onApprove={()=>setStatus(openTask, "Approved")}
          onAdminOverride={(payload)=>adminOverride(openTask, payload)}
          onLinkField={(key, value)=>setLinkField(openTask.id, key, value)}
          onRequestChanges={(note)=>qaRequestChanges(openTask, note)}
          onBlocked={(b)=>setBlocked(openTask.id, b)}
          onComment={(txt, meta)=>addComment(openTask, txt, meta)}
          onReact={(emo)=>toggleReact(openTask, emo)}
          onSaved={()=>flashBanner("Saved just now")}
          onSaveError={(e)=>{ const why = classifySaveError(e);
            flashBanner(why === "permission" ? "Couldn't save — you don't have permission to change this any more."
              : why === "unavailable" ? "Couldn't save — the server couldn't be reached." : "Couldn't save that change — please try again.", "err"); }}
          onDuplicate={isAdmin ? async ()=>{ await duplicateTask(openTask); setOpenId(null); } : undefined}
          onDelete={isAdmin ? ()=>moveToTrash(openTask) : undefined}
          onEdit={()=>setEditTask(openTask)} />
      )}
      {/* Admin deep-linked (or live-updated) into trashed content: a recovery
          notice with a real Restore, replacing — never overlaying — the detail. */}
      {openTrashed && isAdmin && (
        <TrashedContentNotice task={openTask}
          onRestore={()=>restoreTask(openTask.id)}
          onClose={()=>setOpenId(null)} />
      )}
      {/* Non-admin who lands on KNOWN trashed content (Option A: they can read it,
          so we know it's in Trash — never pretend it's an access problem). Accurate,
          Trash-specific copy; no Restore (that's admin-only). */}
      {openTrashed && !isAdmin && (
        <TrashedContentUnavailable onBack={()=>R.goBack()} />
      )}
      {/* Genuinely missing / not-yet-loaded content (no task found). Only once tasks
          have loaded, so we don't flash it mid-fetch. */}
      {nav.screen==="content" && !openVisible && !openTrashed && tasksLoaded && (
        <MissingContent onBack={()=>R.goBack()} />
      )}
      {/* editTask is "new" or a task id (from ?compose/?edit). Resolve the id from
          ACTIVE tasks only: a trashed task must never open in Edit mode, and the
          editor's workload/capacity/recommendations must exclude trashed content.
          A non-"new" id with no active match (trashed or missing) renders nothing —
          the route can't reach an editable Trash editor. Only admins create or edit
          content (firestore.rules), so for anyone else a ?compose / ?edit link opens nothing. */}
      <TaskEditorOverlay isAdmin={isAdmin} editTask={editTask} editTaskObj={editTaskObj} editTaskGone={editTaskGone}
        prefill={editPrefill} users={users} activeTasks={activeTasks} defaultReminders={notifSettings?.defaultReminders}
        onClose={()=>setEditTask(null)} onSave={(t, edit)=>saveTask(t, edit)} onAuto={(t)=>autoAssign(t, users, activeTasks)} />
      {editUser && (
        <UserEditor user={editUser} onClose={()=>setEditUser(null)}
          onSave={(edit)=>saveUserProfile(editUser.id, edit)} onApprove={(edit)=>saveUserProfile(editUser.id, { ...edit, approve: true })} />
      )}
      {showReport && <ReportIssue onClose={()=>setShowReport(false)} />}
    </div>
    </TaskAdminContext.Provider>
  );
}

/* The content editor opened by ?compose / ?edit. Only admins create or edit content
   (firestore.rules), so for anyone else these links render nothing. A non-"new" id
   with no ACTIVE match (trashed or missing) also renders nothing. */
export function TaskEditorOverlay({ isAdmin, editTask, editTaskObj, editTaskGone, prefill, users, activeTasks, defaultReminders, onClose, onSave, onAuto }) {
  if (!isAdmin || !editTask) return null;
  if (editTask === "new") return (
    <TaskEditor task={null} prefill={prefill} users={users} allTasks={activeTasks} defaultReminders={defaultReminders}
      onClose={onClose} onSave={(t)=>onSave(t)} onAuto={onAuto} />
  );
  if (!editTaskObj) return null;
  return (
    <TaskEditor key={editTaskObj.id} task={editTaskObj} gone={editTaskGone} prefill={prefill} users={users} allTasks={activeTasks}
      defaultReminders={defaultReminders} onClose={onClose} onSave={onSave} onAuto={onAuto} />
  );
}

/* ===================================================================
   REPORT ISSUE  (any signed-in user can file a problem)
   =================================================================== */
function ReportIssue({ onClose }) {
  const [note, setNote] = useState("");
  const [state, setState] = useState("idle"); // idle | sending | sent | error
  const isDirty = !!note.trim() && state !== "sent";   // typed text not yet sent
  const { requestClose, leaveGuard } = useUnsavedGuard(isDirty, onClose);
  const send = async () => {
    setState("sending");
    const ok = await reportIssue({ note: note.trim(), action: "manual report" });
    setState(ok ? "sent" : "error");
  };
  return (
    <Portal>
    <div className="sb-scrim" onClick={requestClose}>
      <div className="sb-sheet" onClick={e=>e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Report an issue">
        <div className="hd"><b className="sb-serif" style={{fontSize:18}}>Report an issue</b>
          <button className="sb-x" onClick={requestClose} aria-label="Close"><XMarkIcon className="hi" aria-hidden="true" /></button></div>
        <div className="bd">
          {state==="sent" ? (
            <div className="sb-empty"><div className="big"><CheckCircleIcon className="hi hi-empty" aria-hidden="true"/></div>
              Thanks. Your report was sent and we'll take a look.</div>
          ) : <>
            <div className="sb-sub" style={{marginTop:0}}>
              Tell us what went wrong or felt off. We'll automatically include your
              account, the screen you're on, and your device details.</div>
            <div className="sb-field"><label htmlFor="ri-note">What happened?<span className="sb-req" aria-hidden="true">*</span></label>
              <textarea id="ri-note" rows={5} value={note} onChange={e=>setNote(e.target.value)}
                placeholder="e.g. I tried to mark a reel Approved and nothing happened." /></div>
            {state==="error" && <div className="sb-lerr">Couldn't send that. Please try again.</div>}
            <button className="sb-btn compact" disabled={!note.trim() || state==="sending"} onClick={send}>
              {state==="sending" ? "Sending…" : "Send report"}</button>
          </>}
        </div>
      </div>
    </div>
    {leaveGuard}
    </Portal>
  );
}

/* ===================================================================
   HOME (personal)
   =================================================================== */
/* Reusable KPI card — a large number over a label in a card that only "lights
   up" (subtle tint + accent number) when the value is > 0, so the eye is drawn
   to actionable metrics and calm zeros recede. The number animates on change.
   Shared card component for dashboard KPI rows (My Day today; Home/Admin/Team
   can adopt it for consistency). */
function KpiCard({ n, label, tone, onClick }) {
  const on = n > 0;
  const cls = "sb-kpi tone-" + tone + (on ? " on" : "");
  const inner = <>
    <span className="sb-kpi-n"><AnimatedNumber value={n}/></span>
    <span className="sb-kpi-l">{label}</span>
  </>;
  return onClick
    ? <button className={cls} onClick={onClick} aria-label={`${n} ${label}`}>{inner}</button>
    : <div className={cls}>{inner}</div>;
}

function MyDay({ tasks, me, openTask, goTab }) {
  // Personal slices, used for the compact "your numbers" strip.
  const mine = tasks.filter(t => t.owner===me.name || (t.support||[]).some(s=>s.name===me.name));
  const myActive = mine.filter(t => t.status!=="Posted");
  const myOverdue = myActive.filter(t => { const d=daysTo(t.postDate); return d!==null && d<0; });
  const myDueSoon = myActive.filter(t => { const d=daysTo(t.postDate); return d!==null && d>=0 && d<=2; });
  const myReview  = myActive.filter(t => t.status==="In Review");
  const myMaking  = myActive.filter(t => t.status==="Planned" || t.status==="In Progress");

  // The centrepiece: a short, ranked list of what actually needs the user now.
  const attention = attentionItems(tasks, me);

  // Role-specific queues. QA reviewers and the caption/upload team get a focused
  // dashboard instead of (well, ahead of) the contributor attention list.
  const qq = qaQueue(tasks);
  const pq = postQueue(tasks);
  const qaCount = qq.awaiting.length + qq.returned.length;
  // captions + ready are disjoint by status; overdue is a subset (don't re-add it).
  const postCount = pq.captions.length + pq.ready.length;
  const focusMsg = me.qa
    ? (qaCount
        ? `${qaCount} ${qaCount===1?"item needs":"items need"} your review.` : "Nothing needs your review right now.")
    : me.captions
    ? (postCount
        ? `${postCount} ${postCount===1?"item":"items"} to caption or post.` : "Nothing approved is waiting to post.")
    : (attention.length
        ? `${attention.length} thing${attention.length!==1?"s":""} need${attention.length===1?"s":""} your attention.`
        : "You're all clear. Nothing needs you right now.");

  const myDueToday = myActive.filter(t => daysTo(t.postDate)===0);
  // KPI cards, ordered by a person's morning mental model: what am I working on,
  // what's due today, am I behind, what's waiting on someone else.
  const kpis = [
    { n:myMaking.length,   label:"Active",          tone:"blue"  },
    { n:myDueToday.length, label:"Due today",       tone:"amber" },
    { n:myOverdue.length,  label:"Overdue",         tone:"red"   },
    { n:myReview.length,   label:"Awaiting review", tone:"green" },
  ];

  return (
    <div className="sb-page">
      <h1 className="sb-h">My Day</h1>
      <div className="sb-sub">{focusMsg}</div>

      {/* QA reviewer dashboard — "what needs my approval today?" */}
      {me.qa && <>
        <div className="sb-div"><span>For your review</span></div>
        <QueueSection title="Awaiting your approval" items={qq.awaiting} me={me} openTask={openTask} />
        <QueueSection title="Returned for changes" items={qq.returned} me={me} openTask={openTask} />
        <QueueSection title="Recently approved" items={qq.approved} me={me} openTask={openTask} />
        {qq.awaiting.length===0 && qq.returned.length===0 &&
          <div className="sb-empty"><div className="big"><CheckCircleIcon className="hi hi-empty" aria-hidden="true"/></div>No content is waiting on your review.</div>}
      </>}

      {/* Caption / upload dashboard — ONE prioritised queue. "captions" (Approved)
          and "ready" (Ready to Post) are disjoint by status, so merging them can't
          duplicate; overdue is a *treatment* (it sorts to the top and the card
          shows a red due date), never a separate list that re-lists the same item. */}
      {me.captions && (() => {
        const overdueIds = new Set(pq.overdue.map(t => t.id));
        const queue = [...pq.captions, ...pq.ready].sort((a, b) => {
          const ao = overdueIds.has(a.id), bo = overdueIds.has(b.id);
          if (ao !== bo) return ao ? -1 : 1;                 // overdue first
          const da = daysTo(a.postDate), db = daysTo(b.postDate);
          if (da === null) return 1; if (db === null) return -1;
          return da - db;                                     // then soonest due
        });
        return <>
          <div className="sb-div"><span>Captions &amp; posting</span></div>
          {queue.length === 0
            ? <div className="sb-empty"><div className="big"><CheckCircleIcon className="hi hi-empty" aria-hidden="true"/></div>Nothing approved is waiting to be posted.</div>
            : <QueueSection title="To caption or post" items={queue} me={me} openTask={openTask} />}
        </>;
      })()}

      {(me.qa || me.captions) && <div className="sb-div"><span>Your own tasks</span></div>}

      {/* Personal metrics as KPI cards (2×2 on phones, one row on desktop). */}
      <div className="sb-kpigrid">
        {kpis.map(k => (
          <KpiCard key={k.label} n={k.n} label={k.label} tone={k.tone} onClick={()=>goTab("mine")} />
        ))}
      </div>

      <div className="sb-shead sb-shead-strong"><h2>Needs your attention</h2>
        <button className="link subtle" onClick={()=>goTab("mine")}>All my work <span className="sb-fwd" aria-hidden="true">→</span></button></div>
      {attention.length===0
        ? <div className="sb-empty"><div className="big"><CheckCircleIcon className="hi hi-empty" aria-hidden="true"/></div>Nothing urgent. Enjoy the breather.</div>
        : <div className="sb-attnlist">{attention.map(t =>
            <AttentionItem key={t.id} t={t} onClick={()=>openTask(t.id)} />)}</div>}

    </div>
  );
}

/* A titled list of task cards for the role dashboards; renders nothing when
   the queue is empty so My Day stays focused. */
function QueueSection({ title, items, me, openTask }) {
  if (!items.length) return null;
  return (
    <>
      <div className="sb-shead"><h2>{title}</h2><span className="sb-tag">{items.length}</span></div>
      <div className="sb-list">{items.map(t => <TaskCard key={t.id} t={t} me={me} onClick={()=>openTask(t.id)} />)}</div>
    </>
  );
}

/* A single actionable row in "Needs your attention" — the task title plus the
   reason it surfaced and why it's urgent. Tighter than a full TaskCard. */
function AttentionItem({ t, onClick }) {
  const d = daysTo(t.postDate);
  // Why is this on the list? Most pressing reason wins.
  const reason = t.blockedOn ? `Waiting on ${t.blockedOn}`
    : (d!==null && d<0) ? `${Math.abs(d)}d overdue`
    : d===0 ? "Due today"
    : d===1 ? "Due tomorrow"
    : t.status==="Changes Requested" ? "Changes requested"
    : t.status==="In Review" ? "In review"
    : (d!==null) ? `Due ${fmt(t.postDate)}` : "Needs a look";
  const reasonCls = (t.blockedOn || (d!==null && d<0) || t.status==="Changes Requested") ? "due-over"
    : (d!==null && d<=2) ? "due-soon" : "due-ok";
  // Lead with the system-derived next step so the row reads as a to-do.
  const label = `${nextStep(t.status)}: ${t.title}`;
  return (
    <button className="sb-attn" onClick={onClick}>
      <span className={"sb-attn-bar "+reasonCls}/>
      <span className="sb-av sb-attn-av" aria-hidden="true">{t.owner && t.owner!=="Pending" ? initials(t.owner) : "?"}</span>
      <span className="sb-attn-main">
        <span className="sb-attn-title">{label}</span>
        <span className="sb-attn-sub">
          {t.priority==="High" && <span className={"sb-pri "+priorityClass(t.priority)}>▲ High</span>}
          <span className={"sb-due "+reasonCls}>{reason}</span>
          <span className="muted">{t.type} · {t.location==="Both"?"479+828":t.location}</span>
        </span>
      </span>
      <span className="sb-attn-chev"><ChevronRightIcon className="hi hi-sm" aria-hidden="true" /></span>
    </button>
  );
}

/* ===================================================================
   GLOBAL SEARCH — a "find anything" overlay reachable from anywhere
   (header button, "/" or ⌘K / Ctrl+K). Spans tasks (every status, incl.
   archive), people, and ministry events — never limited by board filters.
   =================================================================== */
function GlobalSearch({ tasks, users, onClose, onOpenTask, goTab }) {
  const [q, setQ] = useState("");
  const [recents, setRecents] = useState(() => loadPref("sb-search-recents", []));
  const inputRef = useRef(null);
  // Remember a term only when it actually led somewhere (a result was opened),
  // newest first, deduped, capped — so "Recent searches" stays useful, not noisy.
  const act = (fn) => {
    const t = q.trim();
    if (t) { const next = [t, ...recents.filter(x => x !== t)].slice(0, 5); setRecents(next); savePref("sb-search-recents", next); }
    fn();
  };
  const [announce, setAnnounce] = useState("");
  // Undo snapshot for recent-search edits. It lives ONLY in component state, so it
  // dies when the modal unmounts and — critically — when the app unmounts on sign-out.
  // Combined with signOutClean() wiping the localStorage key, the next person who
  // signs in on a shared device can never undo the previous person's edits.
  const [undo, setUndo] = useState(null); // { label, prev: string[] } | null
  const commitRecents = (next) => { setRecents(next); savePref("sb-search-recents", next); };
  const removeRecent = (t) => {
    const prev = recents;                                   // ordered snapshot
    commitRecents(recents.filter((x) => x !== t));
    setUndo({ label: `Removed “${t}”`, prev });
    setAnnounce(`Removed “${t}” from recent searches.`);
  };
  const clearRecents = () => {
    if (recents.length === 0) return;
    const prev = recents;                                   // whole ordered list
    commitRecents([]);
    setUndo({ label: "Recent searches cleared", prev });
    setAnnounce("Recent searches cleared.");
  };
  const undoRecents = () => {
    if (!undo) return;
    commitRecents(undo.prev);                               // restores exact prior order
    setAnnounce("Recent searches restored.");
    setUndo(null);
  };

  useEffect(() => { inputRef.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const query = q.trim();
  const taskHits = query ? searchTasks(tasks, query).slice(0, 8) : [];
  const peopleHits = query ? searchPeople(users, query).slice(0, 6) : [];
  const eventHits = query ? searchEvents(query).slice(0, 5) : [];
  const nothing = query && !taskHits.length && !peopleHits.length && !eventHits.length;
  const totalHits = taskHits.length + peopleHits.length + eventHits.length;
  // Announce result counts to assistive tech as the query changes.
  useEffect(() => {
    if (!query) return;
    setAnnounce(totalHits ? `${totalHits} result${totalHits !== 1 ? "s" : ""} for “${query}”.` : `No matches for “${query}”.`);
  }, [query, totalHits]);

  return (
    <Portal>
    <div className="sb-modal" onMouseDown={onClose}>
      <div className="sb-search" onMouseDown={e=>e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Search">
        <div className="sb-searchbar">
          <span className="ico"><MagnifyingGlassIcon className="hi" aria-hidden="true"/></span>
          <input ref={inputRef} value={q} onChange={e=>setQ(e.target.value)} dir="auto"
            aria-label="Search tasks, people, events" placeholder="Search tasks, people, events…" />
          <kbd className="sb-kbd sb-deskonly">ESC</kbd>
          <button className="sb-searchclose" onClick={onClose} aria-label="Close search"><XMarkIcon className="hi" aria-hidden="true" /></button>
        </div>
        <div className="sb-vh" role="status" aria-live="polite">{announce}</div>

        {!query && <div className="sb-searchempty">
          {undo && <div className="sb-recent-undo" role="status">
            <span>{undo.label}</span>
            <button type="button" className="sb-banner-action" onClick={undoRecents}>Undo</button>
          </div>}
          {recents.length>0 && <div className="sb-searchgroup">
            <div className="sb-searchsec sb-searchsec-row">
              <span>Recent searches</span>
              <button type="button" className="sb-searchclear" onClick={clearRecents}>Clear</button>
            </div>
            {recents.map(r => (
              <div key={r} className="sb-srecent-row">
                <button className="sb-sresult sb-srecent" onClick={()=>setQ(r)}>
                  <span className="r-icon"><ClockIcon className="hi hi-sm" aria-hidden="true"/></span>
                  <span className="r-main">{r}</span>
                </button>
                <button type="button" className="sb-srecent-x" onClick={()=>removeRecent(r)} aria-label={`Remove “${r}” from recent searches`}>
                  <XMarkIcon className="hi hi-sm" aria-hidden="true"/></button>
              </div>
            ))}
          </div>}
          <div className="sb-searchgroup">
            <div className="sb-searchsec">Jump to</div>
            {[["home","Home",HomeIcon],["myday","My Day",ClockIcon],["board","Workflow",ViewColumnsIcon],["mine","My Work",ClipboardDocumentListIcon],["learn","Learn",AcademicCapIcon],["team","Team",UserGroupIcon]].map(([tab,label,Icon]) => (
              <button key={tab} className="sb-sresult" onClick={()=>{ goTab(tab); onClose(); }}>
                <span className="r-icon"><Icon className="hi hi-sm" aria-hidden="true"/></span>
                <span className="r-main">{label}</span>
              </button>
            ))}
          </div>
          <div className="sb-searchtip sb-deskonly">Searches titles, owners &amp; crew, statuses, types, notes, people and events. Press <kbd className="sb-kbd">/</kbd> to open · <kbd className="sb-kbd">Esc</kbd> to close.</div>
        </div>}

        {nothing && <div className="sb-searchhint">No matches for “{query}”.</div>}

        <div className="sb-searchresults">
          {taskHits.length>0 && <>
            <div className="sb-searchsec">Content · {taskHits.length}</div>
            {taskHits.map(t => (
              <button key={t.id} className="sb-sresult" onClick={()=>act(()=>onOpenTask(t.id))}>
                <span className="r-main" dir="auto">{t.title}</span>
                <span className={"sb-status "+statusClass(t.status)}><span className="pip"/>{t.status}</span>
                <span className="r-sub">{t.type} · {t.owner==="Pending"&&t.ownerSuggested?`Pending: ${t.ownerSuggested}`:t.owner}</span>
              </button>
            ))}
          </>}

          {peopleHits.length>0 && <>
            <div className="sb-searchsec">People · {peopleHits.length}</div>
            {peopleHits.map(u => (
              <button key={u.id} className="sb-sresult" onClick={()=>act(()=>goTab("team"))}>
                <span className="sb-av" style={{width:26,height:26,fontSize:10}}>{initials(u.name)}</span>
                <span className="r-main" dir="auto"><bdi>{u.name}</bdi></span>
                <span className="r-sub">{u.role==="admin"?"Admin":"Member"}{u.qa?" · QA":""}{u.captions?" · Captions":""} · {u.status}</span>
              </button>
            ))}
          </>}

          {eventHits.length>0 && <>
            <div className="sb-searchsec">Events · {eventHits.length}</div>
            {eventHits.map((e,i) => (
              <button key={i} className="sb-sresult" onClick={()=>act(()=>goTab("home"))}>
                <span className="r-icon">{e.emoji?<span className="sb-emoji" aria-hidden="true">{e.emoji}</span>:e.kind==="birthday"?<span className="sb-emoji" aria-hidden="true">🎂</span>:<CalendarDaysIcon className="hi" aria-hidden="true"/>}</span>
                <span className="r-main" dir="auto">{e.name}</span>
                <span className="r-sub">{formatRelativeDays(e.daysAway)}</span>
              </button>
            ))}
          </>}
        </div>
      </div>
    </div>
    </Portal>
  );
}

/* ===================================================================
   BOARD LIST
   =================================================================== */
function BoardList({ tasks, openTask, me, isAdmin, eventFilter, onClearEventFilter, urlFilter }) {
  const reviewer = isQA(me);
  // A summary notification deep-links here with ?filter=attention; adopt that
  // filter on arrival. Otherwise QA reviewers open to the review queue (their
  // reason for being on Workflow); everyone else sees All.
  const [filter, setFilter] = useState(urlFilter || (reviewer ? "review" : "all"));
  useEffect(() => { if (urlFilter) setFilter(urlFilter); }, [urlFilter]);
  // Board (grouped cards) vs List (dense rows); the choice is remembered.
  const [view, setView] = useState(() => loadPref("sb-board-view", "board"));
  const pickView = (v) => { setView(v); savePref("sb-board-view", v); };
  const [sort, setSort] = useState("post-asc");
  const [filtersOpen, setFiltersOpen] = useState(false);  // collapsed by default → content first
  // Completed work starts collapsed; the choice is remembered across sessions.
  const [collapsed, setCollapsed] = useState(() => loadPref("sb-board-collapsed", { Posted: true }));
  const persistCollapsed = (next) => { setCollapsed(next); savePref("sb-board-collapsed", next); };
  const toggle = (status) => persistCollapsed({ ...collapsed, [status]: !collapsed[status] });
  const setAllCollapsed = (val) => { const m = {}; STAGES.forEach(s => m[s] = val); persistCollapsed(m); };

  const availableFilters = useMemo(
    () => BOARD_FILTERS.filter(f => !f.admin || isAdmin), [isAdmin]);
  // When arriving from an event's "View content", scope the board to that
  // specific occurrence (occurrence id, with a name fallback for annual events).
  const scoped = useMemo(() => {
    if (!eventFilter) return tasks;
    const occ = { eventOccurrenceId: eventFilter.id, annual: eventFilter.annual, name: eventFilter.name };
    return occurrenceTasks(occ, tasks);
  }, [tasks, eventFilter]);
  const groups = useMemo(() => {
    const filtered = applyBoardFilter(scoped, filter, me);
    return groupByStatus(sortTasks(filtered, sort));
  }, [scoped, filter, sort, me]);

  const total = groups.reduce((n, g) => n + g.items.length, 0);
  const activeFilter = BOARD_FILTERS.find(f => f.id === filter);

  return (
    <div className="sb-page">
      <h1 className="sb-h">Workflow</h1>
      <div className="sb-sub">
        {total} piece{total!==1?"s":""} of content{filter!=="all"?` · ${activeFilter?.label}`:""},
        grouped by where each one is in the workflow.
      </div>

      {/* One coherent toolbar: Filters · active filters (removable) · Board/List
          · Sort · Collapse — instead of controls scattered across three rows. */}
      <div className="sb-filterbar sb-wftoolbar">
        <button className="sb-filtertoggle" onClick={()=>setFiltersOpen(o=>!o)} aria-expanded={filtersOpen}>
          <span className="ico"><FunnelIcon className="hi hi-sm" aria-hidden="true"/></span>Filters
          <span className={"sb-chev"+(filtersOpen?" open":"")}><ChevronRightIcon className="hi hi-sm" aria-hidden="true" /></span>
        </button>
        {filter!=="all" && <button className="sb-appliedchip" onClick={()=>setFilter("all")} aria-label={`Remove filter: ${activeFilter?.label}`}>
          {activeFilter?.label}<XMarkIcon className="hi hi-sm" aria-hidden="true"/></button>}
        {eventFilter && <button className="sb-appliedchip" onClick={onClearEventFilter} aria-label={`Remove event filter: ${eventFilter.label}`}>
          <CalendarDaysIcon className="hi hi-sm" aria-hidden="true"/>{eventFilter.label}<XMarkIcon className="hi hi-sm" aria-hidden="true"/></button>}
        <div className="sb-viewtoggle" role="group" aria-label="View">
          <button className={view==="board"?"on":""} onClick={()=>pickView("board")} aria-pressed={view==="board"} aria-label="Board view">
            <ViewColumnsIcon className="hi hi-sm" aria-hidden="true"/><span>Board</span></button>
          <button className={view==="list"?"on":""} onClick={()=>pickView("list")} aria-pressed={view==="list"} aria-label="List view">
            <ClipboardDocumentListIcon className="hi hi-sm" aria-hidden="true"/><span>List</span></button>
        </div>
        <label className="sb-sortlbl">
          <select className="sb-select" value={sort} onChange={e=>setSort(e.target.value)} aria-label="Sort">
            {BOARD_SORTS.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
        </label>
        {groups.length>1 && <button className="sb-collapselink sb-wf-collapse" onClick={()=>setAllCollapsed(!groups.every(g=>collapsed[g.status]))}>
          {groups.every(g=>collapsed[g.status]) ? "Expand all" : "Collapse all"}
        </button>}
      </div>
      {filtersOpen && <div className="sb-chiprow">
        {availableFilters.map(f => (
          <button key={f.id} className={"sb-fchip"+(filter===f.id?" on":"")}
            onClick={()=>{ setFilter(f.id); setFiltersOpen(false); }}>{f.label}</button>
        ))}
      </div>}
      {groups.length===0
        ? <div className="sb-empty"><div className="big"><ViewColumnsIcon className="hi hi-empty" aria-hidden="true"/></div>No content matches these filters.</div>
        : groups.map(g => {
            // When a filter narrows the board to a single status group, always
            // show it open (e.g. the Archive filter shouldn't land collapsed).
            const isCollapsed = groups.length > 1 && !!collapsed[g.status];
            const archive = g.status === "Posted";
            return (
              <section className={"sb-group"+(archive?" archived":"")} key={g.status}>
                <button className="sb-grouphd" onClick={()=>toggle(g.status)} aria-expanded={!isCollapsed}>
                  <span className={"sb-chev"+(isCollapsed?"":" open")}><ChevronRightIcon className="hi hi-sm" aria-hidden="true" /></span>
                  {archive
                    ? <span className="sb-status st-archived"><span className="pip"/>Archived</span>
                    : <span className={"sb-status "+statusClass(g.status)}><span className="pip"/>{g.status}</span>}
                  <span className="sb-groupct">{g.items.length}</span>
                </button>
                {!isCollapsed && (view==="list"
                  ? <div className="sb-listrows">
                      <div className="sb-listhead" aria-hidden="true">
                        <span>Content</span><span>Status</span><span>Owner</span><span>Due</span>
                      </div>
                      {g.items.map(t => {
                        const d = daysTo(t.postDate);
                        return (
                        <button key={t.id} className="sb-listrow" onClick={()=>openTask(t.id)}>
                          <span className="t">{t.title}</span>
                          <span className={"sb-status "+statusClass(t.status)}><span className="pip"/>{t.status}</span>
                          <span className="who"><span className="sb-av" style={{width:22,height:22,fontSize:9}}>{initials(t.owner)}</span></span>
                          <span className={"due"+(d!==null&&d<0&&t.status!=="Posted"?" late":"")}>{fmt(t.postDate)}</span>
                        </button>);
                      })}
                    </div>
                  : <div className="sb-list">
                      {g.items.map(t => <TaskCard key={t.id} t={t} me={me} onClick={()=>openTask(t.id)} />)}
                    </div>
                )}
              </section>
            );
          })}
    </div>
  );
}

/* ===================================================================
   MINE
   =================================================================== */
/* A QA-specific review card — deliberately leaner than the production TaskCard.
   Reviewers already know everything here is "In Review" and that the next step is
   their approval, so we drop the status pill, the "Next" line, and the owner
   avatars. What's left is what helps them act: title, type, a restrained timing
   note only when it matters, and a blocker only when one exists. The whole card
   is one 44px+ button that opens the review. `primary` = the "Up next" hero;
   `done` = a history row (no CTA). */
function ReviewCard({ t, primary, done, onOpen }) {
  const timing = reviewTiming(t);
  const cls = "sb-rvcard" + (primary ? " primary" : "") + (done ? " done" : "");
  // A blocked item is waiting on someone else and cannot be reviewed yet, so the
  // action opens it read-only: label it "View", never "Review" (visible + a11y).
  const verb = done ? "Open" : t.blockedOn ? "View" : "Review";
  return (
    <button type="button" className={cls} onClick={onOpen}
      aria-label={`${verb} ${t.title}`}>
      <span className="sb-rvcard-main">
        <span className="sb-rvcard-head">
          <span className="sb-rvcard-title">{t.title}</span>
          <span className={"sb-chip "+typeClass(t.type)}>{t.type}</span>
        </span>
        {(timing || t.blockedOn || done) && (
          <span className="sb-rvcard-meta">
            {!done && timing && <span className={"sb-rvtime "+timing.tone}>{timing.text}</span>}
            {t.blockedOn && <span className="sb-rvblock">Waiting on {t.blockedOn}</span>}
            {done && <span className="sb-rvdone">{t.status==="Changes Requested" ? "Sent back" : t.status}</span>}
          </span>
        )}
      </span>
      {!done && <span className="sb-rvcard-go" aria-hidden="true">{primary ? verb : <ChevronRightIcon className="hi hi-sm"/>}</span>}
    </button>
  );
}

/* A collapsed section for secondary/history content: a compact summary row with a
   count that expands on demand — so history never fills the landing view. */
function CollapseRow({ label, count, children }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="sb-rvcollapse">
      <button type="button" className="sb-rvcollapse-row" aria-expanded={open} onClick={()=>setOpen(v=>!v)}>
        <span className="sb-rvcollapse-lbl">{label}</span>
        <span className="sb-rvcount">{count}</span>
        <ChevronDownIcon className={"hi hi-sm sb-rvchev"+(open?" open":"")} aria-hidden="true" />
      </button>
      {open && <div className="sb-rvcollapse-body">{children}</div>}
    </section>
  );
}

// Supportive one-line summary under the greeting — never an error-dashboard read.
function reviewIntro(q) {
  if (q.counts.ready > 0) return `${q.counts.ready} item${q.counts.ready === 1 ? " is" : "s are"} ready for review.`;
  if (q.counts.blocked > 0) return `Nothing ready right now — ${q.counts.blocked} waiting on others.`;
  if (q.counts.changes > 0) return `Nothing to review — ${q.counts.changes} out for changes.`;
  return "You're all caught up. New reviews will appear here.";
}

/* The QA reviewer's home base — "Reviews". One calm, prioritised queue: a single
   "Up next", the rest in "Also waiting", blocked work below it, and history
   collapsed. No production assignments, shoots, crew, or workload. */
function Reviews({ tasks, me, openTask }) {
  const q = useMemo(() => reviewQueue(tasks), [tasks]);
  const first = (me?.name || "there").split(" ")[0];
  return (
    <div className="sb-page sb-reviews">
      <header className="sb-rvhero">
        <h1 className="sb-rvhero-hi">Ready when you are, {first}</h1>
        <p className="sb-rvhero-sub">{reviewIntro(q)}</p>
      </header>

      {q.upNext && (
        <section aria-labelledby="rv-upnext">
          <h2 id="rv-upnext" className="sb-rvsec">Up next</h2>
          <ReviewCard t={q.upNext} primary onOpen={()=>openTask(q.upNext.id)} />
        </section>
      )}

      {q.alsoWaiting.length > 0 && (
        <section aria-labelledby="rv-also">
          <h2 id="rv-also" className="sb-rvsec">Also waiting <span className="sb-rvcount">{q.alsoWaiting.length}</span></h2>
          <div className="sb-rvlist">{q.alsoWaiting.map(t => <ReviewCard key={t.id} t={t} onOpen={()=>openTask(t.id)} />)}</div>
        </section>
      )}

      {q.blocked.length > 0 && (
        <section aria-labelledby="rv-blocked">
          <h2 id="rv-blocked" className="sb-rvsec sb-rvsec-muted">Blocked <span className="sb-rvcount">{q.blocked.length}</span></h2>
          <p className="sb-rvsec-hint">Waiting on someone else — not ready for your review yet.</p>
          <div className="sb-rvlist">{q.blocked.map(t => <ReviewCard key={t.id} t={t} onOpen={()=>openTask(t.id)} />)}</div>
        </section>
      )}

      {q.changes.length > 0 && (
        <CollapseRow label="Sent back for changes" count={q.changes.length}>
          <div className="sb-rvlist">{q.changes.map(t => <ReviewCard key={t.id} t={t} onOpen={()=>openTask(t.id)} />)}</div>
        </CollapseRow>
      )}

      {q.recentlyReviewed.length > 0 && (
        <CollapseRow label="Recently reviewed" count={q.recentlyReviewed.length}>
          <div className="sb-rvlist">{q.recentlyReviewed.map(t => <ReviewCard key={t.id} t={t} done onOpen={()=>openTask(t.id)} />)}</div>
        </CollapseRow>
      )}
    </div>
  );
}

function Mine({ tasks, me, openTask }) {
  // QA reviewers see Reviews, never a producer's assignment list. The choice is
  // its own component boundary (no hooks here): `me` is a live profile, so the
  // QA flag can change while this screen is open, and a hook-calling component
  // must never return early before its hooks.
  return isQA(me) ? <Reviews tasks={tasks} me={me} openTask={openTask} /> : <MyAssignments tasks={tasks} me={me} openTask={openTask} />;
}
function MyAssignments({ tasks, me, openTask }) {
  const sections = useMemo(() => myWorkSections(tasks, me), [tasks, me]);
  const total = sections.reduce((n, s) => n + s.items.length, 0);
  // Only the urgent buckets start expanded; the rest stay collapsed so the
  // screen opens focused. The user's expand/collapse choice is remembered.
  const [override, setOverride] = useState(() => loadPref("sb-mine-collapsed", {}));
  const openByDefault = (key) => ["overdue", "soon", "review"].includes(key);
  const isOpen = (key) => key in override ? override[key] : openByDefault(key);
  const persist = (next) => { setOverride(next); savePref("sb-mine-collapsed", next); };
  const toggle = (key) => persist({ ...override, [key]: !isOpen(key) });
  const setAll = (val) => { const m = {}; sections.forEach(s => m[s.key] = val); persist(m); };
  const allOpen = sections.length > 0 && sections.every(s => isOpen(s.key));
  // The two urgency buckets get a subtle accent so they read as "do this first".
  const accent = { overdue: " urgent", soon: " soon" };
  return (
    <div className="sb-page">
      <h1 className="sb-h">My work</h1>
      <div className="sb-sub">
        {total===0 ? "You're all clear. Nothing assigned to you right now."
          : `${total} thing${total!==1?"s":""} with your name on ${total!==1?"them":"it"}, most urgent first.`}
      </div>

      {total===0 && <div className="sb-empty"><div className="big"><CheckCircleIcon className="hi hi-empty" aria-hidden="true"/></div>No assignments yet. Your creative work will appear here.</div>}

      {sections.length>1 && <div className="sb-collapserow">
        <button className="sb-collapselink" onClick={()=>setAll(!allOpen)}>{allOpen?"Collapse all":"Expand all"}</button>
      </div>}

      {sections.map(s => {
        const open = isOpen(s.key);
        return (
          <div key={s.key}>
            <button className={"sb-shead sb-sheadbtn"+(accent[s.key]||"")} onClick={()=>toggle(s.key)} aria-expanded={open}>
              <span className={"sb-chev"+(open?" open":"")}><ChevronRightIcon className="hi hi-sm" aria-hidden="true" /></span>
              <h2>{s.label}</h2><span className="sb-tag">{s.items.length}</span>
            </button>
            {open && <div className="sb-list">{s.items.map(t => <TaskCard key={t.id} t={t} me={me} onClick={()=>openTask(t.id)} />)}</div>}
          </div>
        );
      })}
    </div>
  );
}

/* ===================================================================
   TEAM
   =================================================================== */
/* Bucket label + timeline order for the breakdown. */
// Timeline windows for the expanded breakdown (decision-focused wording).
const LOAD_BUCKETS = [
  ["thisWeek", "Due this week"], ["nextWeek", "Due next week"],
  ["later", "Later"], ["unscheduled", "No date"],
];

// The one status worth showing — and only when it changes the decision.
// Light/Balanced show no chip (the meter + counts already say enough).
const STALE_REASON = {
  "shoot-passed-still-planned": "Shoot date passed — still Planned",
  "post-passed-not-posted": "Post date passed — not Posted",
};
// Compact due-date label for a responsibility.
function respDue(dateStr) {
  const dd = dateStr ? daysTo(dateStr) : null;
  if (dd == null) return "No date";
  if (dd < 0) return "Overdue";
  return formatDueDate(dateStr);   // "Due today/tomorrow/<weekday>/<date>" — locale-aware
}

/* One person's capacity card, built to answer "can I safely assign more to this
   person?" It leads with deadline concentration (N due this week), demotes the
   load to a coarse band meter, and shows the dated timeline when expanded.
   Stateless re: expansion — `open`/`onToggle` come from the parent. */
function CapCard({ u, load, tasks, open, onToggle }) {
  const dept = userDepartments(u).join(" · ") || (roleChips(u)[0] || "");
  // Single source of truth: the band model owns key/label/tone/level.
  const status = load.band;
  const level = load.band.level;
  const tone = load.band.tone;
  const dueThisWeek = load.buckets.thisWeek.length;
  const inProgress = load.activeCount;
  const staleCount = new Set(load.items
    .filter(i => staleFlags(tasks.find(t => t.id === i.taskId)).length > 0)
    .map(i => i.taskId)).size;
  // Stable id linking every trigger to the one expandable region (a11y). Both
  // the header row and the "needs attention" control drive the SAME open state.
  const detailId = `member-capacity-${u.id}`;
  const verb = open ? "Close" : "View";
  return (
    <div className={"sb-cap"+(open?" open":"")}>
      <button className="sb-cap-hd sb-cap-toggle" onClick={onToggle}
        aria-expanded={open} aria-controls={detailId}
        aria-label={`${verb} ${u.name}'s workload`}>
        <span className="sb-av sb-cap-av" aria-hidden="true">{initials(u.name)}</span>
        <div className="sb-cap-id">
          <span className="sb-cap-name" title={u.name}>{u.name}</span>
          {dept && <span className="sb-cap-dept" title={dept}>{dept}</span>}
        </div>
        {status && <span className={"sb-wlbadge tone-"+status.tone}><i className="sb-wl-dot" aria-hidden="true"/>{status.label}</span>}
        <ChevronDownIcon className={"hi sb-cap-chev"+(open?" up":"")} aria-hidden="true"/>
      </button>

      {/* Headline: deadline concentration first; lifecycle count second (clearly
          separated so "5 due · 3 active" never reads as a contradiction). */}
      <div className="sb-cap-headline">
        {!isAvailable(u) ? <span className="sb-cap-hl-muted">Marked unavailable</span>
          : dueThisWeek > 0
          ? <><b>{dueThisWeek} due this week</b>{inProgress > 0 && <span className="sb-cap-hl-muted"> · {inProgress} active now</span>}</>
          : inProgress > 0
          ? <b>{inProgress} active now</b>
          : <span className="sb-cap-hl-muted">Available — nothing scheduled</span>}
      </div>

      <div className="sb-cap-caplabel">Current load</div>
      <div className="sb-capmeter" role="img" aria-label={`Current load: ${status ? status.label : load.band.label}`}>
        <i className={"sb-capfill tone-"+tone} style={{width:`${(isAvailable(u)?level:0)/4*100}%`}}/>
      </div>

      {staleCount > 0 && (
        // Same toggle + same region as the header row — the label reflects state
        // ("View" ↔ "Close"), so it never looks like a second, separate action.
        <button type="button" className="sb-cap-warn" onClick={onToggle}
          aria-expanded={open} aria-controls={detailId}
          aria-label={`${verb} ${u.name}'s workload`}>
          <ExclamationTriangleIcon className="hi hi-sm" aria-hidden="true"/>
          <span><b>Needs attention</b> — {staleCount} status{staleCount!==1?"es":""} may be outdated</span>
          <span className="sb-cap-warn-cta">{verb}</span>
        </button>
      )}

      <div className="sb-cap-detailwrap" id={detailId} aria-hidden={!open}>
        <div className="sb-cap-detail">
          {load.items.length === 0
            ? <div className="sb-cap-empty">No production responsibilities scheduled.
                <span>{isAvailable(u) ? "Available for new work." : "Marked unavailable."}</span></div>
            : LOAD_BUCKETS.map(([key,label]) => {
                const items = load.buckets[key];
                if (!items.length) return null;
                return (
                  <div className="sb-cap-bucket" key={key}>
                    <div className="sb-cap-bucket-h">{label}</div>
                    {items.map((i) => {
                      const flags = staleFlags(tasks.find(t => t.id === i.taskId));
                      return (
                        <div className={"sb-cap-resp"+(flags.length?" stale":"")} key={i.taskId+"-"+i.role}>
                          <span className={"sb-cap-resp-dot tier-"+responsibilityTier(i.weight).toLowerCase()} aria-hidden="true"/>
                          <div className="sb-cap-resp-body">
                            <span className="sb-cap-resp-t" title={i.title}>{i.title}</span>
                            <span className="sb-cap-resp-r">{i.role==="owner"?"Owner":roleLabel(i.role)}
                              {i.weight>=4 && <span className="sb-cap-resp-tier"> · Heavy</span>}
                              <span className="sb-cap-resp-due"> · {respDue(i.date)}</span></span>
                            {flags.length>0 && <span className="sb-cap-resp-stale">{STALE_REASON[flags[0]] || "Status may be outdated"}</span>}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })}
        </div>
      </div>
    </div>
  );
}

function Team({ tasks, users }) {
  // Production capacity roster: PRODUCTION members only. QA carries no production
  // load, so reviewers never appear here (excluded at the data level). This view
  // is inherently read-only — it never offers assign/availability actions — so
  // QA reviewers see the SAME page: they can observe capacity, not operate it.
  const rows = useMemo(() => users
    .filter(isProductionMember)
    .map(u => ({ u, load: personLoad(u, tasks) }))
    .sort((a,b) => b.load.activePoints - a.load.activePoints), [users, tasks]);
  // QA members get a non-production presentation, not a capacity card.
  const qaMembers = useMemo(() => (users || []).filter(u => isApproved(u) && isQA(u)), [users]);
  const review = useMemo(() => reviewMetrics(tasks), [tasks]);
  // Single-open accordion, tracked by stable user id in the parent (no per-card
  // or shared stale state) — expanding one card can never desync another.
  const [openId, setOpenId] = useState(null);
  return (
    <div className="sb-page">
      <h1 className="sb-h">Team load</h1>
      <div className="sb-sub">See who has work concentrated around upcoming deadlines. Load reflects assigned
        production responsibilities, not task count.</div>
      {/* Accessible help, not a native title tooltip (which keyboard/touch/screen
          readers can't reach): a real disclosure, concise and task-specific. */}
      <details className="sb-inlinehelp">
        <summary><InformationCircleIcon className="hi hi-sm" aria-hidden="true"/> Why don't reviewers show capacity?</summary>
        <p>Reviewers (QA) aren't production personnel, so they carry no production capacity. Shared posting work isn't assigned to individuals yet.</p>
      </details>
      <div className="sb-caplist">
        {rows.map(({u,load}) => (
          <CapCard key={u.id} u={u} load={load} tasks={tasks}
            open={openId===u.id} onToggle={()=>setOpenId(id => id===u.id ? null : u.id)} />
        ))}
      </div>

      {qaMembers.length>0 && <>
        <div className="sb-shead" style={{marginTop:26}}><h2>QA · Review</h2></div>
        <div className="sb-sub" style={{marginTop:-6}}>
          Reviewers, not production crew. Department review queue:{" "}
          <b>{review.counts.awaiting}</b> awaiting{review.counts.overdue?<>, <b>{review.counts.overdue}</b> overdue</>:""}.
        </div>
        <div className="sb-caplist">
          {qaMembers.map(u => (
            <div key={u.id} className="sb-cmt" style={{display:"flex",alignItems:"center",gap:10}}>
              <span className="sb-av">{initials(u.name)}</span>
              <span><b>{u.name}</b> · <span style={{color:"var(--muted)"}}>QA reviewer{u.role==="admin"?" · Admin":""}</span></span>
            </div>
          ))}
        </div>
      </>}
    </div>
  );
}

/* ===================================================================
   WINS & METRICS — celebrate progress + give everyone visibility
   =================================================================== */
function WinCard({ n, label, tone }) {
  return (
    <div className="sb-wincard">
      <div className={"n"+(tone?` dot-${tone}`:"")}>{n}</div>
      <div className="lbl">{label}</div>
    </div>
  );
}

/* A number that counts up to its value once on mount — a small, contained bit
   of delight for the dashboard stats. Skips the animation entirely under
   prefers-reduced-motion (shows the final value immediately). */
function AnimatedNumber({ value }) {
  const reduce = typeof window !== "undefined" &&
    window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const [n, setN] = useState(reduce ? value : 0);
  useEffect(() => {
    if (reduce) { setN(value); return; }
    let raf, start; const dur = 520;
    const tick = (ts) => {
      if (!start) start = ts;
      const p = Math.min(1, (ts - start) / dur);
      setN(Math.round(value * (1 - Math.pow(1 - p, 3))));   // easeOutCubic
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, reduce]);
  return <>{n}</>;
}

/* The HOME landing page — a ministry / celebration dashboard, not a task list.
   It answers: what have we accomplished, what's coming up, what should I
   celebrate, what should I be aware of? Operational work lives in My Day. */
function Home({ tasks, tasksLoaded = true, users, me, goTab, isAdmin, onNewForEvent, onViewEvent, openTask, eventSeries }) {
  const pw = personalWins(tasks, me);
  const m = dashboardMetrics(tasks, users);
  const thisM = monthlyWins(tasks, 0);
  const events = upcomingEvents(4, 15, eventSeries);
  const recents = recentWins(tasks, 4);
  const readyToPost = tasks.filter(t=>t.status==="Approved").length;
  const prepCount = events.filter(e=>e.prepNow).length;
  // "Your focus": only what needs the signed-in user, capped so Home stays calm.
  const focus = attentionItems(tasks, me).slice(0, 4);
  // Compact team progress: completed vs everything currently on the board.
  const doneCount = tasks.filter(t=>t.status==="Posted").length;
  const totalCount = tasks.length;
  const donePct = totalCount ? Math.round((doneCount/totalCount)*100) : 0;

  // ---- Desktop dashboard widgets (hidden on mobile; the phone stays focused) ----
  const myActive = tasks.filter(t => t.status!=="Posted" &&
    (t.owner===me.name || (t.support||[]).some(s=>s.name===me.name)));
  const dueSoonN = myActive.filter(t=>{ const d=daysTo(t.postDate); return d!==null && d>=0 && d<=2; }).length;
  const overdueN = myActive.filter(t=>{ const d=daysTo(t.postDate); return d!==null && d<0; }).length;
  const dueTodayN = myActive.filter(t=>daysTo(t.postDate)===0).length;
  const inReviewN = myActive.filter(t=> t.owner===me.name && t.status==="In Review").length;
  const waitingN = myActive.filter(t=> t.owner===me.name &&
    ["In Review","Approved","Ready to Post"].includes(t.status)).length;
  // Each stat carries a supporting sub-metric so the row answers "what next",
  // not just "how many". Tints stay soft; icons give each card its own read.
  const stats = [
    { label:"My tasks",          n:myActive.length, tone:"violet", icon:ClipboardDocumentListIcon,
      sub: dueTodayN>0 ? `${dueTodayN} due today` : "on track", go:()=>goTab("mine") },
    { label:"Due soon",          n:dueSoonN,        tone:"amber",  icon:ClockIcon,
      sub: overdueN>0 ? `${overdueN} overdue` : "next 2 days", go:()=>goTab("myday") },
    { label:"Waiting on others", n:waitingN,        tone:"blue",   icon:UserGroupIcon,
      sub: inReviewN>0 ? `${inReviewN} in review` : "with the crew", go:()=>goTab("mine") },
    { label:"Upcoming events",   n:events.length,   tone:"green",  icon:CalendarDaysIcon,
      sub: prepCount>0 ? `${prepCount} need prep` : "all planned", go:()=>goTab("board") },
  ];
  // My week — my dated responsibilities as an urgency-ordered agenda: Today /
  // Tomorrow / This week / Later reads faster than calendar weekday names.
  const weekBucket = (d) => d===0 ? "Today" : d===1 ? "Tomorrow" : d<=6 ? "This week" : "Later";
  const WEEK_ORDER = ["Today","Tomorrow","This week","Later"];
  const weekGroups = [];
  myActive.filter(t=>t.postDate).map(t=>({t,d:daysTo(t.postDate)}))
    .filter(x=>x.d!==null && x.d>=0 && x.d<=13).sort((a,b)=>a.d-b.d)
    .forEach(x=>{ const label=weekBucket(x.d); let g=weekGroups.find(g=>g.label===label);
      if(!g){ g={label,items:[]}; weekGroups.push(g); } g.items.push(x.t); });
  weekGroups.sort((a,b)=>WEEK_ORDER.indexOf(a.label)-WEEK_ORDER.indexOf(b.label));
  // Recent activity — reuses the admin activity aggregator. Kept short (5) so
  // it never dominates the lower dashboard; the rest lives behind "View all".
  const activityAll = recentActivity(tasks, 30);
  const activity = activityAll.slice(0, 5);
  // Compact relative time ("3d ago") from the central Intl layer.
  const agoShort = (ms) => formatRelativeShort(ms);

  const hi = new Date().getHours();
  const greet = hi<12?"Good morning":hi<17?"Good afternoon":"Good evening";

  // A short, meaningful summary — skip zero-value lines so quiet weeks don't
  // read as "everything is 0". Two lines max: how things are going + what's next.
  const s1 = pw.thisMonth>0
    ? `You've helped complete ${pw.thisMonth} project${pw.thisMonth!==1?"s":""} this month.`
    : thisM.posted>0
    ? `The team has posted ${thisM.posted} piece${thisM.posted!==1?"s":""} of content this month.`
    : "The month is just getting started.";
  const s2 = prepCount>0
    ? `${prepCount} upcoming event${prepCount!==1?"s":""} need${prepCount===1?"s":""} content preparation.`
    : readyToPost>0
    ? `${readyToPost} piece${readyToPost!==1?"s":""} approved and ready to post.`
    : "You're all caught up. Nothing needs prep right now.";

  return (
    <div className="sb-page home">
      <div className="sb-eyebrow">{greet}</div>
      <h1 className="sb-h">Welcome back, {me.name.split(" ")[0]} <span className="sb-wave" aria-hidden="true">👋</span></h1>
      <div className="sb-sub sb-greet">
        <span>{s1}</span>
        <span>{s2}</span>
      </div>

      {/* Below the welcome: a focused stack on mobile, a dashboard grid on
          desktop. `.sb-dash`/`.sb-wd` are display:contents on phones, so the
          mobile layout is byte-for-byte the existing one; on desktop they
          become a grid and the desktop-only widgets (wd-desktop) appear. */}
      <div className="sb-dash">

        {/* Quick stats (desktop dashboard) — glanceable, each with a next-step sub */}
        <section className="sb-wd wd-stats wd-desktop">
          <div className="sb-statgrid">
            {stats.map((s,i) => (
              <button className={"sb-stat2 tone-"+s.tone} key={i} onClick={s.go}>
                <span className="sb-stat2-ic"><s.icon className="hi" aria-hidden="true"/></span>
                <span className="sb-stat2-n"><AnimatedNumber value={s.n}/></span>
                <span className="sb-stat2-l">{s.label}</span>
                <span className="sb-stat2-sub">{s.sub}</span>
              </button>
            ))}
          </div>
        </section>

        {/* Your focus — the primary widget: what needs YOU right now. On desktop
            it's placed top-left by the grid; in the DOM it comes first so MOBILE
            (which follows source order) leads with it, not with "Coming up".
            Three distinct states: loading (skeleton) / has-items / empty —
            the empty state never renders while tasks are still loading. */}
        <section className="sb-wd wd-focus">
          <div className="sb-shead sb-shead-primary">
            <div className="sb-shead-main">
              <h2>Your focus</h2>
              {tasksLoaded && focus.length>0 &&
                <span className="sb-headcount" aria-label={`${focus.length} focus item${focus.length!==1?"s":""}`}>{focus.length}</span>}
            </div>
            <button className="link subtle" onClick={()=>goTab("myday")}>My Day <span className="sb-fwd" aria-hidden="true">→</span></button>
          </div>
          {!tasksLoaded
            ? <div className="sb-attnlist sb-focus-loading" aria-busy="true" aria-label="Loading your focus">
                {[0,1,2].map(i => <div className="sb-focus-skel" key={i}><span className="sb-skel"/><span className="sb-skel sm"/></div>)}
              </div>
            : focus.length===0
            ? <div className="sb-empty compact sb-empty-glad"><CheckCircleIcon className="hi sb-empty-glad-ic" aria-hidden="true"/>
                <b>You're all caught up.</b><span>Nothing needs you right now — enjoy your {hi<12?"morning":hi<17?"afternoon":"evening"}.</span></div>
            : <div className="sb-attnlist">{focus.map(t =>
                <AttentionItem key={t.id} t={t} onClick={()=>openTask ? openTask(t.id) : goTab("myday")} />)}</div>}
        </section>

        {/* Coming up — what's on the ministry horizon */}
        <section className="sb-wd wd-events">
          {events.length>0 && <>
            <div className="sb-shead"><h2>Coming up</h2>
              <button className="link subtle" onClick={()=>goTab("board")}>See all <span className="sb-fwd" aria-hidden="true">→</span></button></div>
            <div className="sb-evlist">
              {events.slice(0,3).map((e,i) => {
                const n = occurrenceContentCount(e, tasks);
                const rel = formatRelativeDays(e.daysAway);   // locale "today/tomorrow/in N days"
                const act = n===0
                  ? (isAdmin && onNewForEvent && { label:"Create", onClick:()=>onNewForEvent(eventPrefill(e)) })
                  : (onViewEvent && { label:"View", onClick:()=>onViewEvent(e) });
                return (
                <div className="sb-ev" key={e.eventOccurrenceId||i} style={{ "--d": `${i*55}ms` }}>
                  <span className="sb-ev-ic">{e.emoji?<span className="sb-emoji" aria-hidden="true">{e.emoji}</span>:e.kind==="birthday"?<span className="sb-emoji" aria-hidden="true">🎂</span>:<CalendarDaysIcon className="hi" aria-hidden="true"/>}</span>
                  <div className="sb-ev-body">
                    <div className="sb-ev-name">{e.name}</div>
                    <div className="sb-ev-sub"><b>{rel}</b> · {fmtEventDate(e.date)}</div>
                    <div className="sb-ev-foot">
                      <span className={"sb-ev-status"+(n>0?" ok":"")}>{n>0 ? `${n} planned` : "Nothing planned"}</span>
                      {act && <button className="sb-ev-link" onClick={act.onClick}>{act.label} <span className="sb-fwd" aria-hidden="true">→</span></button>}
                    </div>
                  </div>
                </div>
                );
              })}
            </div>
          </>}
        </section>

        {/* My week (desktop) — a quick timeline of what's ahead */}
        <section className="sb-wd wd-week wd-desktop">
          <div className="sb-shead"><h2>My week</h2></div>
          {weekGroups.length===0
            ? <div className="sb-empty compact">Nothing scheduled in the next 7 days.</div>
            : <div className="sb-week">
                {weekGroups.map((g,gi) => (
                  <div className="sb-week-day" key={gi}>
                    <div className="sb-week-lbl">{g.label}</div>
                    {g.items.map(t => (
                      <button className="sb-week-row" key={t.id} onClick={()=>openTask ? openTask(t.id) : goTab("myday")}>
                        <span className={"sb-week-dot "+statusClass(t.status)} aria-hidden="true"/>
                        <span className="sb-week-body">
                          <span className="sb-week-t">{nextStep(t.status)}</span>
                          <span className="sb-week-sub">{t.title} · {t.type}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                ))}
              </div>}
        </section>

        {/* Recent activity (desktop) — a quiet, secondary feed: action first,
            then content, then who + when. Short by design. */}
        <section className="sb-wd wd-activity wd-desktop">
          <div className="sb-shead"><h2>Recent activity</h2>
            {isAdmin && activityAll.length>5 && <button className="link subtle" onClick={()=>goTab("admin")}>View all <span className="sb-fwd" aria-hidden="true">→</span></button>}</div>
          {activity.length===0
            ? <div className="sb-empty compact">Nothing yet — the team's activity will show up here.</div>
            : <div className="sb-actfeed2">
                {activity.map((a,i) => (
                  <button className="sb-actrow2" key={i} onClick={()=>openTask && openTask(a.taskId)}>
                    <span className="sb-av sb-actrow2-av" aria-hidden="true">{initials(a.who)}
                      <span className={"sb-actrow2-dot type-"+a.type}/></span>
                    <span className="sb-actrow2-body">
                      <span className="sb-actrow2-name">{a.who}</span>
                      <span className="sb-actrow2-act">{a.verb} <span className="ct">{a.title}</span></span>
                      <span className="sb-actrow2-meta">{agoShort(a.at)}</span>
                    </span>
                  </button>
                ))}
              </div>}
        </section>

        {/* Team progress — completion at a glance + the pipeline that needs moving */}
        <section className="sb-wd wd-team">
          <div className="sb-shead"><h2>Team progress</h2></div>
          <div className="sb-progress">
            <div className="row">
              <b>{doneCount} of {totalCount} completed</b>
              <span className="pct"><AnimatedNumber value={donePct}/>%</span>
            </div>
            <div className="bar" role="progressbar" aria-valuenow={donePct} aria-valuemin={0} aria-valuemax={100}
              aria-label="Team content completion"><span className="fill" style={{width:`${donePct}%`}}/></div>
            {/* Supporting stats, not KPI boxes — a calm pipeline list… */}
            <div className="sb-statlist">
              <button className="sb-statrow" onClick={()=>goTab("board")}>
                <span className="v">{m.awaiting}</span><span className="k">Awaiting review</span></button>
              <button className="sb-statrow" onClick={()=>goTab("board")}>
                <span className="v">{readyToPost}</span><span className="k">Ready to post</span></button>
              <button className={"sb-statrow"+(m.overdue>0?" warn":"")} onClick={()=>goTab("myday")}>
                <span className="v">{m.overdue}</span><span className="k">Overdue</span></button>
            </div>
            {/* …then the wins as a right-aligned stat list under a divider. */}
            <div className="sb-statlist sb-statlist-wins">
              <div className="sb-winrow"><TrophyIcon className="e sb-winrow-ic" aria-hidden="true"/>
                <span className="k">Posted this month</span><span className="v"><AnimatedNumber value={thisM.posted}/></span></div>
              <div className="sb-winrow"><CheckBadgeIcon className="e sb-winrow-ic" aria-hidden="true"/>
                <span className="k">Completed by you</span><span className="v"><AnimatedNumber value={pw.completed}/></span></div>
              <div className="sb-winrow"><SparklesIcon className="e sb-winrow-ic" aria-hidden="true"/>
                <span className="k">Contributions</span><span className="v"><AnimatedNumber value={pw.contributions}/></span></div>
            </div>
            <button className="sb-proglink" onClick={()=>goTab("board")}>View workflow <span className="sb-fwd" aria-hidden="true">→</span></button>
          </div>
        </section>

        {/* Recent wins (mobile keeps this; desktop shows Recent activity instead) */}
        <section className="sb-wd wd-recent wd-mobile">
          <div className="sb-shead"><h2>Recent wins</h2></div>
          {recents.length===0
            ? <div className="sb-empty">Nothing posted yet. Your first win is coming!</div>
            : <div className="sb-recent">{recents.map((r)=>(
                <div className="sb-recent-row" key={r.id}>
                  <span className="sb-recent-ic" aria-hidden="true"><CheckCircleIcon className="hi"/></span>
                  <span className="sb-recent-txt">
                    <span className="sb-recent-title">{r.title}</span>
                    <span className="sb-recent-action">{r.action}</span>
                  </span>
                </div>
              ))}</div>}
        </section>

      </div>
    </div>
  );
}

/* ===================================================================
   ADMIN
   =================================================================== */
/* A 3-dot "more actions" menu. Stops click propagation so using it never
   triggers the card's own open-on-click. Closes on outside click or Escape. */
export function KebabMenu({ items }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDoc); document.removeEventListener("keydown", onKey); };
  }, [open]);
  return (
    <div className="sb-kebab" ref={ref} onClick={(e)=>e.stopPropagation()}>
      <button className="sb-kebab-btn" aria-label="More actions" aria-haspopup="menu" aria-expanded={open}
        onClick={()=>setOpen(o=>!o)}><EllipsisHorizontalIcon className="hi" aria-hidden="true"/></button>
      {open && (
        <div className="sb-kebab-menu" role="menu">
          {items.map((it, i) => (
            <button key={i} role="menuitem" className={"sb-kebab-item"+(it.danger?" danger":"")}
              onClick={()=>{ setOpen(false); it.onClick(); }}>{it.label}</button>
          ))}
        </div>
      )}
    </div>
  );
}

/* Branded confirmation dialog — the app-wide replacement for window.confirm for
   both destructive actions and unsaved-changes prompts. Never colour alone:
   each tone pairs an icon with its treatment.
   - tone: "danger" (permanent deletion) | "warning" (unsaved / reversible-ish)
     | "neutral". `danger` bool kept for back-compat (true → danger tone).
   - consequences: optional string[] rendered as an explained list.
   - onConfirm may be async: while it runs, buttons disable, the confirm button
     shows a loading label, duplicate clicks are blocked, the dialog stays open,
     and a thrown error is surfaced inline (the caller's data is never lost).
   Focus starts on the SAFE (cancel) action, so Enter can't trigger deletion
   unless the user deliberately tabs to the destructive button. */
export function ConfirmDialog({ title, body, consequences, note, confirmLabel = "Delete", cancelLabel = "Cancel",
                         tone, icon, danger = true, busyLabel, onConfirm, onClose,
                         confirmDisabled = false, blockedReason = "", retry = null, children = null }) {   // e.g. until an impact check succeeds
  const t = tone || (danger ? "danger" : "neutral");
  const ic = icon || (t === "danger" ? "danger" : t === "warning" ? "warning" : "neutral");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const cancelRef = useRef(null);
  useEffect(() => { cancelRef.current?.focus(); }, []);       // initial focus = safe action
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape" && !busy) onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, busy]);
  const confirm = async () => {
    if (busy || confirmDisabled) return;                       // block duplicate / premature submits
    try { setErr(null); setBusy(true); await onConfirm(); onClose(); }
    catch (e) { setBusy(false); setErr(e?.message || "Something went wrong. Please try again."); }
  };
  const Icon = ic === "danger" ? ExclamationTriangleIcon : ic === "warning" ? ExclamationTriangleIcon : InformationCircleIcon;
  const confirmClass = t === "danger" ? "sb-btn danger" : t === "warning" ? "sb-btn gold" : "sb-btn";
  return (
    <Portal>
    <div className="sb-scrim" onClick={() => !busy && onClose()}>
      <div className="sb-confirm" onClick={e=>e.stopPropagation()} role="alertdialog"
        aria-modal="true" aria-labelledby="sb-confirm-t" aria-describedby={body?"sb-confirm-b":undefined}>
        <div className={"sb-confirm-hd tone-"+t}>
          <span className="sb-confirm-ic" aria-hidden="true"><Icon className="hi" /></span>
          <b id="sb-confirm-t" className="sb-serif">{title}</b>
        </div>
        {body && <p id="sb-confirm-b">{body}</p>}
        {consequences && consequences.length>0 &&
          <ul className="sb-confirm-list">{consequences.map((c,i)=><li key={i}>{c}</li>)}</ul>}
        {note && <p className="sb-confirm-note">{note}</p>}
        {children}
        {err && <div className="sb-lerr" role="alert" style={{marginTop:12,marginBottom:0}}>{err}</div>}
        {blockedReason && <p id="sb-confirm-why" className="sb-confirm-note" role="status">{blockedReason}</p>}
        <div className="sb-btnrow" style={{marginTop:16}}>
          <button ref={cancelRef} className="sb-btn ghost" onClick={onClose} disabled={busy}>{cancelLabel}</button>
          {retry && <button className="sb-btn ghost" onClick={retry.onClick} disabled={busy}>{retry.label || "Retry"}</button>}
          <button className={confirmClass} onClick={confirm} disabled={busy || confirmDisabled} aria-busy={busy}
            aria-describedby={blockedReason ? "sb-confirm-why" : undefined}>
            {busy ? (busyLabel || "Working…") : confirmLabel}</button>
        </div>
      </div>
    </div>
    </Portal>
  );
}

/* ===================================================================
   TASK CARD
   =================================================================== */
/* Admin quick-actions menu shown on task cards + the detail sheet. Stops click
   propagation so opening it never also opens the card. */
function TaskAdminMenu({ t, admin, className }) {
  const [confirmDel, setConfirmDel] = useState(false);
  return (
    <span className={className} onClick={e=>e.stopPropagation()}>
      <KebabMenu items={[
        { label:"Edit content", onClick:()=>admin.onEdit(t) },
        { label:"Duplicate", onClick:()=>admin.onDuplicate(t) },
        { label:"Move to Trash", danger:true, onClick:()=>setConfirmDel(true) },
      ]} />
      {confirmDel && <ConfirmDialog
        title={`Move “${t.title}” to Trash?`}
        body={`“${t.title}” will move to Trash.`}
        consequences={[
          "It stops counting toward dashboards, capacity, reminders and QA.",
          "You can restore it from Admin → Content → Trash.",
          "Its comments, links and activity are kept.",
        ]}
        confirmLabel="Move to Trash" busyLabel="Moving…" cancelLabel="Cancel"
        onConfirm={async ()=>{ await admin.onDelete(t); }} onClose={()=>setConfirmDel(false)} />}
    </span>
  );
}
function TaskCard({ t, me, onClick }) {
  const d = daysTo(t.postDate);
  // Once a task is Posted the work is done, so we drop the due/overdue chip
  // entirely (showing "overdue" on finished content is just noise).
  const isPosted = t.status==="Posted";
  const dueCls = d===null?"due-ok":d<0?"due-over":d<=2?"due-soon":"due-ok";
  const dueTxt = d===null?"No date":d<0?`${Math.abs(d)}d overdue`:d===0?"Due today":d===1?"Due tomorrow":`Due ${fmt(t.postDate)}`;
  // De-duplicate owner + crew so the same person shows one avatar.
  const people = [{name:t.owner,owner:true}, ...(t.support||[]).map(s=>({name:s.name}))];
  const seen = new Set(); const uniquePeople = people.filter(p=>!seen.has(p.name)&&seen.add(p.name));
  // Only surface ownership when it helps you act: if you're supporting (not the
  // lead), name the lead. "Who owns it" otherwise lives in the detail screen.
  const supporting = me && t.owner!==me.name && (t.support||[]).some(s=>s.name===me.name);
  // Mobile-first card: title · status · due · next · avatars.
  const admin = useContext(TaskAdminContext);   // admin quick-actions on the card
  return (
    <div className="sb-task sb-task-act" role="button" tabIndex={0} onClick={onClick}
      onKeyDown={(e)=>{ if(e.key==="Enter"||e.key===" "){ e.preventDefault(); onClick(); } }}>
      <div className="row1">
        <span className="title" dir="auto">{t.title}</span>
        <span className="sb-rowtags">
          {t.priority==="High" && <span className={"sb-pri "+priorityClass(t.priority)}>▲</span>}
          <span className={"sb-chip "+typeClass(t.type)}>{t.type}</span>
          {admin && <TaskAdminMenu t={t} admin={admin} className="sb-cardkebab" />}
        </span>
      </div>

      {/* Status is dominant; due date pops; "Next" + blocker are supporting text. */}
      <div className="sb-cardstatus">
        <span className={"sb-status "+statusClass(t.status)}><span className="pip"/>{t.status}</span>
        {!isPosted && <span className={"sb-due "+dueCls}><ClockIcon className="hi hi-xs" aria-hidden="true"/>{dueTxt}</span>}
      </div>
      {/* Fixed order: blocking issue → up next → supporting/owner → avatars. */}
      {t.blockedOn && <div className="sb-next blocked"><span className="sb-next-lbl">Blocked</span>Waiting on {t.blockedOn}</div>}
      {!isPosted && <div className="sb-next"><span className="sb-next-lbl">Next</span>{nextStep(t.status)}</div>}
      {supporting && <div className="sb-support">Supporting {t.owner.split(" ")[0]}</div>}

      <div className="sb-ppl">
        {uniquePeople.slice(0,5).map((p,i)=>(
          <span key={i} className={"sb-av"+(p.owner?" owner":"")}
            style={me&&p.name===me.name?{outline:"2px solid var(--violet)"}:{}}>{initials(p.name)}</span>
        ))}
        {/* Legacy embedded-comment count. Post-migration, new comments live in the
            subcollection and aren't counted here — reading it per card would be one
            extra query per row. A backend-maintained `commentCount` (Phase 3) makes
            this exact; the full thread is always correct on open. */}
        {(t.comments?.length>0) && <span style={{fontSize:11,color:"var(--muted)",marginInlineStart:"auto"}}>{Ic.chat} {t.comments.length}</span>}
      </div>
    </div>
  );
}

/* ===================================================================
   TASK DETAIL
   =================================================================== */
/* Reusable URL field used everywhere a link is expected (content links,
   reference, deliverables, drive links, post link, future URL fields). Actions
   live INSIDE the input on the right — Open (↗) then Copy (📋), shown only when
   there's a valid URL. Owns its own validation UI (inline error + subtle
   "valid link" hint) and copy feedback; the parent just reads `value`/`onChange`
   and optionally persists on `onBlur`. Exposes disabled + loading states. */
function UrlInput({ value, onChange, onBlur, placeholder = "https://…", disabled = false, loading = false, id, ariaLabel }) {
  const [touched, setTouched] = useState(false);
  const [copied, setCopied] = useState(false);
  const copiedT = useRef(null);
  useEffect(() => () => clearTimeout(copiedT.current), []);
  const v = (value || "").trim();
  const valid = isValidUrl(v);
  const showError = touched && !!v && !valid;
  const hasText = !!v;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(v);
      setCopied(true);
      clearTimeout(copiedT.current);
      copiedT.current = setTimeout(() => setCopied(false), 2000);
    } catch { /* clipboard unavailable — no-op */ }
  };
  return (
    <div className="sb-urlfield">
      <div className={"sb-urlwrap"+(hasText?" has-actions":"")}>
        <input id={id} type="url" inputMode="url" autoComplete="off" spellCheck={false}
          className="sb-urlctrl" value={value || ""} disabled={disabled}
          aria-label={ariaLabel} aria-invalid={showError || undefined} placeholder={placeholder}
          onChange={e => onChange(e.target.value)}
          onBlur={() => { setTouched(true); onBlur && onBlur(); }} />
        {hasText && (
          <div className="sb-urlactions">
            {loading
              ? <span className="sb-banner-spin" aria-hidden="true" />
              : <>
                  {valid && <a className="sb-urlbtn" href={v} target="_blank" rel="noreferrer noopener"
                    title="Open link" aria-label="Open link"><ArrowTopRightOnSquareIcon className="hi hi-sm" aria-hidden="true" /></a>}
                  <button type="button" className={"sb-urlbtn"+(copied?" copied":"")} onClick={copy}
                    disabled={!valid} title={copied ? "Copied" : "Copy link"} aria-label="Copy link">
                    {copied ? <CheckIcon className="hi hi-sm" aria-hidden="true" /> : <ClipboardIcon className="hi hi-sm" aria-hidden="true" />}</button>
                </>}
          </div>
        )}
      </div>
      {showError
        ? <div className="sb-fielderr" role="alert">Please enter a valid URL.</div>
        : copied
        ? <div className="sb-urlhint copied" role="status"><CheckIcon className="hi hi-sm" aria-hidden="true"/> Link copied</div>
        : valid
        ? <div className="sb-urlhint ok"><CheckIcon className="hi hi-sm" aria-hidden="true"/> Valid link</div>
        : null}
    </div>
  );
}
/* Non-admin deep-link into content we KNOW is in Trash (Option A: members can read
   it, so this is never an access problem). Accurate, Trash-specific copy — no false
   "you may not have access" and no Restore (admin-only). */
function TrashedContentUnavailable({ onBack }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onBack(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onBack]);
  return (
    <Portal>
      <div className="sb-scrim" onMouseDown={onBack}>
        <div className="sb-sheet sb-sheet-sm" onMouseDown={e=>e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Content in Trash">
          <div className="bd" style={{textAlign:"center",padding:"32px 22px"}}>
            <div className="sb-empty"><div className="big"><TrashIcon className="hi hi-empty" aria-hidden="true"/></div></div>
            <h2 className="sb-serif" style={{fontSize:18,marginBottom:6}}>This content is in Trash</h2>
            <p className="sb-sub" style={{maxWidth:"36ch",margin:"0 auto 18px"}}>
              An admin moved it to Trash, so it's off the board for now. An admin can restore it.
            </p>
            <button className="sb-btn" style={{maxWidth:220,margin:"0 auto"}} onClick={onBack}>Go back</button>
          </div>
        </div>
      </div>
    </Portal>
  );
}

/* Friendly dead-end for a notification/deep-link whose content is gone
   (deleted, archived out of view, or not permitted). Never a blank page. */
function MissingContent({ onBack }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onBack(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onBack]);
  return (
    <Portal>
      <div className="sb-scrim" onMouseDown={onBack}>
        <div className="sb-sheet sb-sheet-sm" onMouseDown={e=>e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Content unavailable">
          <div className="bd" style={{textAlign:"center",padding:"32px 22px"}}>
            <div className="sb-empty"><div className="big"><ExclamationTriangleIcon className="hi hi-empty" aria-hidden="true"/></div></div>
            <h2 className="sb-serif" style={{fontSize:18,marginBottom:6}}>This content is no longer available</h2>
            <p className="sb-sub" style={{maxWidth:"34ch",margin:"0 auto 18px"}}>
              It may have been deleted or archived, or you may not have access to it.
            </p>
            <button className="sb-btn" style={{maxWidth:220,margin:"0 auto"}} onClick={onBack}>Go back</button>
          </div>
        </div>
      </div>
    </Portal>
  );
}

/* Admin deep-linked (or live-updated) into content that now sits in Trash. Rather
   than flash the normal editable detail, show a calm recovery state: what it is,
   that it's in Trash, and a real Restore. Restore returns to the normal detail in
   place (openTask flips back to visible); Close/Escape leaves and cleans the URL.
   Its own focus + Escape handling means when this REPLACES an open TaskDetail
   (the task was trashed while open), focus lands here, not nowhere. */
function TrashedContentNotice({ task, onRestore, onClose }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const btnRef = useRef(null);
  useEffect(() => { btnRef.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape" && !busy) onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, busy]);
  const restore = async () => {
    if (busy) return;
    setErr(null); setBusy(true);
    try {
      const res = await onRestore();
      if (!res || !res.ok) { setBusy(false); setErr("Couldn't restore — it's still in Trash."); }
      // On success the task flips to visible; this notice unmounts on its own.
    } catch { setBusy(false); setErr("Couldn't restore — it's still in Trash."); }
  };
  return (
    <Portal>
      <div className="sb-scrim" onMouseDown={() => !busy && onClose()}>
        <div className="sb-sheet sb-sheet-sm" onMouseDown={e=>e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Content in Trash">
          <div className="bd" style={{textAlign:"center",padding:"32px 22px"}}>
            <div className="sb-empty"><div className="big"><TrashIcon className="hi hi-empty" aria-hidden="true"/></div></div>
            <h2 className="sb-serif" style={{fontSize:18,marginBottom:6}}>This content is in Trash</h2>
            <p className="sb-sub" style={{maxWidth:"36ch",margin:"0 auto 6px"}}>
              “<bdi>{task._rawTitle || task.title || "Untitled"}</bdi>” was moved to Trash. It's excluded from
              dashboards, capacity and reminders until you restore it.
            </p>
            {err && <div className="sb-lerr" role="alert" style={{margin:"12px auto 0",maxWidth:"36ch"}}>{err}</div>}
            <div className="sb-btnrow" style={{marginTop:18,maxWidth:320,marginInline:"auto"}}>
              <button ref={btnRef} className="sb-btn" disabled={busy} aria-busy={busy} onClick={restore}>
                <ArrowUturnLeftIcon className="hi hi-sm" aria-hidden="true"/> {busy ? "Restoring…" : "Restore content"}</button>
              <button className="sb-btn ghost" disabled={busy} onClick={onClose}>Close</button>
            </div>
          </div>
        </div>
      </div>
    </Portal>
  );
}

// Render a comment body with WhatsApp-style @mention highlighting. Mentions are
// Render a comment body with @mention highlighting. PREFERS the stored token
// positions (mentionRanges) so a mention keeps its exact highlight even when the
// separator was deleted (@Tofunmihey → @Tofunmi highlighted, hey plain). Falls back
// to name-based matching for comments WITHOUT ranges (older docs / the old
// first-name implementation). Rendered as SAFE React text nodes (never HTML),
// preserving whitespace + newlines; positions are rendering-only, never identity.
function CommentText({ c, users }) {
  const legacyNames = useMemo(() => {
    if (Array.isArray(c.mentionNames) && c.mentionNames.length) return [];
    const byId = new Map((users || []).map((u) => [u.id, u]));
    return (c.mentions || [])
      .map((uid) => { const u = byId.get(uid); return u && u.name ? u.name.split(/\s+/)[0] : null; })
      .filter(Boolean);
  }, [c.mentions, c.mentionNames, users]);
  const segs = useMemo(() => {
    const r = c.mentionRanges;
    if (Array.isArray(r) && r.length >= 2) {
      const spans = [];
      for (let i = 0; i + 1 < r.length; i += 2) if (typeof r[i] === "number" && typeof r[i + 1] === "number") spans.push({ start: r[i], end: r[i + 1] });
      return tokenSegments(c.txt || "", spans);   // exact stored positions
    }
    return mentionSegments(c.txt || "", { mentionNames: c.mentionNames, legacyNames, mentionAll: c.mentionAll });
  }, [c.txt, c.mentionRanges, c.mentionNames, c.mentionAll, legacyNames]);
  return segs.map((s, i) => s.mention
    ? <span key={i} className={"sb-mention-tag" + (s.group ? " grp" : "")}>{s.text}</span>
    : <span key={i}>{s.text}</span>);
}

export function TaskDetail({ task, me, isAdmin, isQA, users, focus, highlightComment, onClose, onStatus, onAction, onApprove, onAdminOverride, onLinkField, onRequestChanges, onBlocked, onComment, onReact, onEdit, onDuplicate, onDelete, onSaved, onSaveError }) {
  const [confirmDel, setConfirmDel] = useState(false);   // admin delete confirmation
  // Escape closes the detail overlay — but not while the delete confirmation is
  // up (that alertdialog handles its own Escape first).
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape" && !confirmDel) onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, confirmDel]);
  // @mentions: the MentionComposer owns the draft + typeahead and reports the
  // selected UIDs (identity) + exact name strings + the group flag on post; the
  // server re-validates every recipient. Candidates = active/approved teammates
  // (minus self); current-task assignees are ranked first in the typeahead.
  const mentionCandidates = useMemo(() => mentionableUsers(users, me), [users, me]);
  const mentionAssignees = useMemo(() => taskAssigneeUids(task), [task]);
  // Production fields (content links + "Waiting on"): per-field save state, persisted on
  // blur (src/taskFieldSave.js). Unedited fields follow the live task; edited ones keep their
  // text until the server accepts the save. The ref mirrors the state so async settles and
  // snapshot reconciles always start from the latest value. Keyed by task id.
  const [fields, setFieldsState] = useState(() => initFieldState(task));
  const fieldsRef = useRef(fields);
  const setFields = (next) => { fieldsRef.current = next; setFieldsState(next); };
  const mountedRef = useRef(true);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  useEffect(() => { setFields(reconcileFieldState(fieldsRef.current, task)); }, [task.links, task.blockedOn]);
  const links = linkView(fields);
  const [advancing, setAdvancing] = useState(false);            // guided action in flight
  const [offline, setOffline] = useState(typeof navigator !== "undefined" && navigator.onLine === false);
  useEffect(() => {
    const on = () => setOffline(false), off = () => setOffline(true);
    window.addEventListener("online", on); window.addEventListener("offline", off);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); };
  }, []);
  const [showOverride, setShowOverride] = useState(false);      // admin override panel revealed
  const [overrideTo, setOverrideTo] = useState("");             // destination status
  const [overrideReason, setOverrideReason] = useState("");     // required audit reason
  const [overrideChanges, setOverrideChanges] = useState("");   // revision instructions (Changes Requested only)
  const [overrideConfirm, setOverrideConfirm] = useState(false);// confirmation dialog
  const [askChanges, setAskChanges] = useState(false);          // "Request changes" composer revealed
  const [qaDirty, setQaDirty] = useState(false);                // composer has unsent, non-whitespace text
  const [qaSending, setQaSending] = useState(false);            // revision request in flight
  const [confirmDiscardNote, setConfirmDiscardNote] = useState(false); // collapse the composer with a draft
  const [confirmApprove, setConfirmApprove] = useState(false);  // Approve while a draft exists
  const [warn, setWarn] = useState("");
  const [copiedKey, setCopiedKey] = useState(""); // #7 — copy feedback for the read-only reference link
  // Deep-link focus: a notification can open this content straight to its QA
  // review panel or its Discussion. Scroll that section into view and flash it
  // once, so the user lands on exactly what the notification was about.
  const reviewRef = useRef(null);
  const discussRef = useRef(null);
  const [flashSection, setFlashSection] = useState(null);
  useEffect(() => {
    if (!focus) return;
    const el = focus === "review" ? reviewRef.current : (focus === "comments" ? discussRef.current : null);
    if (!el) return;
    const t = setTimeout(() => {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
      setFlashSection(focus);
      setTimeout(() => setFlashSection(null), 1600);
    }, 220);   // let the sheet finish its open animation first
    return () => clearTimeout(t);
  }, [focus]);
  // A revealed composer with unsent, non-whitespace text = a dirty draft. It drives
  // EVERY exit path: the route-aware guard below (scrim / ✕ / Back / other route
  // all navigate, so the blocker catches them) and the Approve gate.
  const draftDirty = askChanges && qaDirty;
  // Link / "Waiting on" edits not yet saved (or refused) are protected by the same guard:
  // ✕, the scrim, Escape, Back and opening another task all navigate, so it asks first.
  const fieldsUnsaved = hasUnsavedFieldEdits(fields, task);
  const { leaveGuard: qaLeaveGuard } = useUnsavedRouteGuard(draftDirty || fieldsUnsaved);
  // Toggling "Request changes" closed with a draft asks first; opening is free.
  const toggleAskChanges = () => {
    if (draftDirty) { setConfirmDiscardNote(true); return; }
    setAskChanges((v) => !v);
  };
  // Collapsing the composer unmounts RevisionComposer, which discards its draft.
  const discardChangeNote = () => { setAskChanges(false); setConfirmDiscardNote(false); };
  // Approve is blocked mid-submit, and asks before discarding an unsent draft.
  const onApproveGuarded = () => {
    const gate = approveGate({ dirty: draftDirty, sending: qaSending });
    if (gate === "sending") return;
    if (gate === "confirm-discard") { setConfirmApprove(true); return; }
    onApprove();
  };
  const approveDiscardingDraft = () => { setAskChanges(false); setConfirmApprove(false); onApprove(); };
  // Close the workflow-correction flow and clear its draft (used by Cancel and on
  // a successful override). A FAILED submit does NOT call this — the draft persists.
  const closeOverride = () => { setShowOverride(false); setOverrideConfirm(false); setOverrideTo(""); setOverrideReason(""); setOverrideChanges(""); };
  // Concurrency: if another user/process moves the task to the selected destination
  // while the confirmation is open, that would be a no-op — kick back to the dialog
  // (whose own guard clears the stale selection). The server is still authoritative.
  useEffect(() => {
    if (overrideConfirm && overrideTo && overrideTo === task.status) setOverrideConfirm(false);
  }, [task.status, overrideConfirm, overrideTo]);
  // Discussion streams from the canonical tasks/{id}/comments subcollection. During
  // the migration window a task may still carry the legacy embedded array as well,
  // so merge and dedup the two — each comment renders exactly once (see mergeComments).
  const [subComments] = useCollection(`tasks/${task.id}/comments`, true);
  const comments = useMemo(() => mergeComments(task.comments, subComments), [task.comments, subComments]);
  // #12 — auto-saves surface a global "✓ Saved just now" banner (always visible,
  // whichever field was edited), via the parent.
  const flashSaved = () => onSaved && onSaved();
  // Persist one production field on blur, ONLY when its trimmed value differs from the live
  // value (focus/blur or whitespace never writes). "Saved" is shown only after the server
  // accepts the write; a rejection keeps the text, shows the reason and offers Retry. A
  // response for an older save of the same field is ignored (settleFieldSave).
  const saveField = async (field) => {
    const plan = planFieldSave(fieldsRef.current, field, task);
    if (plan.skip) { if (plan.state) setFields(plan.state); return; }
    setFields(plan.state);
    try {
      await (field === "blockedOn" ? onBlocked(plan.value) : onLinkField(field.slice("links.".length), plan.value));
      if (mountedRef.current) setFields(settleFieldSave(fieldsRef.current, field, plan.seq, true));
      // Only when this save is the field's latest and the field still shows what was written.
      if (mountedRef.current && saveConfirmed(fieldsRef.current, field, plan.seq, plan.value)) flashSaved();
    } catch (e) {
      if (mountedRef.current) setFields(settleFieldSave(fieldsRef.current, field, plan.seq, false, classifySaveError(e)));
      else onSaveError && onSaveError(e);   // closed meanwhile (e.g. moved to Trash): still reported
    }
  };
  const fieldStatus = (field) => {
    const st = fields[field];
    if (st.status === "saving") return <div className="sb-urlhint" role="status">{offline ? "Saving — will sync when you're back online…" : "Saving…"}</div>;
    if (st.status === "failed") return <div className="sb-fielderr" role="alert">{SAVE_ERROR_TEXT[st.error] || SAVE_ERROR_TEXT.other} Your text is kept.{" "}
      <button type="button" className="sb-fieldlink" onClick={() => saveField(field)} disabled={!canEditProd}>Retry</button></div>;
    return null;
  };
  const copyUrl = async (key, url) => {
    try { await navigator.clipboard.writeText(url); setCopiedKey(key); setTimeout(()=>setCopiedKey(""), 1600); } catch {}
  };
  const EMOJIS = ["👍","🔥","🙏","👀"];
  const isLink = task.link && task.link.startsWith("http");
  const phase = statusPhase(task.status);
  // A pure QA reviewer (QA and not admin) can OBSERVE production but not OPERATE
  // it: no guided production step, no edit/assign/delete — only review actions,
  // gated by canMakeReviewDecision (the single source of the review policy).
  const reviewerOnly = !!me.qa && !isAdmin;
  // Production DATA (content links, blocker) is editable only by an ASSIGNEE (owner
  // or crew) or an Admin — mirrors pMemberFieldsOk() in firestore.rules. Everyone
  // else sees the values read-only (no silently-failing controls).
  const canEditProd = canAdvanceProduction(task, me);
  // Review authority (Approve / Request changes) is qa === true only — an admin
  // does NOT inherit it. This is the single source for showing the QA panel, and
  // it mirrors the firestore.rules boundary. Admin override is a separate axis.
  const canReview = canMakeReviewDecision(me, task);   // active + approved + qa===true + In Review
  const canOverride = canAdminOverride(me);            // active admin — an exceptional, audited action
  const action = reviewerOnly ? null : workflowAction(task, me);   // the single guided step for this user
  const required = requiredLinkKeys(task.type);
  // Only the type's required links (plus any already filled) — keeps it focused.
  const linkKeys = Object.keys(LINK_FIELDS).filter(k => required.includes(k) || (links[k]||"").trim());
  // A submit-to-QA step (Submit / Resubmit) is BLOCKED until every required link is a
  // valid http(s) URL — missingLinks now validates the URL, so blank, whitespace,
  // plain text, or a scheme-less value all count as missing. Drives both the disabled
  // button and the persistent inline hint naming the exact fields to complete.
  const missingReqLinks = action?.requiresLinks ? missingLinks({ ...task, links }) : [];
  const submitBlocked = missingReqLinks.length > 0;
  const submitHint = submitBlocked
    ? `Add a valid link (https://…) for ${missingReqLinks.map(k => LINK_FIELDS[k]).join(" and ")} before submitting for QA.`
    : "";
  // The "Changes requested" feedback shown to the OWNER — resolved source-first by
  // latestChangeRequest so an admin override's audit reason is never exposed as
  // revision guidance (a legacy override without instructions shows a neutral note).
  const changeRequest = latestChangeRequest(task);
  const lastFeedback = changeRequest ? changeRequest.text : undefined;

  const tm = (t) => typeof t === "number" ? formatDateTime(t) : t;

  // Run the guided action, enforcing its preconditions (same gates as the rules). One at a
  // time: the button is disabled until the transition settles.
  const doAction = async () => {
    if (!action || advancing) return;
    // Unsaved link edits travel WITH the status change (one atomic transaction, validated
    // against the links read in it), so the status never advances without its deliverable
    // link and another person's newer link is never reverted.
    const edits = action.requiresLinks ? pendingLinkEdits(fieldsRef.current) : {};
    if (action.requiresLinks) {
      const bad = Object.keys(edits).filter((k) => edits[k] && !isValidUrl(edits[k]));
      if (bad.length) { setWarn(`Fix the ${bad.map(k=>LINK_FIELDS[k]).join(", ")} link first — it isn't a valid URL.`); return; }
      const miss = missingLinks({ ...task, links });
      if (miss.length) { setWarn(`Add the required content link${miss.length>1?"s":""} first: ${miss.map(k=>LINK_FIELDS[k]).join(", ")}.`); return; }
    }
    setWarn("");
    setAdvancing(true);
    try {
      const res = await onAction(action, {}, Object.keys(edits).length ? edits : undefined);
      if (res && res.ok && !res.idempotent && mountedRef.current) setFields(markLinksSaved(fieldsRef.current, edits));
    } finally { if (mountedRef.current) setAdvancing(false); }
  };

  return (
    <Portal>
    <div className="sb-scrim" onClick={onClose}>
      <div className="sb-sheet" onClick={e=>e.stopPropagation()} role="dialog" aria-modal="true" aria-label={`Content details: ${task.title}`}>
        <div className="hd">
          <span className={"sb-chip "+typeClass(task.type)}>{task.type}</span>
          <button className="sb-x" onClick={onClose} aria-label="Close"><XMarkIcon className="hi" aria-hidden="true" /></button>
        </div>
        <div className="bd">
          <h2 style={{fontSize:22,fontWeight:600,lineHeight:1.15,marginBottom:8}}>{task.title}</h2>

          {/* Status is the dominant signal; "Next" is small supporting text. */}
          <div className="sb-statusline">
            <span className={"sb-status big "+statusClass(task.status)}><span className="pip"/>{task.status}</span>
            {task.priority==="High" && <span className={"sb-pri "+priorityClass(task.priority)}>▲ High</span>}
            <span className="sb-tag">{task.location==="Both"?"479 + 828":task.location}</span>
            {task.relatedEvent && <span className="sb-tag">{task.relatedEvent}</span>}
          </div>
          <div className="sb-nextline">Next: {nextStep(task.status)}</div>

          {/* Workflow stepper: the six forward steps; "Changes Requested" is a
              returned branch on the review step, called out in text below. */}
          {(() => {
            const FLOW = ["Planned","In Progress","In Review","Approved","Ready to Post","Posted"];
            const returned = task.status==="Changes Requested";
            const flowIdx = returned ? 2 : FLOW.indexOf(task.status);
            const stepNum = flowIdx + 1;
            const curLabel = returned ? "Changes Requested" : FLOW[flowIdx];
            return (<>
              {/* Desktop: the full six-step horizontal stepper. */}
              <div className="sb-stepper" aria-label="Workflow progress">
                {FLOW.map((st,i)=>(
                  <div key={st} className={"sb-step"+(i<flowIdx?" done":i===flowIdx?" now":"")+(returned&&i===2?" branch":"")}>
                    <span className="dot" aria-hidden="true">{i<flowIdx && <CheckCircleIcon className="hi hi-sm"/>}</span>
                    <span className="stlbl">{st}</span>
                  </div>
                ))}
              </div>
              {/* Mobile: a compact "Step N of 6 · Stage" summary that expands to a
                  vertical timeline — no clipping, no blind horizontal scroll. Native
                  <details> gives an accessible, keyboard-operable disclosure. */}
              <details className="sb-stepper-m">
                <summary className="sb-stepsum" aria-label={`Workflow progress: step ${stepNum} of 6, ${curLabel}. Expand for the full timeline`}>
                  <span className="sb-stepsum-main">
                    <span className="sb-stepsum-count">Step {stepNum} of 6</span>
                    <span className={"sb-stepsum-stage"+(returned?" branch":"")}>{curLabel}</span>
                  </span>
                  <span className="sb-stepsum-next">Next: {nextStep(task.status)}</span>
                  <ChevronRightIcon className="hi hi-sm sb-stepsum-chev" aria-hidden="true"/>
                </summary>
                <ol className="sb-timeline">
                  {FLOW.map((st,i)=>(
                    <li key={st} className={"sb-tl-step"+(i<flowIdx?" done":i===flowIdx?" now":" upcoming")+(returned&&i===2?" branch":"")}>
                      <span className="sb-tl-dot" aria-hidden="true">{i<flowIdx && <CheckCircleIcon className="hi hi-sm"/>}</span>
                      <span className="sb-tl-lbl">{st}</span>
                      {i===flowIdx && <span className="sb-tl-here">{returned?"Changes requested":"You are here"}</span>}
                    </li>
                  ))}
                </ol>
              </details>
              {returned && <div className="sb-step-note" role="status">
                <ExclamationTriangleIcon className="hi hi-sm" aria-hidden="true"/> Returned — changes requested. Resubmit for review when ready.</div>}
            </>);
          })()}

          {task.brief && (
            <div className="sb-brief">
              <div className="sb-brief-h">Brief &amp; Notes</div>
              <div className="sb-brief-b">{task.brief}</div>
            </div>
          )}

          {/* QA sent it back — show the feedback to the owner. */}
          {task.status==="Changes Requested" && lastFeedback && (
            <div className="sb-lerr" style={{marginBottom:12}}><b>Changes requested:</b> {lastFeedback}</div>
          )}

          {/* The guided primary action for this user (Start work / Submit for QA /
              Mark ready to post / Mark as posted). */}
          {action && (
            <div style={{marginBottom:14}}>
              <button className="sb-btn" onClick={doAction} disabled={submitBlocked || advancing} aria-busy={advancing || undefined}
                aria-describedby={submitBlocked ? "sb-submit-hint" : undefined}>{advancing ? "Saving…" : action.label}</button>
              {submitBlocked && <div className="sb-lerr" id="sb-submit-hint" style={{marginTop:8}}>{submitHint}</div>}
              {warn && <div className="sb-lerr" style={{marginTop:8}}>{warn}</div>}
            </div>
          )}
          {!action && task.status==="In Review" && !isQA && (
            <div className="sb-banner" style={{marginBottom:14}}>⏳ Submitted. Awaiting QA review.</div>
          )}

          {/* QA panel — Approve / Request changes. Gated by canMakeReviewDecision
              (active + approved + qa===true + In Review), the SAME predicate the
              firestore.rules review boundary enforces — so the control and the rule
              can't drift, and an Admin-only user never sees it. Admin ≠ QA. */}
          {canReview && (
            <div className={"sb-qa"+(flashSection==="review"?" sb-flash":"")} ref={reviewRef}>
              <b>QA review</b>
              <div className="sb-btnrow">
                <button className="sb-btn green compact" onClick={onApproveGuarded} disabled={qaSending}>Approve</button>
                <button className="sb-btn ghost subtle-danger compact" aria-expanded={askChanges}
                  onClick={toggleAskChanges} disabled={qaSending}>Request changes</button>
              </div>
              {askChanges && (
                <RevisionComposer
                  onSend={onRequestChanges}
                  onSent={()=>setAskChanges(false)}
                  onDirtyChange={setQaDirty}
                  onSendingChange={setQaSending} />
              )}
              {confirmDiscardNote && (
                <ConfirmDialog tone="warning" icon="warning"
                  title="Discard your revision note?"
                  body="You've written a revision request that hasn't been sent. If you discard it now, it will be lost."
                  cancelLabel="Keep writing" confirmLabel="Discard"
                  onConfirm={discardChangeNote} onClose={()=>setConfirmDiscardNote(false)} />
              )}
              {confirmApprove && (
                <ConfirmDialog tone="warning" icon="warning"
                  title="Discard your revision note and approve?"
                  body="You've written a revision request that hasn't been sent. Approving this content will discard it."
                  cancelLabel="Keep writing" confirmLabel="Discard & approve"
                  onConfirm={approveDiscardingDraft} onClose={()=>setConfirmApprove(false)} />
              )}
            </div>
          )}

          {/* Content links — appear once production has started (not at Planned).
              Required ones (by type) gate the Submit-for-QA step. */}
          {phase>=1 && <>
            <div className="sb-shead" style={{marginTop:6}}><h2>Content links</h2>
              {required.length>0 && <span className="sb-sub" style={{margin:0}}>* required for QA</span>}</div>
            {linkKeys.map(k => {
              const val = links[k] || "";
              return (
                <div className="sb-field" key={k}>
                  <label htmlFor={"lk-"+k}>{LINK_FIELDS[k]}{required.includes(k) && <span style={{color:"var(--red)"}}> *</span>}</label>
                  <UrlInput id={"lk-"+k} value={val} ariaLabel={LINK_FIELDS[k]} placeholder="https://drive.google.com/…"
                    disabled={!canEditProd} loading={fields["links."+k].status === "saving"}
                    onChange={nv=>setFields(editField(fieldsRef.current, "links."+k, nv))}
                    onBlur={()=>saveField("links."+k)} />
                  {fieldStatus("links."+k)}
                </div>
              );
            })}
          </>}

          {/* Waiting on (blocker) — editable while the task is live. */}
          {task.status!=="Posted" && (
            <div className="sb-field"><label htmlFor="td-blocked">Waiting on (leave blank if not blocked)</label>
              <input id="td-blocked" value={fields.blockedOn.value} onChange={e=>setFields(editField(fieldsRef.current, "blockedOn", e.target.value))} disabled={!canEditProd}
                onBlur={()=>saveField("blockedOn")}
                placeholder="e.g. Pastor's approval, David's graphics" />
              {fieldStatus("blockedOn")}
            </div>
          )}

          <div className="sb-cap" style={{marginTop:6}}>
            <Detail k="Owner (lead)" v={task.owner==="Pending" ? (task.ownerSuggested ? `Pending: ${task.ownerSuggested} (from import)` : "Pending") : task.owner} />
            <Detail k="Priority" v={task.priority || "Medium"} />
            <Detail k="Shoot date" v={fmt(task.shootDate)} />
            <Detail k="Post date" v={fmt(task.postDate)} />
            {task.notes && <Detail k="Notes" v={task.notes} />}
            {task.link && (isLink
              ? <div className="sb-refrow">
                  <span className="sb-refrow-k">Reference</span>
                  <div className="sb-refrow-main">
                    <a className="sb-refrow-url" href={task.link} target="_blank" rel="noreferrer noopener" title={task.link}>{task.link}</a>
                    <div className="sb-refrow-actions">
                      <a className="sb-urlbtn" href={task.link} target="_blank" rel="noreferrer noopener"
                        title="Open link" aria-label="Open link"><ArrowTopRightOnSquareIcon className="hi hi-sm" aria-hidden="true"/></a>
                      <button type="button" className={"sb-urlbtn sb-refcopy"+(copiedKey==="ref"?" copied":"")}
                        title={copiedKey==="ref"?"Copied":"Copy link"} aria-label="Copy link" onClick={()=>copyUrl("ref",task.link)}>
                        {copiedKey==="ref"
                          ? <><CheckIcon className="hi hi-sm" aria-hidden="true"/><span className="sb-refcopy-txt">Copied</span></>
                          : <ClipboardDocumentIcon className="hi hi-sm" aria-hidden="true"/>}</button>
                    </div>
                  </div>
                </div>
              : <Detail k="Reference" v={task.link} />)}
          </div>

          <div className="sb-shead" style={{marginTop:18}}><h2>Production team</h2></div>
          {(task.support||[]).length===0
            ? <div className="sb-empty" style={{padding:16}}>No production team assigned yet.</div>
            : <div className="sb-crewlist">
                {orderedCrew(task.support).map(({s,i})=>{
                  const pending = s.name==="Pending";
                  return (
                    <div className="sb-crewrow" key={(s.name||"pending")+"-"+i}>
                      <span className="sb-av sb-crew-av" aria-hidden="true">{pending ? "?" : initials(s.name)}</span>
                      <div className="sb-crew-main">
                        <span className="sb-crew-name">{pending ? pendingCrewLabel(s) : s.name}</span>
                        <div className="sb-crew-meta">
                          <span className="sb-crew-rolestatic">{crewRoleLabel(s)}</span>
                          {s.loc && <span className="sb-crew-loc">{s.loc}</span>}
                          {pending && s.suggested && <span className="sb-crew-loc">suggested: {s.suggested}</span>}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>}

          {/* Activity timeline — created / status changes / QA / approvals,
              merged with comments, newest first. Approval events are tinted. */}
          <div className="sb-shead" style={{marginTop:18}}><h2>Activity</h2></div>
          {(() => {
            const events = [
              ...(task.activity||[]),
              ...comments.map(c=>({ type:"comment", by:c.who, at:c.tm, note:c.txt })),
            ].sort((a,b)=>(b.at||0)-(a.at||0));
            return events.length===0
              ? <div className="sb-empty" style={{padding:16}}>No activity yet.</div>
              : <div className="sb-timeline">
                  {events.map((e,i)=>(
                    <div className={"sb-tl"+(isApprovalEvent(e)?" qa":"")} key={i}>
                      <span className="sb-tl-dot"/>
                      <div style={{flex:1,minWidth:0}}>
                        <div className="sb-tl-top"><b>{activityLabel(e)}</b><span className="sb-tl-tm">{tm(e.at)}</span></div>
                        <div className="sb-tl-sub">{e.by}{["comment","changes_requested","assigned"].includes(e.type) && e.note ? ` · ${e.note}` : ""}</div>
                      </div>
                    </div>
                  ))}
                </div>;
          })()}

          <div className="sb-react">
            {EMOJIS.map(e=>{
              const arr = task.reactions?.[e]||[];
              return <button key={e} className={"sb-reactbtn"+(arr.includes(me.name)?" on":"")}
                onClick={()=>onReact(e)}>{e} {arr.length>0 && arr.length}</button>;
            })}
          </div>

          <div className={"sb-shead"+(flashSection==="comments"?" sb-flash":"")} ref={discussRef} style={{marginTop:18}}><h2>Discussion</h2></div>
          <div className="sb-sub" style={{marginTop:-6}}>Keep it here, not in WhatsApp.</div>
          {comments.map((c,i)=>(
            <div className="sb-cmt" key={c.id||i}>
              <div className="who">{c.who}</div>
              <div className="txt"><CommentText c={c} users={users} /></div>
              <div className="tm">{tm(c.tm)}</div>
            </div>
          ))}
          <MentionComposer candidates={mentionCandidates} assigneeUids={mentionAssignees}
            onPost={(txt, meta) => onComment(txt, meta)} />

          {/* Admin controls = application management, SEPARATE from the QA review
              panel above (Admin ≠ QA). Three tiers: content management, then the
              prominent workflow-correction entry point, then a Danger zone last. */}
          {canOverride && <>
            <div className="sb-shead" style={{marginTop:20}}><h2>Admin controls</h2></div>

            {/* 1 · Content management */}
            <div className="sb-btnrow">
              <button className="sb-btn ghost" onClick={onEdit}>Edit details</button>
              {onDuplicate && <button className="sb-btn ghost" onClick={onDuplicate}>Duplicate</button>}
            </div>

            {/* 2 · Workflow correction — a prominent, available (not primary,
                 not destructive) entry point that OPENS a focused dialog. */}
            {onAdminOverride && (
              <button type="button" className={"sb-corr-entry"+(showOverride?" open":"")}
                onClick={()=>setShowOverride(true)} aria-haspopup="dialog" aria-expanded={showOverride}>
                <span className="sb-corr-entry-ic" aria-hidden="true"><ExclamationTriangleIcon className="hi hi-sm" /></span>
                <span className="sb-corr-entry-tx">
                  <span className="sb-corr-entry-ti">Correct workflow status
                    <span className="sb-corr-badge">Admin only</span></span>
                  <span className="sb-corr-entry-sub">Move this content to a different stage when its current status is incorrect. Every correction is recorded.</span>
                </span>
                <ChevronRightIcon className="hi hi-sm sb-corr-entry-chev" aria-hidden="true" />
              </button>
            )}

            {/* 3 · Remove — visually set apart and placed LAST. Moves the content
                to Trash (recoverable from Admin → Content), never a hard delete. */}
            {onDelete && (
              <div className="sb-danger">
                <div className="sb-danger-hd"><span className="sb-danger-lbl">Remove content</span></div>
                <button className="sb-btn danger" onClick={()=>setConfirmDel(true)}>Move to Trash</button>
              </div>
            )}
          </>}
        </div>
      </div>
    </div>
    {confirmDel && onDelete && <ConfirmDialog
      title={`Move “${task.title}” to Trash?`}
      body={`“${task.title}” will move to Trash.`}
      consequences={[
        "It stops counting toward dashboards, capacity, reminders and QA.",
        "You can restore it from Admin → Content → Trash.",
        "Its comments, links and activity are kept.",
      ]}
      confirmLabel="Move to Trash" busyLabel="Moving…" cancelLabel="Cancel"
      onConfirm={async ()=>{ await onDelete(); }} onClose={()=>setConfirmDel(false)} />}
    {/* Workflow-correction flow: a FOCUSED dialog collects the destination + reason,
        then a confirmation step submits through the audited callable. One modal at a
        time; the draft (overrideTo/overrideReason) lives here so a failed submit
        preserves it, and success clears everything. */}
    {showOverride && !overrideConfirm && canOverride && onAdminOverride && (
      <Portal><AdminOverrideDialog task={task}
        to={overrideTo} setTo={setOverrideTo} reason={overrideReason} setReason={setOverrideReason}
        requestedChanges={overrideChanges} setRequestedChanges={setOverrideChanges}
        onReview={()=>setOverrideConfirm(true)} onClose={closeOverride} /></Portal>
    )}
    {/* Never render a confirmation whose current and new status are identical
        (the concurrent-update effect above also closes it on a race). */}
    {showOverride && overrideConfirm && canOverride && onAdminOverride && overrideTo !== task.status && (() => {
      const to = overrideTo, reason = overrideReason.trim(), rc = overrideChanges.trim();
      const isCR = to === "Changes Requested";
      const valid = !!to && !!reason && to !== task.status && (!isCR || !!rc);
      const summary = [
        `Current status: ${task.status}`,
        `New status: ${to || "—"}`,
        ...(isCR ? [`What needs to change: ${rc || "—"}`] : []),
        `Reason for administrative override: ${reason || "—"}`,
      ];
      return <ConfirmDialog tone="warning" icon="warning"
        title="Confirm status correction?"
        body={`This will move “${task.title}” from “${task.status}” to “${to || "—"}”.`}
        consequences={summary}
        note={isCR
          ? "This will send the content back for revision through an administrative override. It will not be recorded as a QA review decision."
          : "This bypasses the normal workflow and will be recorded as an administrative override. It does not count as a QA review decision."}
        confirmLabel="Confirm correction" cancelLabel="Cancel" busyLabel="Applying…"
        onConfirm={async ()=>{
          // Re-verify against the LATEST status right before the callable (server is
          // still authoritative and rejects a no-op with failed-precondition).
          if (to === task.status) throw new Error("Choose a status different from the current status.");
          if (!valid) throw new Error(isCR
            ? "Add revision instructions and a reason for the override."
            : "Choose a different destination status and a reason.");
          await onAdminOverride({ toStatus: to, reason, requestedChanges: isCR ? rc : undefined });
          closeOverride();
        }}
        onClose={()=>setOverrideConfirm(false)} />;
    })()}
    {/* Route-aware guard: any navigation away (scrim / ✕ / Back / another route)
        while a revision draft is unsent is intercepted with a discard confirm. */}
    {qaLeaveGuard}
    </Portal>
  );
}
function Detail({ k, v }) {
  return (
    <div style={{display:"flex",justifyContent:"space-between",gap:14,padding:"7px 0",borderBottom:"1px solid var(--line)"}}>
      <span style={{fontSize:12.5,color:"var(--muted)",fontWeight:600,flex:"none"}}>{k}</span>
      <span className="sb-detail-val" dir="auto">{v}</span>
    </div>
  );
}

/* ===================================================================
   TASK EDITOR
   =================================================================== */
/* Editor for a task's reminder schedule (also reused for the admin default
   schedule). Each row: days offset · before/after due · channels · recipients ·
   on/off. Capped at MAX_REMINDERS. */
function ReminderEditor({ reminders, onChange }) {
  const rem = reminders || [];
  const upd = (i, patch) => onChange(rem.map((r, j) => j === i ? { ...r, ...patch } : r));
  const toggleArr = (i, key, val) => {
    const s = new Set(rem[i][key] || []); s.has(val) ? s.delete(val) : s.add(val); upd(i, { [key]: [...s] });
  };
  const add = () => { if (rem.length >= MAX_REMINDERS) return; onChange([...rem,
    { id: `r${Date.now()}`, offset: 1, when: "before", channels: [...REMINDER_CHANNELS], recipients: ["owner"], enabled: true }]); };
  return (
    <div className="sb-remlist">
      {rem.map((r, i) => (
        <div className={"sb-rem" + (r.enabled === false ? " off" : "")} key={r.id || i}>
          <div className="hd">
            <input type="number" min="0" max="60" value={r.offset}
              onChange={e => upd(i, { offset: Math.max(0, Math.min(60, Number(e.target.value) || 0)) })} />
            <span>day{r.offset === 1 ? "" : "s"}</span>
            <select value={r.when} onChange={e => upd(i, { when: e.target.value })}>
              <option value="before">before due</option><option value="after">after due</option>
            </select>
            <Switch on={r.enabled!==false} ariaLabel="Reminder enabled"
              onClick={() => upd(i, { enabled: r.enabled === false })} />
            <button type="button" className="sb-rem-x" onClick={() => onChange(rem.filter((_, j) => j !== i))} aria-label="Remove reminder"><XMarkIcon className="hi" aria-hidden="true" /></button>
          </div>
          <div className="chips">
            {REMINDER_CHANNELS.map(c => <button type="button" key={c}
              className={"sb-rchip" + ((r.channels || []).includes(c) ? " on" : "")} onClick={() => toggleArr(i, "channels", c)}>{c}</button>)}
          </div>
          <div className="chips">
            {REMINDER_RECIPIENTS.map(c => <button type="button" key={c}
              className={"sb-rchip" + ((r.recipients || []).includes(c) ? " on" : "")} onClick={() => toggleArr(i, "recipients", c)}>{c}</button>)}
          </div>
        </div>
      ))}
      {rem.length < MAX_REMINDERS
        ? <button type="button" className="sb-btn ghost compact" onClick={add}>+ Add reminder</button>
        : <div className="sb-sub" style={{margin:0}}>Maximum {MAX_REMINDERS} reminders.</div>}
    </div>
  );
}

/* ---- Reminder redesign (v1.1.2) ------------------------------------
   The task form shows only a concise SUMMARY; the full schedule opens in
   a bottom sheet rendered as an ordered timeline in Winnipeg time. */
const remPhrase = (r) => r.offset===0 ? "On the due date"
  : `${enCount(r.offset,"day")} ${r.when==="after"?"overdue":"before"}`;   // English product copy
const remDate = (postDate, r) => {
  if (!postDate) return null;
  const [y,m,d] = postDate.split("-").map(Number);
  // The reminder fires at 09:00 (Winnipeg) on the offset calendar day. Represent
  // that as a UTC-wall-clock 09:00 instant; formatReminderDateTime renders date +
  // time via Intl (no hard-coded " at 9:00 AM").
  const dt = new Date(Date.UTC(y, m-1, d, 9, 0));
  dt.setUTCDate(dt.getUTCDate() + (r.when==="after" ? r.offset : -r.offset));
  return formatReminderDateTime(dt);
};
const remChrono = (r) => (r.when==="after" ? 1 : -1) * (Number(r.offset)||0);
const sameSchedule = (a, b) => JSON.stringify(a||[]) === JSON.stringify(b||[]);
const CH_LABEL = { "in-app":"In-app", push:"Push", email:"Email" };
const RCP_LABEL = { owner:"Owner", crew:"Crew", lead:"Lead", admins:"Admins" };

function ReminderSummary({ reminders, defaults, postDate, onCustomize }) {
  const rem = reminders || [];
  const enabled = rem.filter(r => r.enabled !== false);
  const isDefault = sameSchedule(rem, defaults);
  const phrases = [...enabled].sort((a,b)=>remChrono(a)-remChrono(b)).map(remPhrase);
  return (
    <div className="sb-remsum">
      <div className="bd">
        <b>{isDefault ? "Using team default" : "Custom schedule"} · {enabled.length} reminder{enabled.length!==1?"s":""}</b>
        <span>{enabled.length ? phrases.join(", ") : "Reminders are off for this content item."}</span>
      </div>
      <button type="button" className="sb-secaction" onClick={onCustomize}>
        <Cog6ToothIcon className="hi hi-sm" aria-hidden="true"/>
        {enabled.length ? "Customize reminders" : "Enable reminders"}</button>
    </div>
  );
}

function ReminderSheet({ reminders, defaults, postDate, onChange, onClose }) {
  const rem = reminders || [];
  const [openId, setOpenId] = useState(null);
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  const upd = (id, patch) => onChange(rem.map(r => r.id===id ? { ...r, ...patch } : r));
  const toggleArr = (id, key, val) => {
    const r = rem.find(x=>x.id===id); const s = new Set(r[key]||[]);
    s.has(val) ? s.delete(val) : s.add(val); upd(id, { [key]: [...s] });
  };
  const add = () => { if (rem.length >= MAX_REMINDERS) return;
    const nr = { id:`r${Date.now()}`, offset:1, when:"before", channels:[...REMINDER_CHANNELS], recipients:["owner"], enabled:true };
    onChange([...rem, nr]); setOpenId(nr.id); };
  const sorted = [...rem].sort((a,b)=>remChrono(a)-remChrono(b));
  const isDefault = sameSchedule(rem, defaults);
  return (
    <Portal>
    <div className="sb-scrim" onClick={onClose}>
      <div className="sb-sheet" onClick={e=>e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Reminder schedule">
        <div className="hd"><b className="sb-serif" style={{fontSize:18}}>Reminders</b>
          <button className="sb-x" onClick={onClose} aria-label="Close reminders"><XMarkIcon className="hi" aria-hidden="true"/></button></div>
        <div className="bd">
          <div className="sb-sub" style={{marginTop:0}}>All reminder times are shown in Winnipeg time.</div>
          {rem.length===0 && <div className="sb-empty compact">
            Reminders are off for this content item. Turn reminders on to notify the assigned team before the due date.</div>}
          <div className="sb-remtl">
            {sorted.map(r => {
              const off = r.enabled===false;
              const invalid = !off && (!(r.channels||[]).length || !(r.recipients||[]).length);
              const expanded = openId===r.id;
              const when = remDate(postDate, r);
              return (
                <div key={r.id} className={"sb-tlrow"+(off?" off":"")}>
                  <span className="tl-dot" aria-hidden="true"/>
                  <div className="tl-main">
                    <button type="button" className="tl-head" onClick={()=>setOpenId(expanded?null:r.id)}
                      aria-expanded={expanded}>
                      <span className="tl-when">
                        <b>{remPhrase(r)}</b>
                        {when && <span className="tl-date">{when}</span>}
                        <span className="tl-meta">
                          {(r.channels||[]).map(c=>CH_LABEL[c]||c).join(" · ") || "No channels"}
                          {" — "}{(r.recipients||[]).map(c=>RCP_LABEL[c]||c).join(" and ") || "no recipients"}
                        </span>
                      </span>
                      <span className={"sb-chev"+(expanded?" open":"")}><ChevronRightIcon className="hi hi-sm" aria-hidden="true"/></span>
                    </button>
                    {invalid && <div className="tl-err" role="alert">Choose at least one channel and one recipient.</div>}
                    {/* Always mounted so it can animate BOTH ways; `inert`
                        keeps the collapsed controls out of the tab order. */}
                    <div className={"tl-advwrap"+(expanded?" open":"")}>
                      <div className="tl-adv" inert={expanded?undefined:""} aria-hidden={!expanded}>
                      <div className="tl-advin">
                        <div className="tl-time">
                          <input type="number" min="0" max="60" value={r.offset} aria-label="Days"
                            onChange={e=>upd(r.id,{offset:Math.max(0,Math.min(60,Number(e.target.value)||0))})}/>
                          <span>day{r.offset===1?"":"s"}</span>
                          <select value={r.when} aria-label="Before or after due date"
                            onChange={e=>upd(r.id,{when:e.target.value})}>
                            <option value="before">before due</option><option value="after">after due</option>
                          </select>
                        </div>
                        {/* Two different questions — they were sharing one
                            "Delivery options" label and reading as one list. */}
                        <div className="tl-lbl">How to notify</div>
                        <div className="chips">
                          {REMINDER_CHANNELS.map(c => <button type="button" key={c}
                            className={"sb-rchip"+((r.channels||[]).includes(c)?" on":"")}
                            aria-pressed={(r.channels||[]).includes(c)}
                            onClick={()=>toggleArr(r.id,"channels",c)}>{CH_LABEL[c]||c}</button>)}
                        </div>
                        <div className="tl-lbl">Who to notify</div>
                        <div className="chips">
                          {REMINDER_RECIPIENTS.map(c => <button type="button" key={c}
                            className={"sb-rchip"+((r.recipients||[]).includes(c)?" on":"")}
                            aria-pressed={(r.recipients||[]).includes(c)}
                            onClick={()=>toggleArr(r.id,"recipients",c)}>{RCP_LABEL[c]||c}</button>)}
                        </div>
                        <button type="button" className="tl-remove" onClick={()=>{ onChange(rem.filter(x=>x.id!==r.id)); setOpenId(null); }}>
                          <XMarkIcon className="hi hi-sm" aria-hidden="true"/> Remove this reminder</button>
                      </div>
                      </div>
                    </div>
                  </div>
                  <Switch on={!off} ariaLabel={`Reminder ${remPhrase(r)} enabled`}
                    onClick={()=>upd(r.id,{enabled:off})} />
                </div>
              );
            })}
          </div>
          {rem.length<MAX_REMINDERS
            ? <button type="button" className="sb-btn ghost compact" onClick={add}><PlusIcon className="hi hi-sm" aria-hidden="true"/> Add reminder</button>
            : <div className="sb-sub">Maximum {MAX_REMINDERS} reminders.</div>}
          <div className="sb-btnrow" style={{marginTop:14}}>
            {!isDefault && <button type="button" className="sb-btn ghost" onClick={()=>onChange([...(defaults||[])])}>Use team default</button>}
            <button type="button" className="sb-btn" onClick={onClose}>Done</button>
          </div>
        </div>
      </div>
    </div>
    </Portal>
  );
}

function TaskEditor({ task, gone = false, prefill, users, allTasks, defaultReminders, onClose, onSave, onAuto }) {
  // Existing task: the baseline is the form's starting values (src/taskEdit.js), kept so a
  // save writes only what changed here and detects what others changed meanwhile.
  const baselineRef = useRef(null);
  const [f, setF] = useState(() => {
    if (task) { baselineRef.current = editorSnapshot(task, { defaultReminders }); return { ...baselineRef.current }; }
    const base = {
      title:"", type:"", location:"", owner:"", ownerSuggested:"",   // #1/#2 — nothing pre-selected
      shootDate:"", postDate:"", status:"Planned", priority:"Medium",
      blockedOn:"", brief:"", relatedEvent:"", link:"", notes:"", support:[], links:{},
      ...(prefill || {}),
    };
    base.notes = "";
    if (!base.reminders || !base.reminders.length)
      base.reminders = (defaultReminders && defaultReminders.length) ? defaultReminders : DEFAULT_REMINDERS;
    return base;
  });
  const set = (k,v)=>setF(p=>({...p,[k]:v}));
  const [attempted, setAttempted] = useState(false);   // #5 — surface validation only after a save attempt
  // #10 — shoot-based types (Reel/Photography) need a shoot date + location;
  // graphics types (Poster) don't, so those inputs clear/disable.
  const isShoot = isShootType(f.type);
  const setType = (t) => setF(p => ({ ...p, type:t,
    ...(isShootType(t) ? {} : { shootDate:"", location:"" }) }));
  const [remOpen, setRemOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [crewWarn, setCrewWarn] = useState(false);
  const [autoFeedback, setAutoFeedback] = useState(null);   // { kind:"err"|"ok"|"info", msg, crew? }
  const [showWhy, setShowWhy] = useState(false);
  const remDefaults = (defaultReminders && defaultReminders.length) ? defaultReminders : DEFAULT_REMINDERS;
  const hasOwner = f.owner && f.owner !== "Pending";
  // #1 — only ASSIGNABLE production people can be chosen as owner (never QA), but
  // keep an already-set owner visible on an existing task so it still displays.
  const ownerOptions = useMemo(() => {
    const avail = users.filter(isAssignable);
    // Keep an already-set owner visible even if not currently assignable — matched by
    // stable UID first, then legacy name (for un-backfilled tasks).
    const cur = f.ownerUid ? users.find(u => u.id === f.ownerUid)
      : (hasOwner ? users.find(u => u.name === f.owner) : null);
    if (cur && !avail.some(u => u.id === cur.id)) return [cur, ...avail];
    return avail;
  }, [users, f.owner, f.ownerUid]);
  // The owner <select> is bound to the UID (its stable selection value). For a legacy
  // task with no ownerUid, fall back to the name-resolved uid so it still displays.
  const ownerSelectVal = f.owner === "Pending" ? "__pending__"
    : (f.ownerUid || (hasOwner ? (users.find(u => u.name === f.owner) || {}).id || "" : ""));
  // #5 — one clear reason the form can't be saved yet (empty when it's valid).
  /* Floors for the native date pickers. Normally today (and, for the post
     date, the shoot date). When editing a task whose date already sits in the
     past, that date becomes the floor instead — otherwise the browser marks
     the saved value invalid and the field can't be reopened. */
  const t0 = todayStr();
  const dateMsg = dateIssues(f, task);
  const minShoot = task?.shootDate && task.shootDate < t0 ? task.shootDate : t0;
  const minPost = (() => {
    const floor = isShoot && f.shootDate && f.shootDate > t0 ? f.shootDate : t0;
    return task?.postDate && task.postDate < floor ? task.postDate : floor;
  })();

  // Who the last recommendation put forward — used to mark those rows, and
  // retired the moment the user edits the team by hand. A recommendation the
  // user has already overruled is stale, and stale advice is worse than none.
  const recommendedNames = useMemo(
    () => new Set(autoFeedback?.kind === "ok" ? (autoFeedback.crew || []).map(c => c.name) : []),
    [autoFeedback]);
  const editCrew = (next) => { set("support", next); setAutoFeedback(null); setShowWhy(false); };

  // Footer read-out of the team as it stands, so nobody commits blind.
  const crewSummary = useMemo(() => {
    const crew = (f.support || []).filter(c => c && c.name && c.name !== "Pending");
    if (!crew.length) return null;
    const strained = crew.filter(c => {
      const p = users.find(u => u.name === c.name);
      const b = p && loadSummary(p, allTasks || []).band.key;
      return b === "busy" || b === "high";
    }).length;
    return { text: `${crew.length} crew selected`, strained };
  }, [f.support, users, allTasks]);
  const validationMsg =
    !f.title.trim() ? "Add a content title."
    : !f.type ? "Select a content type."
    : !f.owner ? "Select an owner."
    : (isShoot && !f.location) ? "Select a location."
    : (isShoot && !f.shootDate) ? "Set a shoot date."
    : !f.postDate ? "Set a post date."
    : dateMsg ? dateMsg
    : (f.link && !isValidUrl(f.link)) ? "The reference link isn't a valid URL."
    : "";
  const valid = !validationMsg;
  // Auto-assign needs the details that make an assignment correct (type, owner,
  // and — for shoot-based content — a location + shoot date), plus a post date.
  // Without them, don't guess (e.g. assume graphics) — tell the user what's missing.
  const autoAssignMsg =
    !f.type ? "Select a content type before auto-assigning."
    : !f.owner ? "Select an owner before auto-assigning."
    : (isShoot && !f.location) ? "Select a location before auto-assigning."
    : (isShoot && !f.shootDate) ? "Set a shoot date before auto-assigning."
    : !f.postDate ? "Set a post date before auto-assigning."
    : "";
  const tryAutoAssign = () => {
    setShowWhy(false);
    if (autoAssignMsg) { setAutoFeedback({ kind: "err", msg: autoAssignMsg }); return; }
    const crew = onAuto(f);
    const current = (f.support || []).filter(c => c && c.name);
    // Re-running on unchanged inputs returns the same team. Say so, and leave
    // the crew untouched — a button that appears to do nothing reads as broken.
    if (crew.length && sameCrew(crew, current)) {
      setAutoFeedback({ kind: "ok", crew,
        msg: "Already the best available crew for this content — nothing to change." });
      return;
    }
    set("support", crew);
    if (crew.length) {
      setAutoFeedback({ kind: "ok", crew, msg: current.length
        ? "Team updated — re-matched on role, availability and upcoming responsibilities."
        : "Recommended based on role, availability and upcoming responsibilities." });
    } else if (current.length) {
      // Never silently wipe a team the user built by hand.
      set("support", current);
      setAutoFeedback({ kind: "info",
        msg: "No better match available right now — keeping your current team." });
    } else {
      // Explain the no-op so it never looks like a silent failure.
      const ownerU = users.find(u => u.name === f.owner);
      const ownerDesigns = !isShoot && ownerU && (ownerU.skills || []).includes("design");
      setAutoFeedback({ kind: "info", msg: ownerDesigns
        ? `${(f.owner || "").split(" ")[0]} can design this — no extra crew needed.`
        : "No available team member matched this content. Add crew manually below." });
    }
  };
  // Clear a blocking error once the missing details are filled in.
  useEffect(() => { if (autoFeedback?.kind === "err" && !autoAssignMsg) setAutoFeedback(null); }, [autoAssignMsg, autoFeedback]);
  // Dirty = the form differs from the snapshot taken on first render. Compared
  // by value, so focus/blur/formatting don't trip it; a successful save closes
  // the editor (unmount) before this could warn.
  const initial = useRef(JSON.stringify(f));
  const savedRef = useRef(false);                     // set true once saved (skips the guard)
  const isDirty = !savedRef.current && JSON.stringify(f) !== initial.current;
  // ONE guard for every way out (✕ / scrim / drag / Cancel / hardware Back):
  // each just navigates; the guard blocks when dirty, confirms, then completes
  // the intended navigation itself (pending-navigation model) — so a confirmed
  // Discard returns in a single action.
  const { leaveGuard } = useUnsavedRouteGuard(isDirty);
  const requestClose = onClose;
  const drag = useSheetDrag(requestClose);
  // Escape closes the editor (an unsaved-changes guard intercepts the resulting
  // navigation). Skipped while a nested overlay is up so Escape closes that first.
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape" && !remOpen && !crewWarn) requestClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [requestClose, remOpen, crewWarn]);
  // Fields someone else changed while this editor was open (save refused; see src/taskEdit.js).
  const [conflicts, setConflicts] = useState(null);
  const doSave = async (withSoloOwner, force = []) => {
    if (gone) return;
    // #2 — with no crew, the owner becomes the sole lead (Lead Designer / Content Lead).
    const payload = withSoloOwner && hasOwner ? { ...f, support: [soloCrewFor(f.type, f.owner)] } : f;
    setSaving(true); setConflicts(null);
    savedRef.current = true;                          // pre-clear so the close nav passes the guard
    try { await onSave(payload, task ? { baseline: baselineRef.current, force } : undefined); }
    catch (e) {
      savedRef.current = false; setSaving(false);     // save failed → re-arm the guard, keep the form
      if (e && e.code === "task-edit/conflict") setConflicts(e.conflicts);
    }
  };
  const keepMine = () => doSave(false, conflicts.map((c) => c.key));
  const useTheirs = (c) => {
    const r = acceptTheirs(f, baselineRef.current, c);
    baselineRef.current = r.baseline; setF(r.form);
    setConflicts((cs) => { const rest = (cs || []).filter((x) => x.key !== c.key); return rest.length ? rest : null; });
  };
  const trySave = () => {
    setAttempted(true);
    if (!valid) return;   // keep the button enabled; the footer shows the reason
    // #2 — no production team → confirm the owner will work alone before saving.
    if ((f.support || []).length === 0 && hasOwner) { setCrewWarn(true); return; }
    doSave(false);
  };
  return (
    <Portal>
    <div className="sb-scrim" onClick={requestClose}>
      <div className="sb-sheet" onClick={e=>e.stopPropagation()} style={drag.sheetStyle} role="dialog" aria-modal="true" aria-label={task?"Edit content":"Plan content"}>
        <div className="sb-grab" {...drag.handleProps}><span/></div>
        <div className="hd"><b className="sb-serif sb-sheettitle">{task?"Edit content":"Plan content"}</b>
          <button className="sb-x" onClick={requestClose} aria-label={task?"Close editor":"Close planner"}>
            <XMarkIcon className="hi" aria-hidden="true" /></button></div>
        <div className="bd sb-bd-sections">
          <div className="sb-sub" style={{marginTop:0}}>Plan a piece of content. The team adds the deliverable links later, when it's ready for QA.</div>
          <section className="sb-sec">
          <div className="sb-shead sb-sechead"><h2><DocumentTextIcon className="hi" aria-hidden="true"/>Content</h2></div>
          <div className="sb-field"><label htmlFor="pc-title">Content title<span className="sb-req" aria-hidden="true">*</span></label>
            <input id="pc-title" name="title" required value={f.title} onChange={e=>set("title",e.target.value)} placeholder="e.g. Sunday welcome reel" /></div>
          <div className="sb-formrow">
            <div className="sb-field"><label htmlFor="pc-type">Type<span className="sb-req" aria-hidden="true">*</span></label>
              <select id="pc-type" name="type" value={f.type} onChange={e=>setType(e.target.value)}>
                <option value="" disabled>Select content type</option>
                {TYPES.map(t=><option key={t}>{t}</option>)}</select></div>
            {/* Location applies to shoot-based content only — revealed when relevant,
                not shown as a permanently-disabled field cluttering the form. */}
            {isShoot && <div className="sb-field"><label htmlFor="pc-location">Location<span className="sb-req" aria-hidden="true">*</span></label>
              <select id="pc-location" name="location" value={f.location} onChange={e=>set("location",e.target.value)}>
                <option value="">Select location</option><option>479</option><option>828</option><option>Both</option></select></div>}
          </div>
          <div className="sb-field"><label htmlFor="pc-owner">Owner: who brings the idea / leads<span className="sb-req" aria-hidden="true">*</span></label>
            <select id="pc-owner" name="owner" value={ownerSelectVal} onChange={e=>{
              const v = e.target.value;
              if (v === "__pending__") { setF(p=>({...p, owner:"Pending", ownerUid:""})); return; }
              const u = users.find(x=>x.id===v);   // select value is the stable UID
              setF(p=>({...p, ownerUid:v, owner:u ? u.name : ""}));
            }}>
              <option value="" disabled>Select owner</option>
              <option value="__pending__">Pending: unassigned</option>
              {ownerOptions.map(u=><option key={u.id} value={u.id}>{u.name}</option>)}</select>
            {f.owner==="Pending" && f.ownerSuggested && (() => {
              const m = matchUser(f.ownerSuggested, users);
              return m
                ? <button type="button" className="link" style={{marginTop:6}}
                    onClick={()=>{ setF(p=>({...p, owner:m.name, ownerUid:m.id, ownerSuggested:""})); }}>
                    <LightBulbIcon className="hi hi-sm" aria-hidden="true"/> From the sheet this was “{f.ownerSuggested}”. Assign {m.name}?</button>
                : <div className="sb-sub" style={{marginTop:6}}>From the sheet: “{f.ownerSuggested}” (no matching account yet)</div>;
            })()}
          </div>
          <div className="sb-field"><label htmlFor="pc-brief">Brief &amp; Notes</label>
            <textarea id="pc-brief" name="brief" rows={4} value={f.brief||""} onChange={e=>set("brief",e.target.value)}
              placeholder="Objectives, key message, references, notes, links, or anything the team should know." /></div>
          <div className="sb-formrow">
            {/* `min` steers the native picker; dateIssues() is the real gate,
                and it never blocks a past date that was already saved. Shoot date
                is shoot-only, so it appears next to Post date only when relevant. */}
            {isShoot && <div className="sb-field"><label htmlFor="pc-shoot">Shoot date<span className="sb-req" aria-hidden="true">*</span></label>
              <input id="pc-shoot" name="shootDate" type="date" value={f.shootDate||""} min={minShoot}
                aria-invalid={!!dateMsg || undefined}
                onChange={e=>set("shootDate",e.target.value)} /></div>}
            <div className="sb-field"><label htmlFor="pc-post">Post date<span className="sb-req" aria-hidden="true">*</span></label>
              <input id="pc-post" name="postDate" type="date" value={f.postDate} min={minPost}
                aria-invalid={!!dateMsg || undefined}
                aria-describedby={dateMsg ? "sb-dateerr" : undefined}
                onChange={e=>set("postDate",e.target.value)} /></div>
          </div>
          {/* `min` is only a hint to the picker — iOS lets you spin past it —
              so the conflict is reported the moment it exists, not at save. */}
          {dateMsg && <div className="sb-fielderr" id="sb-dateerr" role="alert"
            style={{marginTop:-4,marginBottom:13}}>{dateMsg}</div>}
          {/* Advanced/optional inputs are tucked behind a disclosure so the initial
              form is just the essentials. Collapsing never discards entries — the
              values live in form state (`f`), not in the DOM. Priority defaults to
              Medium; the summary reflects a non-default choice so it's not hidden. */}
          <details className="sb-moreblock">
            <summary className="sb-more-summary">
              <span className="sb-more-label">More details</span>
              <span className="sb-more-hint">Priority, related event, reference link</span>
              <ChevronDownIcon className="hi hi-sm sb-more-chev" aria-hidden="true"/>
            </summary>
            <div className="sb-more-body">
              <div className="sb-field" style={{maxWidth:200}}><label htmlFor="pc-priority">Priority</label>
                <select id="pc-priority" name="priority" value={f.priority||"Medium"} onChange={e=>set("priority",e.target.value)}>{PRIORITIES.map(p=><option key={p}>{p}</option>)}</select></div>
              <div className="sb-field"><label htmlFor="pc-event">Related event (optional)</label>
                <input id="pc-event" name="relatedEvent" value={f.relatedEvent} onChange={e=>set("relatedEvent",e.target.value)} placeholder="e.g. Easter Service" /></div>
              <div className="sb-field" style={{marginBottom:0}}><label htmlFor="pc-link">Reference link (optional)</label>
                <UrlInput id="pc-link" value={f.link} ariaLabel="Reference link"
                  placeholder="https://…  (idea / inspiration / reference)"
                  onChange={v=>set("link",v)} /></div>
            </div>
          </details>
          </section>

          <section className="sb-sec">
          <div className="sb-shead sb-sechead"><h2><UserGroupIcon className="hi" aria-hidden="true"/>Production team</h2>
            <button type="button" className="link" onClick={tryAutoAssign}><BoltIcon className="hi hi-sm" aria-hidden="true"/>
              {(f.support||[]).length ? " Recommend again" : " Auto-assign"}</button></div>
          {autoFeedback && (autoFeedback.kind === "err"
            ? <div className="sb-fielderr" role="alert" style={{marginBottom:8}}>{autoFeedback.msg}</div>
            : <div className={"sb-autofb"+(autoFeedback.kind==="ok"?" ok":"")} role="status">
                <span>{autoFeedback.msg}</span>
                {autoFeedback.kind==="ok" && autoFeedback.crew?.length>0 &&
                  <button type="button" className={"sb-whybtn"+(showWhy?" open":"")}
                    aria-expanded={showWhy} onClick={()=>setShowWhy(v=>!v)}>
                    {showWhy ? "Hide explanation" : "Why these people?"}
                    <ChevronDownIcon className="hi sb-whybtn-chev" aria-hidden="true"/></button>}
              </div>)}
          {(f.support||[]).length===0
            ? <div className="sb-crewempty">No one on the production team yet — auto-assign or add someone below.</div>
            : <div className="sb-crewlist">
                {orderedCrew(f.support).map(({s,i}, pos) => (
                  <CrewRow key={(s.name||"pending")+"-"+i} s={s} idx={i} pos={pos} users={users} allTasks={allTasks}
                    showLoc={f.location==="Both"} recommended={recommendedNames.has(s.name)}
                    reason={showWhy && recommendedNames.has(s.name)
                      ? crewReason(s, users, allTasks||[]) : null}
                    onRole={(idx,role)=>editCrew(f.support.map((x,j)=> j===idx ? {...x, role} : x))}
                    onRemove={(idx)=>editCrew(f.support.filter((_,j)=>j!==idx))}
                    onAssignSuggested={(idx,name)=>editCrew(f.support.map((x,j)=> j===idx ? { name, role:x.role, ...(x.loc?{loc:x.loc}:{}) } : x))} />
                ))}
              </div>}
          <AddCrew users={users} allTasks={allTasks} onAdd={(c)=>editCrew([...(f.support||[]),c])} />
          </section>

          <section className="sb-sec">
          <div className="sb-shead sb-sechead"><h2><BellAlertIcon className="hi" aria-hidden="true"/>Notifications</h2></div>
          <div className="sb-field" style={{marginBottom:0}}>
            <ReminderSummary reminders={f.reminders} defaults={remDefaults}
              postDate={f.postDate} onCustomize={()=>setRemOpen(true)} />
          </div>
          </section>
          {remOpen && <ReminderSheet reminders={f.reminders} defaults={remDefaults}
            postDate={f.postDate} onChange={(r)=>set("reminders",r)} onClose={()=>setRemOpen(false)} />}
        </div>
        {/* #7 — sticky footer: an optional validation message (only after a save
            attempt, and only while invalid) above a full-width Save button. */}
        <div className="sb-sheetfoot">
          {/* Reassurance before committing: who is on the hook, and whether any
              of them is already stretched. Silent when there is nothing to warn about. */}
          {crewSummary && <div className="sb-footcrew">
            <span>{crewSummary.text}</span>
            {/* `strained` is a COUNT: `{0 && …}` renders a bare "0" in JSX. */}
            {crewSummary.strained > 0 &&
              <span className="sb-footcrew-warn">{crewSummary.strained} already busy</span>}
          </div>}
          {attempted && validationMsg &&
            <div className="sb-footmsg" role="alert">{validationMsg}</div>}
          {gone && <div className="sb-footmsg" role="alert">This content was moved to Trash or deleted while you were editing. Your changes can't be saved — copy anything you need, then close.</div>}
          {conflicts && conflicts.length > 0 && <div className="sb-footmsg" role="alert">
            <div>Someone else changed {conflicts.map((c) => EDITOR_FIELD_LABELS[c.key] || c.key).join(", ")} while you were editing. Nothing was saved.</div>
            <div style={{display:"flex", flexWrap:"wrap", gap:8, marginTop:6}}>
              {conflicts.map((c) => <button key={c.key} type="button" className="sb-btn ghost compact" disabled={saving} onClick={()=>useTheirs(c)}>
                Use their {(EDITOR_FIELD_LABELS[c.key] || c.key).toLowerCase()}</button>)}
              <button type="button" className="sb-btn compact" disabled={saving} onClick={keepMine}>Keep mine and save</button>
            </div>
          </div>}
          <button className="sb-btn sb-footbtn" disabled={saving || gone || (task && !isDirty)} onClick={trySave}>
            {saving ? "Saving…" : task ? "Save changes" : "Create content"}</button>
        </div>
      </div>
    </div>
    {crewWarn && <ConfirmDialog
      title="No production team assigned"
      body={`${f.owner} will be responsible for ${soloCrewVerb(f.type)} alone.`}
      confirmLabel="Continue" cancelLabel="Go back" tone="warning" danger={false}
      busyLabel="Saving…" onConfirm={()=>doSave(true)} onClose={()=>setCrewWarn(false)} />}
    {leaveGuard}
    </Portal>
  );
}
/* One person on the production team. The PERSON leads, the role is an inline-
   editable chip (no remove-and-re-add to change it), workload is a quiet badge,
   and removing is a small trailing action — never the dominant element. */
function CrewRow({ s, idx, pos = 0, users, allTasks, showLoc, recommended, reason, onRole, onRemove, onAssignSuggested }) {
  const pending = s.name === "Pending";
  const m = pending && s.suggested ? matchUser(s.suggested, users) : null;
  const person = users.find(u => u.name === s.name);
  // Only the ends of the scale earn a coloured chip; everyone gets one short line.
  const sum = person ? loadSummary(person, allTasks || []) : null;
  return (
    <div className="sb-crewrow" style={{ "--i": pos }}>
      <span className="sb-av sb-crew-av" aria-hidden="true">{pending ? "?" : initials(s.name)}</span>
      <div className="sb-crew-main">
        <span className="sb-crew-name">{pending ? pendingCrewLabel(s) : s.name}</span>
        <div className="sb-crew-meta">
          <span className="sb-crew-rolechip">
            <select className="sb-crew-role" value={s.role || "other"}
              aria-label={`Responsibility for ${pending ? "this slot" : s.name}`}
              onChange={(e)=>onRole(idx, e.target.value)}>
              {CREW_ROLES.map(r => <option key={r} value={r}>{roleLabel(r)}</option>)}
            </select>
            <ChevronDownIcon className="hi sb-crew-rolechev" aria-hidden="true"/>
          </span>
          {/* One status at most. When the whole group is system-picked, saying
              "Recommended" on every row is noise — only a notable band earns a chip. */}
          {sum?.notable && <span className={"sb-crew-load tone-"+sum.band.tone}>{sum.band.label}</span>}
          {/* Campus only earns space when the task actually spans both. */}
          {showLoc && s.loc && <span className="sb-crew-loc">{s.loc}</span>}
          {pending && s.suggested && <span className="sb-crew-loc">suggested: {s.suggested}</span>}
        </div>
        {/* The explanation lives with the person it's about, not in a panel
            that lists everybody a second time. */}
        {reason && <span className="sb-crew-why">
          <CheckIcon className="hi hi-sm" aria-hidden="true"/>{reason}</span>}
      </div>
      {m && <button type="button" className="sb-btn ghost compact sb-crew-assign"
        onClick={()=>onAssignSuggested(idx, m.name)}>Assign {m.name.split(" ")[0]}</button>}
      <button type="button" className="sb-crew-x" onClick={()=>onRemove(idx)}
        aria-label={`Remove ${pending ? "this slot" : s.name} from the production team`}>
        <XMarkIcon className="hi hi-sm" aria-hidden="true"/></button>
    </div>
  );
}

/* Guided add flow: one "Add crew member" affordance that reveals person →
   responsibility → confirm, instead of two always-visible dropdowns. */
function AddCrew({ users, allTasks, onAdd }) {
  const assignable = (users || []).filter(isAssignable);   // production members only — never QA, never unavailable
  const [open, setOpen] = useState(false);
  const [uid,setUid] = useState(""); const [r,setR] = useState(""); const [label,setLabel] = useState("");
  const isOther = r === "other";
  // Bind selection to the stable UID (not the display name) so a duplicate name can
  // never pick the wrong person; the uid is written onto the crew entry.
  const picked = assignable.find(u => u.id === uid);
  const n = picked ? picked.name : "";
  const canAdd = !!uid && !!r && (!isOther || label.trim());
  const pickedLoad = useMemo(() => picked ? loadSummary(picked, allTasks || []) : null, [picked, allTasks]);
  const reset = () => { setUid(""); setR(""); setLabel(""); setOpen(false); };
  const add = () => { onAdd(isOther ? { name:n, uid, role:"other", label:label.trim() } : { name:n, uid, role:r }); reset(); };
  if (!open) return (
    <button type="button" className="sb-addcrew-btn" onClick={()=>setOpen(true)}>
      <PlusIcon className="hi hi-sm" aria-hidden="true"/> Add crew member</button>
  );
  return (
    <div className="sb-addcrew-panel">
      <div className="sb-field"><label htmlFor="crew-who">Who's joining?</label>
        <select id="crew-who" value={uid} autoFocus onChange={e=>setUid(e.target.value)}>
          <option value="" disabled>Select team member</option>
          {assignable.map(u=><option key={u.id} value={u.id}>{u.name}</option>)}</select></div>
      {/* Consequence of this choice, stated before it is made — a nudge, not a
          blocking dialog, so adding a busy person stays a one-tap decision. */}
      {pickedLoad && <div className={"sb-crewhint"+(pickedLoad.notable?" notable":"")}>
        {pickedLoad.notable &&
          <span className={"sb-wlbadge tone-"+pickedLoad.band.tone}><i className="sb-wl-dot" aria-hidden="true"/>{pickedLoad.band.label}</span>}
        <span>{picked.name.split(" ")[0]} · {pickedLoad.detail}</span>
      </div>}
      {n && <div className="sb-field" style={{marginTop:10}}><label htmlFor="crew-resp">What's their responsibility?</label>
        <select id="crew-resp" value={r} onChange={e=>setR(e.target.value)}>
          <option value="" disabled>Select responsibility</option>
          {CREW_ROLES.map(x=><option key={x} value={x}>{roleLabel(x)}</option>)}</select></div>}
      {isOther && <input value={label} onChange={e=>setLabel(e.target.value)} className="sb-addcrew-label"
        placeholder="Custom task, e.g. Voiceover, Lighting" />}
      <div className="sb-btnrow" style={{marginTop:12}}>
        <button type="button" className="sb-btn ghost compact" onClick={reset}>Cancel</button>
        <button type="button" className="sb-btn compact" disabled={!canAdd} onClick={add}>Add to team</button>
      </div>
    </div>
  );
}

/* ===================================================================
   USER EDITOR (edit / approve)
   =================================================================== */
export function UserEditor({ user, onClose, onSave, onApprove }) {
  const isPending = user.status === "pending";
  // The form as opened (src/userEdit.js userForm): also the baseline a save is checked against.
  const [baseline] = useState(() => userForm(user));
  // The application round as opened: an approval is only for this round (src/userEdit.js).
  const [openedRound] = useState(() => applicationRoundOf(user));
  const [f, setF] = useState(baseline);
  const [busy, setBusy] = useState(false);           // a save / approval in flight
  const [saveErr, setSaveErr] = useState("");
  const [resetMsg, setResetMsg] = useState("");
  const set = (k,v)=>setF(p=>({...p,[k]:v}));
  const toggleSkill = (s)=>set("skills", f.skills.includes(s)?f.skills.filter(x=>x!==s):[...f.skills,s]);
  const toggleLoc = (l)=>set("location", f.location.includes(l)?f.location.filter(x=>x!==l):[...f.location,l]);
  const toggleDept = (d)=>set("departments", f.departments.includes(d)?f.departments.filter(x=>x!==d):[...f.departments,d]);
  // QA is an EXCLUSIVE, non-production role. Turning it on strips every
  // production attribute (skills, location, production departments, availability,
  // captions, special handling) and pins the department to QA — the invariant is
  // enforced here in the editor, again in payload(), and in firestore.rules.
  const setQa = (on) => setF(p => on
    ? { ...p, qa:true, skills:[], location:[], departments:[QA_DEPARTMENT], available:false,
        captions:false, deprioritize:false, limited:false, manualSchedule:false }
    : { ...p, qa:false, departments: p.departments.filter(d => d !== QA_DEPARTMENT) });
  const qaMode = f.qa;
  // QA users don't need production skills/location; producers still do.
  const valid = f.name.trim() && (qaMode || (f.skills.length && f.location.length));
  const SK = ["shoot","edit","coordinate","design","shadow"];
  const initial = useRef(JSON.stringify(f));
  const isDirty = JSON.stringify(f) !== initial.current;
  const { requestClose, leaveGuard } = useUnsavedGuard(isDirty, onClose);

  // Enforce the QA invariant on the way out, whatever the form state: a reviewer
  // carries no production attributes. (Also enforced in firestore.rules.)
  const payload = () => userPayload(f);
  // One submit at a time; on failure the editor stays open with everything typed and says why.
  const submit = async (fn) => {
    if (busy) return;
    setBusy(true); setSaveErr("");
    try { await fn({ baseline, payload: payload(), expectedRound: isPending ? openedRound : null }); }
    catch (e) { setSaveErr(userSaveErrorText(e)); setBusy(false); }
  };
  const reset = async () => {
    try { await sendPasswordResetEmail(auth, user.email); setResetMsg("Reset email sent to "+user.email); }
    catch { setResetMsg("Couldn't send reset email."); }
  };

  return (
    <Portal>
    <div className="sb-scrim" onClick={requestClose}>
      <div className="sb-sheet" onClick={e=>e.stopPropagation()} role="dialog" aria-modal="true" aria-label={isPending?`Approve ${user.name}`:`Edit ${user.name}`}>
        <div className="hd"><b className="sb-serif" style={{fontSize:18}}>{isPending?"Approve "+user.name:"Edit "+user.name}</b>
          <button className="sb-x" onClick={requestClose} aria-label="Close"><XMarkIcon className="hi" aria-hidden="true" /></button></div>
        <div className="bd">
          {isPending && <div className="sb-banner">Set their skills and location, then approve to let them in.</div>}

          <div className="sb-field"><label htmlFor="ue-name">Name<span className="sb-req" aria-hidden="true">*</span></label>
            <input id="ue-name" autoComplete="name" value={f.name} onChange={e=>set("name",e.target.value)} /></div>
          <div className="sb-field"><label htmlFor="ue-email">Email (login)</label>
            <input id="ue-email" value={user.email} disabled style={{opacity:.7}} /></div>

          <div className="sb-field"><label htmlFor="ue-role">Access level</label>
            <select id="ue-role" value={f.role} onChange={e=>set("role",e.target.value)}>
              <option value="member">Member: can view all tasks</option>
              <option value="admin">Admin: manages the application</option></select>
            {f.role==="admin" && !f.qa && (
              <p className="sb-sub" style={{margin:"6px 0 0"}}>
                Admin governs the system (people, settings, corrections). It does <b>not</b> grant
                content-review authority — add the QA reviewer role below for that.
              </p>
            )}
          </div>

          {/* Admin and QA are SEPARATE capability axes. Admin manages the app; QA
              reviewer grants content-review (Approve / Request changes) authority.
              Selecting Admin alone never implies approval authority. */}
          <div className="sb-field" role="group" aria-labelledby="ue-roles-lbl"><span className="sb-fieldlabel" id="ue-roles-lbl">Roles &amp; permissions</span>
            <Toggle label="QA reviewer: grants content-review authority (Approve / Request changes) — not production crew" v={f.qa} on={()=>setQa(!f.qa)} />
            {!qaMode && <>
              <Toggle label="Department lead: leads their team" v={f.lead} on={()=>set("lead",!f.lead)} />
              <Toggle label="Captions & upload: handles posting after approval" v={f.captions} on={()=>set("captions",!f.captions)} />
            </>}
            <Toggle label="Academy editor: creates and publishes courses, tips & resources and learning paths in Learn" v={f.academyEditor} on={()=>set("academyEditor",!f.academyEditor)} />
          </div>

          {qaMode ? (
            // QA is a reviewer — a distinct discipline. No production skills,
            // location, availability, or staffing controls. Structured callout
            // (icon · title · supporting text) so the role reads at a glance.
            <div className="sb-rolenote" role="note">
              <ClipboardDocumentCheckIcon className="hi sb-rolenote-ic" aria-hidden="true" />
              <div className="sb-rolenote-bd">
                <div className="sb-rolenote-ti">QA Reviewer</div>
                <p className="sb-rolenote-tx">Reviews and approves content before it's published.</p>
                <p className="sb-rolenote-sub">Production skills, location, and availability don't apply.</p>
              </div>
            </div>
          ) : (<>
          <div className="sb-field"><span className="sb-fieldlabel" id="ue-dept-lbl">Departments <span className="sb-optional">(one or more)</span></span>
            <div className="sb-seg" style={{flexWrap:"wrap"}} role="group" aria-labelledby="ue-dept-lbl">
              {DEPARTMENTS.map(d => <button key={d} type="button"
                className={"sb-segbtn"+(f.departments.includes(d)?" on":"")}
                aria-pressed={f.departments.includes(d)} onClick={()=>toggleDept(d)}>{d}</button>)}</div></div>

          <div className="sb-field"><span className="sb-fieldlabel" id="ue-skills-lbl">Skills (what they can do)<span className="sb-req" aria-hidden="true">*</span></span>
            <div className="sb-seg" style={{flexWrap:"wrap"}} role="group" aria-labelledby="ue-skills-lbl">
              {SK.map(s=>(<button key={s} type="button" aria-pressed={f.skills.includes(s)}
                className={"sb-segbtn"+(f.skills.includes(s)?" on":"")}
                onClick={()=>toggleSkill(s)}>{roleLabel(s)}</button>))}</div></div>

          <div className="sb-field"><span className="sb-fieldlabel" id="ue-loc-lbl">Service location<span className="sb-req" aria-hidden="true">*</span></span>
            <div className="sb-seg" role="group" aria-labelledby="ue-loc-lbl">{["479","828"].map(l=>(
              <button key={l} type="button" aria-pressed={f.location.includes(l)}
                className={"sb-segbtn"+(f.location.includes(l)?" on":"")} onClick={()=>toggleLoc(l)}>{l}</button>))}</div></div>

          <div className="sb-field"><span className="sb-fieldlabel">Availability</span>
            <Toggle label="Available for assignment" v={f.available} on={()=>set("available",!f.available)} />
            {!f.available && <div className="sb-sub" style={{marginTop:4}}>Excluded from auto-assignment and can't be manually assigned until turned back on.</div>}
          </div>

          <div className="sb-field"><span className="sb-fieldlabel">Special handling</span>
            <Toggle label="Deprioritize: only assign if no one else free" v={f.deprioritize} on={()=>set("deprioritize",!f.deprioritize)} />
            <Toggle label="Coordinate only: can't shoot/edit after church" v={f.limited} on={()=>set("limited",!f.limited)} />
            <Toggle label="Manual schedule: confirm availability each time" v={f.manualSchedule} on={()=>set("manualSchedule",!f.manualSchedule)} />
          </div>
          </>)}

          {saveErr && <div className="sb-fielderr" role="alert">{saveErr}</div>}
          {isPending
            ? <button className="sb-btn green" disabled={!valid || busy} aria-busy={busy} onClick={()=>submit(onApprove)}>{busy ? "Approving…" : <>Approve &amp; let in</>}</button>
            : <button className="sb-btn" disabled={!valid || busy} aria-busy={busy} onClick={()=>submit(onSave)}>{busy ? "Saving…" : "Save changes"}</button>}

          {!isPending && <>
            <button className="sb-btn ghost" style={{marginTop:9}} onClick={reset}>Send password reset email</button>
            {resetMsg && <div className="sb-sub" style={{marginTop:8,textAlign:"center"}}>{resetMsg}</div>}
          </>}
        </div>
      </div>
    </div>
    {leaveGuard}
    </Portal>
  );
}
/* Toggle / Switch / PasswordField now live in src/controls.jsx (firebase-free,
   named CSS classes, real 44px targets) and are imported + re-exported above. */
