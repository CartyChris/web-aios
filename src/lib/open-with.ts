/* Which app opens a file, and in which window.

   A window says which file it shows through args.path, so a file that is already open is brought
   forward instead of being opened a second time.

   PURE. */

import { appForPath } from "./office/files";
import { dataUrlToBytes } from "./data-url";

/** Editors that switch file when their args.path changes. Any other app reads it once, at start. */
export const FOLLOWS_PATH = new Set(["notes", "ide"]);

/** The app for a file, or null when nothing here can open it. */
export function appForFile(path: string, content: string): string | null {
  const office = appForPath(path);
  if (office) return office;
  if (/\.(md|txt)$/i.test(path)) return "notes";
  // A PDF or a zip, kept as a data: URL. A picture can still be read as source.
  const packed = /^\s*data:(?!image\/|text\/)/i.test(content) && dataUrlToBytes(content);
  return packed ? null : "ide";
}

export interface FileWindow { id: string; appId: string; workspace: number; pinned?: boolean; z: number; args?: Record<string, unknown> }

/** The window already showing this file in this app: one on this desktop first, then the front one. */
export function windowForFile<W extends FileWindow>(windows: W[], appId: string, path: string, activeWorkspace: number): W | null {
  const here = (w: W) => Number(Boolean(w.pinned) || w.workspace === activeWorkspace);
  return windows
    .filter((w) => w.appId === appId && w.args?.path === path)
    .sort((a, b) => here(b) - here(a) || b.z - a.z)[0] ?? null;
}
