"use client";

import { useCallback, useEffect, useRef } from "react";
import { useVFS, aiMark, notifySaved } from "@/kernel/vfs";
import { useWM } from "@/kernel/wm";
import { flushStorage } from "@/kernel/storage";
import { explainVerdict, besidePath, type EditVerdict } from "@/lib/ai-edit";
import { freeName } from "@/lib/import-file";
import { baseName } from "@/lib/vfsops";

/** What Notes and Code Studio share: neither may lose an edit. */

/** Save the pending edit when the editor goes away (a window that is closed, minimized or left on
 *  another desktop is unmounted), when `path` changes, and when the tab is hidden. `save` writes
 *  the draft if it differs. Returns `release`: call it after moving or trashing the open file, or
 *  the save on the way out would write it back to its old path. */
export function useSaveOnLeave(save: () => void, path: string | null): () => void {
  const latest = useRef(save);
  const released = useRef(false);
  // On a change of path React runs the cleanup below before this, so it still saves the old file.
  useEffect(() => { latest.current = save; });
  useEffect(() => {
    released.current = false;
    const leave = () => { if (!released.current) latest.current(); };
    const hide = () => { if (document.visibilityState === "hidden") { leave(); flushStorage(); } };
    const unload = () => { leave(); flushStorage(); };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", unload);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", unload);
      leave();
    };
  }, [path]);
  return useCallback(() => { released.current = true; }, []);
}

/** Keep `win.args.path` on the open file, so the window comes back on it and openFile finds it. */
export function useWindowPath(winId: string, path: string | null) {
  useEffect(() => {
    const wm = useWM.getState();
    const win = wm.windows.find((w) => w.id === winId);
    const was = typeof win?.args?.path === "string" ? win.args.path : null;
    if (!win || was === path) return;
    wm.setArgs(winId, { ...win.args, path: path ?? undefined });
    // A title taken from the file follows it. One the user or the launcher gave stays.
    if (was && path && win.title === baseName(was)) wm.rename(winId, baseName(path));
  }, [winId, path]);
}

export interface HeldEdit { path: string; text: string; why: Exclude<EditVerdict, "apply"> }

/** Write a held AI edit next to its file. Returns the new path. */
export function keepBeside(edit: HeldEdit, appId: string, by: string): string {
  const vfs = useVFS.getState();
  const node = vfs.write(freeName(Object.keys(vfs.nodes), besidePath(edit.path)), edit.text, { appId, ...aiMark(by) });
  notifySaved({ title: `Saved as ${node.name}`, body: explainVerdict(edit.why, baseName(edit.path)), target: { appId, args: { path: node.path } } });
  return node.path;
}

/** An AI edit that was not put into the file, offered as a new one. */
export function HeldEditNote({ edit, onKeep, onDismiss }: { edit: HeldEdit | null; onKeep: (edit: HeldEdit) => void; onDismiss: () => void }) {
  if (!edit) return null;
  return (
    <div role="status" className="os-card mb-2 flex flex-wrap items-center gap-2 !p-2.5 text-[12px]">
      <span className="min-w-40 flex-1 break-words">{explainVerdict(edit.why, baseName(edit.path))}</span>
      <button className="os-btn min-h-[28px] text-[11px] pointer-coarse:min-h-[40px]" onClick={() => onKeep(edit)}>{edit.why === "cut" ? "Save what came as a new file" : "Save the edit as a new file"}</button>
      <button className="os-btn min-h-[28px] text-[11px] pointer-coarse:min-h-[40px]" onClick={onDismiss}>Discard</button>
    </div>
  );
}
