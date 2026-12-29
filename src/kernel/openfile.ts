"use client";

import { useVFS } from "./vfs";
import { useWM } from "./wm";
import { bus } from "./bus";
import { getApp } from "./registry";
import { appForFile, windowForFile, FOLLOWS_PATH } from "@/lib/open-with";
import { kindAt } from "@/lib/vfsops";

/** Open a folder in Files, or a file: bring forward the window that already shows it, or open one. `appId` overrides
 *  the choice of app. Returns the window's id, or null (and says why) when nothing was opened. */
export function openFile(path: string, { appId }: { appId?: string } = {}): string | null {
  const { nodes, read } = useVFS.getState();
  if (kindAt(nodes, path) === "dir") {
    const files = getApp("files");
    if (!files) return null;
    const winId = useWM.getState().open("files", { title: files.name, icon: files.icon, size: files.defaultSize, args: { path }, forceNew: true });
    bus.emit("shell:show-app", { appId: "files" });
    return winId;
  }
  const node = read(path);
  if (!node || node.kind !== "file") {
    bus.emit("notify", { title: "File not found", body: `${path} has been moved or deleted.`, kind: "warn" });
    return null;
  }
  const id = appId ?? appForFile(node.path, node.content);
  const app = id ? getApp(id) : null;
  if (!app) {
    bus.emit("notify", { title: `No app here can open ${node.name}`, body: "Download it from Files to open it on your computer.", kind: "info" });
    return null;
  }
  const wm = useWM.getState();
  const open = windowForFile(wm.windows, app.id, node.path, wm.activeWorkspace);
  let winId: string;
  if (open) {
    if (!open.pinned && open.workspace !== wm.activeWorkspace) wm.setWorkspace(open.workspace);
    wm.restore(open.id);
    winId = open.id;
  } else {
    // A pinned window is reused by wm.open, which only helps if the app then switches file.
    winId = wm.open(app.id, { title: node.name, icon: app.icon, size: app.defaultSize, args: { path: node.path }, forceNew: !FOLLOWS_PATH.has(app.id) });
    wm.rename(winId, node.name);
  }
  // The phone shell shows its home screen until it is told that an app came forward.
  bus.emit("shell:show-app", { appId: app.id });
  return winId;
}
