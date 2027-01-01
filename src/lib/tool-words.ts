/* What an agent is doing, in the words of the person watching. PURE. */

const clip = (v: unknown, n = 60) => { const s = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : ""; return s.length > n ? `${s.slice(0, n - 3)}...` : s; };
const about = (v: unknown, lead: string) => (clip(v) ? `${lead}"${clip(v)}"` : "");
const host = (v: unknown) => { try { return new URL(String(v)).hostname.replace(/^www\./, ""); } catch { return clip(v, 40); } };

const WORDS: Record<string, (a: Record<string, unknown>) => string> = {
  read_os: () => "Looking at the desktop",
  list_apps: () => "Looking through the apps",
  list_windows: () => "Looking at the open windows",
  open_app: (a) => `Opening ${clip(a.appId) || "an app"}`,
  focus_window: () => "Going to a window",
  list_files: (a) => `Looking through ${clip(a.path) || "your files"}`,
  read_file: (a) => `Reading ${clip(a.path) || "a file"}`,
  timeline: (a) => `Looking back${about(a.query, " for ")}`,
  search_os: (a) => `Searching your files and apps${about(a.query, " for ")}`,
  web_search: (a) => `Searching the web${about(a.query, " for ")}`,
  web_read: (a) => `Reading ${host(a.url) || "a page"}`,
  web_open: (a) => `Opening ${host(a.url) || "a page"}`,
  list_events: () => "Looking at your calendar",
  list_tasks: () => "Looking at your tasks",
  recall: (a) => `Looking in Memory Vault${about(a.query, " for ")}`,
  day_brief: () => "Looking at your day",
  ui_snapshot: () => "Reading the screen",
  ui_wait: () => "Waiting for the screen",
  ui_window: () => "Going to a window",
  ui_scroll: () => "Scrolling",
};

/** "Reading /notes/plan.md" for a step that only looks; a tool nobody described keeps its name. */
export function toolWords(tool: string, args: Record<string, unknown>): string {
  return WORDS[tool]?.(args) ?? `Running ${tool.replace(/_/g, " ")}`;
}
