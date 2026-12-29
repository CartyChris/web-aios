/* What a Browser window keeps across a reload: for each tab its mode and its back/forward list
   (addresses, titles, views), and which tab was open. Never the address box and never anything
   typed into a page.

   What comes back out of storage is untrusted: only http and https addresses with no name or
   password in them become entries again, and every list is capped. PURE: ids and times are passed in. */

import { MAX_TABS, activeTab, currentEntry, type BrowserMode, type BrowserTab, type BrowserView, type TabEntry, type TabsState } from "./browser-tabs";

export interface SavedTab {
  mode: BrowserMode;
  index: number;
  /** No ids here on purpose: two copies of the app merge a list without them whole, not entry by entry. */
  entries: Array<{ url: string; view: BrowserView; title: string }>;
}
export interface SavedWindow { tabs: SavedTab[]; active: number; at: number }
export type SavedWindows = Record<string, SavedWindow>;

/** Pages kept each side of where a tab stands. */
export const SAVED_EACH_SIDE = 12;
export const MAX_SAVED_WINDOWS = 6;
const MAX_URL = 2000;
const MAX_TITLE = 200;
const VIEWS: readonly string[] = ["frame", "web", "reader", "cloud", "computer", "youtube"];

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isView = (v: unknown): v is BrowserView => typeof v === "string" && VIEWS.includes(v);
const whole = (v: unknown): number => (typeof v === "number" && Number.isInteger(v) ? v : 0);

function keepable(url: unknown): url is string {
  if (typeof url !== "string" || url.length > MAX_URL || !/^https?:\/\//i.test(url)) return false;
  try { const u = new URL(url); return !u.username && !u.password; } catch { return false; }
}

/** One tab's list cleaned and cut to size around `index`, or null when no page is left of it. */
function readTab(raw: unknown): SavedTab | null {
  if (!isRecord(raw) || !Array.isArray(raw.entries)) return null;
  const entries: SavedTab["entries"] = [], at = whole(raw.index);
  let index = 0;
  raw.entries.slice(Math.max(0, at - SAVED_EACH_SIDE), Math.max(0, at) + SAVED_EACH_SIDE + 1).forEach((e: unknown, i) => {
    if (!isRecord(e) || !keepable(e.url) || !isView(e.view)) return;
    // The place in the list follows the last good entry at or before it.
    if (i + Math.max(0, at - SAVED_EACH_SIDE) <= at) index = entries.length;
    entries.push({ url: e.url, view: e.view, title: typeof e.title === "string" ? e.title.slice(0, MAX_TITLE) : "" });
  });
  return entries.length ? { mode: isView(raw.mode) ? raw.mode : "auto", index, entries } : null;
}

function readWindow(raw: unknown): SavedWindow | null {
  if (!isRecord(raw) || !Array.isArray(raw.tabs)) return null;
  const tabs: SavedTab[] = [], at = whole(raw.active);
  let active = 0;
  raw.tabs.slice(0, MAX_TABS).forEach((t: unknown, i) => {
    const tab = readTab(t);
    if (!tab) return;
    if (i <= at) active = tabs.length;
    tabs.push(tab);
  });
  return tabs.length ? { tabs, active, at: typeof raw.at === "number" && Number.isFinite(raw.at) ? raw.at : 0 } : null;
}

const newest = (all: Array<[string, SavedWindow]>): SavedWindows =>
  Object.fromEntries(all.sort((a, b) => b[1].at - a[1].at).slice(0, MAX_SAVED_WINDOWS));

/** The saved `windows` field, whatever is in it. */
export function readSavedWindows(raw: unknown): SavedWindows {
  if (!isRecord(raw)) return {};
  return newest(Object.entries(raw).flatMap(([id, w]) => { const ok = readWindow(w); return ok ? [[id, ok] as [string, SavedWindow]] : []; }));
}

/** `windows` with window `id` as it stands now; the same object when nothing worth saving changed. */
export function saveWindow(windows: SavedWindows, id: string, s: TabsState, at: number): SavedWindows {
  const now = readWindow({ tabs: s.tabs, active: s.tabs.indexOf(activeTab(s)), at });
  const was = Object.prototype.hasOwnProperty.call(windows, id) ? windows[id] : undefined;
  if (!now) return was ? dropWindow(windows, id) : windows;
  if (was && was.active === now.active && JSON.stringify(was.tabs) === JSON.stringify(now.tabs)) return windows;
  return newest([...Object.entries(windows).filter(([k]) => k !== id), [id, now]]);
}

export function dropWindow(windows: SavedWindows, id: string): SavedWindows {
  if (!Object.prototype.hasOwnProperty.call(windows, id)) return windows;
  return Object.fromEntries(Object.entries(windows).filter(([k]) => k !== id));
}

/** The tabs of window `id` to start with, or null when none were saved. */
export function restoreTabs(windows: SavedWindows, id: string, newId: () => string): TabsState | null {
  const w = Object.prototype.hasOwnProperty.call(windows, id) ? windows[id] : null;
  if (!w) return null;
  const tabs = w.tabs.map((t): BrowserTab => ({
    id: newId(), mode: t.mode, index: t.index, draft: t.entries[t.index].url,
    entries: t.entries.map((e): TabEntry => ({ url: e.url, view: e.view, confirmed: e.view !== "web", ...(e.title ? { title: e.title } : {}) })),
  }));
  return { tabs, activeId: tabs[w.active].id };
}

/** What to do when a restored tab is first looked at: load its page, or nothing. A cloud browser costs
 *  credits by the minute, so only a press on Reconnect starts one again. */
export function wakePage(t: BrowserTab): TabEntry | null {
  const e = currentEntry(t);
  return e && e.view !== "cloud" ? e : null;
}
