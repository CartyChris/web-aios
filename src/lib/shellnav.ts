/* Moving around the shell without a mouse.
 *
 * Three small pure helpers, written after reading what the launcher and the
 * command palette already did:
 *  - the launcher filtered by "contains" and kept registry order, so typing
 *    "no" and pressing Enter could open whatever happened to come first;
 *  - the launcher grid could only be reached with Tab (one stop per app, 60+),
 *    and Escape did nothing once focus had left the search box;
 *  - snapping a window to a zone was a drag or a key binding, and the palette,
 *    which already lists layouts and scenes, had no entry for it.
 * No DOM, no clock: the shell reads the layout and hands the numbers in. */
import type { ZoneId } from "./zones";

export interface Searchable {
  id: string;
  name: string;
  description: string;
}

/** 0 means "no match". Higher is a better match; the tiers are far apart so a
 *  description hit can never outrank a name hit. */
export function matchScore(app: Searchable, query: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  const name = app.name.toLowerCase();
  if (name === q) return 100;
  if (name.startsWith(q)) return 80;
  if (name.split(/[^a-z0-9]+/).some((w) => w.startsWith(q))) return 60;
  if (name.includes(q)) return 40;
  if (app.id.includes(q)) return 30;
  if (app.description.toLowerCase().includes(q)) return 10;
  return 0;
}

/** The same set the launcher always showed (name, id or description contains
 *  the query), best match first, registry order within a tier. */
export function rankApps<T extends Searchable>(apps: readonly T[], query: string): T[] {
  if (!query.trim()) return [...apps];
  return apps
    .map((app, i) => ({ app, i, s: matchScore(app, query) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.app);
}

export type GridKey = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown" | "Home" | "End";
export const GRID_KEYS: readonly string[] = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"];
export const isGridKey = (key: string): key is GridKey => GRID_KEYS.includes(key);

/** Where focus goes in a grid of `count` cells, `columns` wide, filled row by
 *  row. Returns -1 for "leave the grid upwards" (ArrowUp on the first row).
 *  It does not wrap: a launcher is a page, not a ring. Down from a column the
 *  shorter last row does not have lands on the last cell, as a file manager does. */
export function moveGridIndex(index: number, key: GridKey, columns: number, count: number): number {
  if (count <= 0) return -1;
  const cols = Math.max(1, Math.floor(columns));
  const last = count - 1;
  const at = Math.min(Math.max(index, 0), last);
  switch (key) {
    case "ArrowLeft": return Math.max(0, at - 1);
    case "ArrowRight": return Math.min(last, at + 1);
    case "ArrowUp": return at - cols < 0 ? -1 : at - cols;
    case "ArrowDown": {
      if (at + cols <= last) return at + cols;
      return Math.floor(at / cols) < Math.floor(last / cols) ? last : at;
    }
    case "Home": return 0;
    case "End": return last;
  }
}

/** Words for each snap zone. A Record, so adding a ZoneId without a label is a
 *  compile error rather than a palette entry that says "undefined". */
const SNAP_LABELS: Record<ZoneId, string> = {
  left: "left half",
  right: "right half",
  top: "top half",
  bottom: "bottom half",
  tl: "top left quarter",
  tr: "top right quarter",
  bl: "bottom left quarter",
  br: "bottom right quarter",
  center: "centre",
  max: "fill the screen",
};

export const SNAP_ZONES: ReadonlyArray<{ zone: ZoneId; label: string }> =
  (Object.keys(SNAP_LABELS) as ZoneId[]).map((zone) => ({ zone, label: SNAP_LABELS[zone] }));
