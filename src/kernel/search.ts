"use client";

/** Search over everything saved in this browser. The words and the ranking are in lib/search-all.ts;
 *  this reads the stores. The index is built on the first search, a little at a time, and lives in
 *  memory only: nothing here is saved or sent. Before each search only what changed is read again.
 *
 *  What is searched is listed below. Settings, keys, tokens and the trash are not on the list. */

import {
  buildIndex, describeHits, officeText, parseQuery, preview, readable, sameDoc, search, updateIndex,
  type SearchDoc, type SearchIndex, type SearchKind, type SearchResult,
} from "@/lib/search-all";
import { missionTitle, missionsFromDraft, readMissions } from "@/lib/atlas-missions";
import { newSweep, sweepText } from "@/lib/backup-secrets";
import { htmlToProse } from "@/lib/html-scan";
import { isTrashed, isUnder } from "@/lib/vfsops";
import { useAlarms } from "./alarms";
import { whenIdle } from "./idle";
import { goTo } from "./jobs";
import { useSettings } from "./settings";
import { useTasks } from "./tasks";
import { useUserApps } from "./userapps";
import { useVFS, type VNode } from "./vfs";
import { useWM } from "./wm";

/** The office suite and the file rules built on it load with the first search, not with the desktop. */
const loadReaders = async () => {
  const [files, doc, openWith] = await Promise.all([import("@/lib/office/files"), import("@/lib/office/doc"), import("@/lib/open-with")]);
  return { ...files, docText: (v: unknown) => doc.docText(files.parseDoc(v)), appForFile: openWith.appForFile };
};
let readers: Awaited<ReturnType<typeof loadReaders>> | null = null;

/* ── what is saved ───────────────────────────────────────────────────────── */

const RUNS = "/harness/runs";
/** Run records are long and written by machines, so they are read once somebody asks for them. */
let withTraces = false;

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const time = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined);
const rows = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x) => typeof x === "object" && x !== null) : []);
const raw = (key: string): string | null => { try { return localStorage.getItem(key); } catch { return null; } };
/** Stores that belong to an app are read from their saved copy, as activity.ts does: the kernel does
 *  not import apps, and a search must not download four of them. */
function saved(key: string): Record<string, unknown> {
  try { return (JSON.parse(raw(key) ?? "null") as { state?: Record<string, unknown> } | null)?.state ?? {}; } catch { return {}; }
}

const fileDocs = new WeakMap<VNode, SearchDoc>();
function fileDoc(n: VNode): SearchDoc {
  const had = fileDocs.get(n);
  if (had) return had;
  const app = readers?.appForFile(n.path, n.content) ?? null, office = readers?.appForPath(n.path);
  const doc: SearchDoc = {
    id: `file:${n.path}`, title: n.name, when: n.updatedAt, where: n.path,
    kind: isUnder(n.path, RUNS) ? "trace" : isUnder(n.path, "/notes") ? "note" : "file",
    text: office && readers ? officeText(office, n.content, readers) : readable(n.content),
    // Files can download what no app here opens.
    open: app ? { appId: app, args: { path: n.path } } : { appId: "files" },
  };
  fileDocs.set(n, doc);
  return doc;
}

interface Source {
  /** Unchanged since the last look when each of these is the same. */
  stamp: () => unknown[];
  docs: () => Iterable<SearchDoc>;
}

const SOURCES: Source[] = [
  {
    stamp: () => [useVFS.getState().nodes, withTraces],
    *docs() {
      for (const n of Object.values(useVFS.getState().nodes)) {
        if (n.kind === "file" && !isTrashed(n.path) && (withTraces || !isUnder(n.path, RUNS))) yield fileDoc(n);
      }
    },
  },
  {
    stamp: () => [useTasks.getState().tasks, useTasks.getState().columns],
    *docs() {
      const { tasks, columns } = useTasks.getState();
      for (const t of tasks) {
        yield {
          id: `task:${t.id}`, kind: "task", title: t.title, when: t.due ?? t.createdAt,
          text: [t.notes, ...(t.checklist ?? []).map((c) => c.text), t.tags.map((x) => `#${x}`).join(" ")].filter(Boolean).join("\n"),
          where: t.archivedAt ? "Archived" : columns.find((c) => c.id === t.column)?.name, open: { appId: "tasks" },
        };
      }
    },
  },
  {
    stamp: () => [useAlarms.getState().events],
    *docs() {
      for (const e of useAlarms.getState().events) yield { id: `event:${e.id}`, kind: "event", title: e.title, text: e.notes ?? "", when: e.start, where: e.repeat === "none" ? undefined : "Repeats", open: { appId: "calendar" } };
    },
  },
  {
    stamp: () => [useUserApps.getState().apps],
    *docs() {
      for (const a of useUserApps.getState().apps) {
        const code = (a.files ?? []).map((f) => `${f.path}\n${readable(f.content)}`);
        yield { id: `app:${a.id}`, kind: "app", title: a.name, text: [a.prompt, htmlToProse(a.html), ...code].filter(Boolean).join("\n\n"), when: a.updatedAt, open: { appId: "studio", args: { runUserApp: a.id } } };
      }
    },
  },
  {
    stamp: () => [raw("webaios.chat.v1")],
    *docs() {
      for (const t of rows(saved("webaios.chat.v1").threads)) {
        const id = str(t.id), title = str(t.title) || "Chat";
        // One item for each message, so that a result is the message and not the whole conversation.
        let first = true;
        for (const u of rows(t.turns)) {
          const text = str(u.content);
          if (!id || !str(u.id) || !text) continue;
          yield { id: `chat:${id}:${str(u.id)}`, kind: "chat", title, text, when: time(u.ts) ?? time(t.updatedAt), where: u.role === "user" ? "You" : "Reply", open: { appId: "chat", args: { thread: id, turn: str(u.id) } }, ...(first ? {} : { quietTitle: true }) };
          first = false;
        }
      }
    },
  },
  {
    stamp: () => [raw("webaios.vault.v1")],
    *docs() {
      for (const m of rows(saved("webaios.vault.v1").memories)) {
        const text = str(m.text), tags = (Array.isArray(m.tags) ? m.tags : []).filter((x) => typeof x === "string");
        if (str(m.id) && text) yield { id: `memory:${str(m.id)}`, kind: "memory", title: text.length > 80 ? `${text.slice(0, 79)}…` : text, text: [text, tags.map((x) => `#${x}`).join(" ")].filter(Boolean).join("\n"), when: time(m.ts), where: str(m.kind) || undefined, open: { appId: "vault" }, quietTitle: true };
      }
    },
  },
  {
    stamp: () => [raw("webaios.atlas.missions.v1"), raw("webaios.atlas.v1")],
    *docs() {
      const key = "webaios.atlas.missions.v1";
      for (const m of raw(key) ? readMissions(saved(key).missions) : missionsFromDraft(raw("webaios.atlas.v1"))) {
        const open = { appId: "atlas", args: { mission: m.id } }, when = m.updatedAt || undefined;
        yield { id: `mission:${m.id}`, kind: "mission", title: missionTitle(m), text: [m.question, m.brief, ...m.claims.map((c) => c.text)].filter(Boolean).join("\n\n"), when, open };
        for (const s of m.sources) yield { id: `mission:${m.id}:${s.id}`, kind: "mission", title: s.title, text: readable(s.text), when: s.fetchedAt || when, where: s.url, open };
      }
    },
  },
  {
    stamp: () => [raw("webaios.browser.v1")],
    *docs() {
      for (const b of rows(saved("webaios.browser.v1").bookmarks)) {
        const url = str(b.url);
        if (/^https?:\/\//i.test(url)) yield { id: `bookmark:${url}`, kind: "bookmark", title: str(b.title) || url, text: url, when: time(b.at), where: url, open: { appId: "browser", args: { url } } };
      }
    },
  },
];

/* ── keeping the index current ───────────────────────────────────────────── */

const index: SearchIndex = buildIndex([]);
const seen = SOURCES.map(() => ({ stamp: null as unknown[] | null, docs: new Map<string, SearchDoc>() }));

/** Work this long, then let the page have a turn. */
const SLICE_MS = 12;
/** Safari has no idle callback, and whenIdle's stand-in there waits 300 ms: far too long between slices. */
const turn = () => new Promise<void>((go) => { if (typeof window.requestIdleCallback === "function") whenIdle(go, 60); else setTimeout(go, 0); });

async function refresh() {
  readers ??= await loadReaders();
  let from = performance.now();
  const rest = async () => { if (performance.now() - from > SLICE_MS) { await turn(); from = performance.now(); } };
  for (const [i, source] of SOURCES.entries()) {
    const was = seen[i], stamp = source.stamp();
    if (was.stamp?.every((x, k) => x === stamp[k])) continue;
    try {
      const now = new Map<string, SearchDoc>();
      for (const doc of source.docs()) {
        const old = was.docs.get(doc.id);
        if (!old || !sameDoc(old, doc)) updateIndex(index, [doc]);
        now.set(doc.id, doc);
        await rest();
      }
      updateIndex(index, [], [...was.docs.keys()].filter((id) => !now.has(id)));
      seen[i] = { stamp, docs: now };
    } catch (e) {
      // One damaged store must not take search away from the rest. It is tried again next time.
      console.error("[search] could not read a store:", e);
    }
  }
}

let running: Promise<void> | null = null;
const current = () => (running ??= refresh().finally(() => { running = null; }));

/** The best matches for a query, from an index that is current as of now. */
export async function searchAll(query: string, opts: { kinds?: readonly SearchKind[]; limit?: number } = {}): Promise<SearchResult> {
  if (!withTraces && (parseQuery(query).kinds.includes("trace") || opts.kinds?.includes("trace"))) {
    withTraces = true;
    // A look that is under way may have passed the files already.
    await running;
  }
  await current();
  return search(index, query, { ...opts, now: Date.now() });
}

/** Calls `fn` when something that is searched may have changed. For stores that belong to an app
 *  that is when another tab saves, or when this one comes back into view. */
export function onSavedChange(fn: () => void): () => void {
  const off = [
    useVFS.subscribe((s, was) => { if (s.nodes !== was.nodes) fn(); }),
    useTasks.subscribe((s, was) => { if (s.tasks !== was.tasks) fn(); }),
    useAlarms.subscribe((s, was) => { if (s.events !== was.events) fn(); }),
    useUserApps.subscribe((s, was) => { if (s.apps !== was.apps) fn(); }),
  ];
  window.addEventListener("storage", fn);
  window.addEventListener("focus", fn);
  return () => { off.forEach((x) => x()); window.removeEventListener("storage", fn); window.removeEventListener("focus", fn); };
}

/* ── for agents ──────────────────────────────────────────────────────────── */

/** The answer to an agent's search, as text: each match with the open_app call that opens it. Keys
 *  that turn up in saved text are blanked, because what an agent reads can leave this device. */
export async function searchOs(query: string, opts: { kinds?: string[]; limit?: number } = {}): Promise<string> {
  const asked = (opts.kinds ?? []).filter((k) => typeof k === "string" && k), kinds = asked.flatMap((k) => parseQuery(`kind:${k}`).kinds);
  if (asked.length && !kinds.length) return `There is no kind called ${asked.join(", ").slice(0, 100)}. Kinds: file, note, chat, task, event, memory, mission, bookmark, app, trace.`;
  const limit = Math.max(1, Math.min(50, Math.floor(Number(opts.limit)) || 10));
  const found = await searchAll(query, { ...(kinds.length ? { kinds } : {}), limit });
  const sweep = newSweep(Object.values(useSettings.getState().ai.keys).filter((k): k is string => typeof k === "string"));
  const hits = found.hits.map((h) => {
    // Before the snippet is cut, or half a key would pass for a word.
    const doc = { ...h.doc, title: sweepText(h.doc.title, sweep), text: sweepText(h.doc.text, sweep) };
    return { ...h, doc, snippet: preview(doc, query, 160) };
  });
  return describeHits({ ...found, hits }, query);
}

/* ── opening a result ────────────────────────────────────────────────────── */

/** Open what was found, in the window that already shows it if there is one. */
export async function openFound(doc: SearchDoc): Promise<void> {
  const { appId, args } = doc.open;
  if (typeof args?.path === "string") { (await import("./openfile")).openFile(args.path, { appId }); return; }
  if (appId === "browser" && typeof args?.url === "string") { (await import("./webtools")).webOpen(args.url, "auto"); return; }
  if (appId === "chat" && typeof args?.thread === "string") {
    // Every Chat window shows the store's active conversation.
    const { useChat } = await import("@/apps/Chat");
    if (useChat.getState().threads.some((t) => t.id === args.thread)) useChat.getState().setActive(args.thread);
  }
  const open = useWM.getState().windows.filter((w) => w.appId === appId && (appId !== "atlas" || w.args?.mission === args?.mission));
  // AI Studio reads which app to run from the arguments it is opened with.
  const win = appId === "studio" ? undefined : open.sort((a, b) => b.z - a.z)[0];
  goTo({ appId, args, windowId: win?.id });
}
