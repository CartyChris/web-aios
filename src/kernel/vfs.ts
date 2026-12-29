"use client";

import { create } from "zustand";
import { nextProvenance, type Provenance } from "@/lib/provenance";
import { persist } from "zustand/middleware";
import { applyWithoutSaving, batchedStorage, flushStorage, reconcileSaves } from "./storage";
import { bus } from "./bus";
import { createVfsSync } from "@/lib/vfs-merge";

/** A single flat, path-addressed store that every app shares. Notes, the IDE,
 *  snippet vault, exported artifacts and agent transcripts all land here, which
 *  is what makes cross-app workflows (write in Chat → open in IDE) possible. */
export interface VNode {
  path: string;
  name: string;
  kind: "file" | "dir";
  mime: string;
  content: string;
  size: number;
  createdAt: number;
  updatedAt: number;
  appId?: string;
  tags?: string[];
  starred?: boolean;
  /** Set when a model wrote it (lib/provenance.ts). */
  provenance?: Provenance;
}

export interface VFSState {
  nodes: Record<string, VNode>;
  write: (path: string, content: string, meta?: Partial<VNode>) => VNode;
  read: (path: string) => VNode | undefined;
  remove: (path: string) => void;
  rename: (from: string, to: string) => boolean;
  list: (dir?: string) => VNode[];
  search: (q: string) => VNode[];
  mkdir: (path: string) => void;
  star: (path: string) => void;
  usage: () => { count: number; bytes: number };
  exportAll: () => string;
  importAll: (json: string) => number;
  clear: () => void;
}

const norm = (p: string) => "/" + p.replace(/^\/+|\/+$/g, "").replace(/\/{2,}/g, "/");
const base = (p: string) => norm(p).split("/").pop() || "/";
const dirOf = (p: string) => {
  const parts = norm(p).split("/");
  parts.pop();
  return parts.join("/") || "/";
};

function guessMime(name: string): string {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  const map: Record<string, string> = {
    md: "text/markdown", txt: "text/plain", json: "application/json",
    html: "text/html", css: "text/css", js: "text/javascript", ts: "text/typescript",
    tsx: "text/typescript", jsx: "text/javascript", py: "text/x-python", sh: "text/x-sh",
    csv: "text/csv", svg: "image/svg+xml", yml: "text/yaml", yaml: "text/yaml",
  };
  return map[ext] ?? "text/plain";
}

const KEY = "webaios.vfs.v1";
type Persisted = Pick<VFSState, "nodes">;

// Other tabs save the same key: every save and every "storage" event merges (lib/vfs-merge.ts).
const tabs = createVfsSync<VNode>({
  read: () => { try { return window.localStorage.getItem(KEY); } catch { return null; } },
  nodes: () => useVFS.getState().nodes,
  apply: (nodes) => applyWithoutSaving(() => useVFS.setState({ nodes })),
  now: () => Date.now(),
});
const saves = batchedStorage<Persisted>();

export const useVFS = create<VFSState>()(
  persist(
    (set, get) => ({
      nodes: {},

      write: (path, content, meta = {}) => {
        const p = norm(path);
        const now = Date.now();
        const prev = get().nodes[p];
        const node: VNode = {
          path: p,
          name: base(p),
          kind: "file",
          mime: meta.mime ?? guessMime(base(p)),
          content,
          size: new Blob([content]).size,
          createdAt: prev?.createdAt ?? now,
          updatedAt: now,
          // The person put these on the file, not the app that is saving it.
          ...(prev?.starred !== undefined && { starred: prev.starred }),
          ...(prev?.tags && { tags: prev.tags }),
          ...meta,
        };
        // A write with no mark on a model-made file is a person editing it.
        const prov = nextProvenance(prev?.provenance, meta.provenance, now);
        if (prov) node.provenance = prov; else delete node.provenance;
        set((s) => ({ nodes: { ...s.nodes, [p]: node } }));
        return node;
      },

      read: (path) => get().nodes[norm(path)],

      remove: (path) =>
        set((s) => {
          const p = norm(path);
          const next = { ...s.nodes };
          // Removing a directory takes its whole subtree with it.
          for (const k of Object.keys(next)) if (k === p || k.startsWith(p + "/")) delete next[k];
          return { nodes: next };
        }),

      rename: (from, to) => {
        const f = norm(from), t = norm(to);
        const s = get();
        if (!s.nodes[f] || s.nodes[t]) return false;
        const node = { ...s.nodes[f], path: t, name: base(t), updatedAt: Date.now() };
        const next = { ...s.nodes };
        delete next[f];
        next[t] = node;
        set({ nodes: next });
        return true;
      },

      list: (dir = "/") => {
        const d = norm(dir);
        return Object.values(get().nodes)
          .filter((n) => dirOf(n.path) === d)
          .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "dir" ? -1 : 1));
      },

      search: (q) => {
        const needle = q.trim().toLowerCase();
        if (!needle) return [];
        return Object.values(get().nodes)
          .filter((n) => n.name.toLowerCase().includes(needle) || n.content.toLowerCase().includes(needle))
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .slice(0, 100);
      },

      mkdir: (path) => {
        const p = norm(path);
        if (get().nodes[p]) return;
        const now = Date.now();
        set((s) => ({
          nodes: { ...s.nodes, [p]: { path: p, name: base(p), kind: "dir", mime: "inode/directory", content: "", size: 0, createdAt: now, updatedAt: now } },
        }));
      },

      star: (path) =>
        set((s) => {
          const p = norm(path);
          const n = s.nodes[p];
          return n ? { nodes: { ...s.nodes, [p]: { ...n, starred: !n.starred } } } : s;
        }),

      usage: () => {
        const nodes = Object.values(get().nodes);
        return { count: nodes.length, bytes: nodes.reduce((a, n) => a + n.size, 0) };
      },

      exportAll: () => JSON.stringify({ __webaios_vfs: 1, nodes: get().nodes }, null, 2),

      importAll: (json) => {
        try {
          const parsed = JSON.parse(json);
          const incoming: Record<string, VNode> = parsed?.nodes ?? parsed;
          if (!incoming || typeof incoming !== "object") return 0;
          const valid = Object.entries(incoming).filter(([, v]) => v && typeof v === "object" && "content" in v);
          set((s) => ({ nodes: { ...s.nodes, ...Object.fromEntries(valid) } }));
          return valid.length;
        } catch {
          return 0;
        }
      },

      clear: () => { tabs.cleared(); set({ nodes: {} }); },
    }),
    // Batched like settings and windows: a plain persist would serialise every file on every write
    // (measured: 50 writes against 2.5 MB of files blocked a phone-sized profile for 0.7 s).
    {
      name: "webaios.vfs.v1", storage: batchedStorage(),
      // Tombstones live in the saved value only; the store holds the files.
      merge: (saved, current) => ({ ...current, nodes: (saved as Persisted | undefined)?.nodes ?? current.nodes }),
    },
  ),
);

if (typeof window !== "undefined") {
  tabs.load();
  useVFS.subscribe((s, prev) => tabs.changed(s.nodes, prev.nodes));
  reconcileSaves(KEY, () => {
    const next = tabs.save();
    return next && { value: { state: next.state, version: 0 }, done: next.done };
  });
  const pull = () => { if (tabs.pull() === "unsaved") void saves.setItem(KEY, { state: { nodes: useVFS.getState().nodes }, version: 0 }); };
  window.addEventListener("storage", (e) => {
    if (e.storageArea !== window.localStorage || (e.key !== KEY && e.key !== null)) return;
    // Removed: a factory reset in another tab, even if something has been saved since.
    if (e.newValue === null) tabs.erase();
    pull();
  });
  // A page back from the back/forward cache or a freeze may have missed events.
  window.addEventListener("pageshow", pull);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") pull(); });
}

/** Did the files reach storage? A write does not throw when storage is full, so anything that
 *  tells the user (or a model) "saved" must ask. Writes what is pending first. */
export const vfsSaved = (): boolean => !flushStorage().includes(KEY);
export const NOT_SAVED = "Storage is full, so this is in memory only and was not saved. Free some space in Settings, Storage, then save again.";
/** A success notice that turns into an error when the files did not reach storage. */
export function notifySaved(notice: { title: string; body?: string; target?: { appId: string; args?: Record<string, unknown> } }) {
  bus.emit("notify", vfsSaved() ? { ...notice, kind: "success" } : { title: "Not saved", body: NOT_SAVED, kind: "error" });
}

/** The provenance mark for a model's write, naming the model currently selected. */
export function aiMark(by: string, model?: string): { provenance: Provenance } {
  return { provenance: { by, model: model ?? readModel(), at: Date.now() } };
}
function readModel(): string | undefined {
  try { return (JSON.parse(localStorage.getItem("webaios.settings.v1") || "{}") as { state?: { ai?: { model?: string } } }).state?.ai?.model; } catch { return undefined; }
}
