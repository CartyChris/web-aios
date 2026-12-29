"use client";

import { useVFS } from "./vfs";
import { useWM } from "./wm";
import { getApp } from "./registry";
import { bus } from "./bus";
import { appForPath } from "@/lib/office/files";

/** Open a file in the app that reads it: the window already showing it if there is one,
 *  else a new one. Returns the window's id, or null when there is no such file. */
export function openFile(path: string, opts: { appId?: string } = {}): string | null {
  const node = useVFS.getState().read(path);
  if (!node || node.kind !== "file") return null;
  const appId = opts.appId ?? appForPath(node.path) ?? (/\.(md|txt)$/i.test(node.name) ? "notes" : "ide");
  const app = getApp(appId);
  if (!app) return null;
  const wm = useWM.getState();
  const showing = wm.windows.find((w) => w.appId === appId && w.args?.path === node.path);
  let id = showing?.id;
  if (showing) {
    if (!showing.pinned) wm.setWorkspace(showing.workspace);
    wm.restore(showing.id);
  }
  id ??= wm.open(appId, { title: node.name, icon: app.icon, size: app.defaultSize, args: { path: node.path } });
  bus.emit("shell:show-app", { appId });
  return id;
}
