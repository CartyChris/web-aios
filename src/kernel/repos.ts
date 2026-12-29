"use client";

/** Public GitHub projects opened in Code Studio. A project is too big for localStorage, so it is in
 *  a database of its own: the originals, and only what was changed beside them. The open ones are
 *  held in memory, where every window sees the same text. The rules are in lib/repo.ts.
 *
 *  Not in a backup (lib/backup-secrets.ts says why): a changed project offers its patch instead. */

import { create } from "zustand";
import { bus } from "./bus";
import { bridgeFetch, bridgeReady } from "./bridge";
// Guards every write on the page against an erase in another tab.
import "./wipe";
import { readCapped } from "@/lib/read-capped";
import { download } from "@/lib/format";
import { downloadZip } from "@/lib/zip";
import {
  MAX_PROJECT, MAX_PROJECTS, RepoTooBig, assemble, changesOf, isSafePath, leftOutWhy, makePatch, openArchive, parseManifest, parseRepoAddress,
  rawUrl, readTree, repoId, treeUrl, workingFiles, zipUrl, type LeftOut, type OpenedRepo, type RepoAddress, type RepoManifest,
} from "@/lib/repo";

/** A saved project, as a list needs it. */
export interface RepoRow { id: string; manifest: RepoManifest; openedAt: number; changed: number }
/** A loaded one. The maps are replaced, never changed in place. */
export interface LoadedRepo { manifest: RepoManifest; original: ReadonlyMap<string, string>; edits: ReadonlyMap<string, string | null> }
/** How other parts of the desktop reach a project's files. */
export interface RepoFiles {
  list: () => Promise<string[]>;
  read: (path: string) => Promise<string | null>;
  write: (path: string, text: string) => Promise<void>;
  remove: (path: string) => Promise<void>;
}

interface ReposState { rows: RepoRow[] | null; loaded: Record<string, LoadedRepo>; problem: Record<string, string> }
export const useRepos = create<ReposState>()(() => ({ rows: null, loaded: {}, problem: {} }));

/* ── the database ────────────────────────────────────────────────────────── */

type Side = "o" | "w";
type Key = [id: string, side: Side, path: string];
const range = (...from: string[]) => IDBKeyRange.bound(from, [...from, []]);

async function run<T>(mode: IDBTransactionMode, fn: (projects: IDBObjectStore, files: IDBObjectStore, done: (v: T) => void) => void): Promise<T> {
  const db = await new Promise<IDBDatabase>((res, rej) => {
    const r = indexedDB.open("webaios-repos", 1);
    r.onupgradeneeded = () => { r.result.createObjectStore("projects", { keyPath: "id" }); r.result.createObjectStore("files"); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  try {
    return await new Promise<T>((res, rej) => {
      const t = db.transaction(["projects", "files"], mode);
      let out: T;
      t.oncomplete = () => res(out);
      t.onerror = t.onabort = () => rej(t.error ?? new Error("This browser would not save that."));
      fn(t.objectStore("projects"), t.objectStore("files"), (v) => { out = v; });
    });
  } finally { db.close(); }
}

/** Other tabs with the same project open read it again. */
const tabs = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("webaios-repos");
if (tabs) tabs.onmessage = (e: MessageEvent) => {
  const id: unknown = e.data;
  if (typeof id !== "string") return;
  if (useRepos.getState().rows) void listRepos().catch(() => {});
  if (useRepos.getState().loaded[id]) void read(id);
};

export async function listRepos(): Promise<RepoRow[]> {
  const saved = await run<unknown[]>("readonly", (p, _f, done) => { const q = p.getAll() as IDBRequest<unknown[]>; q.onsuccess = () => done(q.result); });
  const rows = saved.flatMap((v): RepoRow[] => {
    const r = v as Partial<RepoRow> | null, manifest = parseManifest(r?.manifest);
    return manifest && typeof r?.id === "string" ? [{ id: r.id, manifest, openedAt: Number(r.openedAt) || 0, changed: Number(r.changed) || 0 }] : [];
  }).sort((a, b) => b.openedAt - a.openedAt);
  useRepos.setState({ rows });
  return rows;
}

/** Read a project into memory. False when it is not here. */
async function read(id: string): Promise<boolean> {
  try {
    type Got = { row?: { manifest?: unknown }; keys: Key[]; texts: unknown[] };
    let got: Got, before: number;
    // Read again if anything was typed meanwhile, or the older text would come back over it.
    do {
      await flushRepos();
      before = stamp;
      got = await run<Got>("readonly", (p, f, done) => {
        const row = p.get(id), keys = f.getAllKeys(range(id)), texts = f.getAll(range(id));
        texts.onsuccess = () => done({ row: row.result as { manifest?: unknown } | undefined, keys: keys.result as unknown as Key[], texts: texts.result as unknown[] });
      });
    } while (before !== stamp);
    const manifest = parseManifest(got.row?.manifest);
    if (!manifest) throw new Error("This project is no longer in this browser. Open it from GitHub again.");
    const original = new Map<string, string>(), edits = new Map<string, string | null>();
    got.keys.forEach(([, side, path], i) => {
      const text = got.texts[i];
      if (side === "o" ? typeof text === "string" : text === null || typeof text === "string") (side === "o" ? original : edits).set(path, text as string);
    });
    // What the database would not take is still newer than what it has.
    const mine = useRepos.getState().loaded[id]?.edits;
    for (const path of waiting.get(id) ?? []) if (mine?.has(path)) edits.set(path, mine.get(path) as string | null); else edits.delete(path);
    useRepos.setState((s) => ({ loaded: { ...s.loaded, [id]: { manifest, original, edits } }, problem: without(s.problem, id) }));
    return true;
  } catch (e) {
    useRepos.setState((s) => ({ loaded: without(s.loaded, id), problem: { ...s.problem, [id]: e instanceof Error ? e.message : "This browser would not read the project." } }));
    return false;
  }
}
function without<T>(all: Record<string, T>, id: string): Record<string, T> { const rest = { ...all }; delete rest[id]; return rest; }

const reading = new Map<string, Promise<boolean>>();
export function loadRepo(id: string): Promise<boolean> {
  if (useRepos.getState().loaded[id]) return Promise.resolve(true);
  const now = reading.get(id) ?? read(id).finally(() => reading.delete(id));
  reading.set(id, now);
  return now;
}

/* ── changing files ──────────────────────────────────────────────────────── */

/** Paths changed in memory and not yet in the database. */
const waiting = new Map<string, Set<string>>();
/** Goes up with every change. */
let stamp = 0;
let timer: ReturnType<typeof setTimeout> | undefined, last: Promise<void> = Promise.resolve(), warned = false;

export function flushRepos(): Promise<void> {
  clearTimeout(timer);
  const batch = [...waiting].flatMap(([id, paths]) => { const r = useRepos.getState().loaded[id]; return r && paths.size ? [{ id, paths: [...paths], edits: r.edits }] : []; });
  waiting.clear();
  if (!batch.length) return last;
  return (last = last.then(async () => {
    try {
      await run<void>("readwrite", (p, f) => {
        for (const { id, paths, edits } of batch) {
          const row = p.get(id) as IDBRequest<RepoRow | undefined>;
          row.onsuccess = () => {
            // Removed in another tab: writing now would leave files that belong to nothing.
            if (!row.result) return;
            for (const path of paths) if (edits.has(path)) f.put(edits.get(path), [id, "w", path]); else f.delete([id, "w", path]);
            const n = f.count(range(id, "w"));
            n.onsuccess = () => p.put({ ...row.result, changed: n.result });
          };
        }
      });
      warned = false;
      for (const { id } of batch) tabs?.postMessage(id);
      await listRepos();
    } catch {
      // Kept for the next try, which the next change makes.
      for (const { id, paths } of batch) waiting.set(id, new Set([...(waiting.get(id) ?? []), ...paths]));
      if (!warned) bus.emit("notify", { title: "Changes not kept", body: "This browser would not save the changes to the project. Use Download patch before you close it.", kind: "warn" });
      warned = true;
    }
  }));
}
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => void flushRepos());
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") void flushRepos(); });
}

const sizeOf = (texts: Iterable<string | null>) => { let n = 0; for (const t of texts) n += t?.length ?? 0; return n; };

/** Set the new text of files; null deletes one, undefined goes back to the original. Throws, in
 *  words for the person, when that cannot be done. */
export function changeRepo(id: string, files: ReadonlyArray<readonly [path: string, text: string | null | undefined]>): void {
  const repo = useRepos.getState().loaded[id];
  if (!repo) throw new Error("This project is not open.");
  const edits = new Map(repo.edits), wait = waiting.get(id) ?? new Set<string>();
  for (const [path, text] of files) {
    if (!isSafePath(path)) throw new Error(`"${path.slice(0, 120)}" cannot be used as a path. Use one inside the project, such as src/new.ts.`);
    const was = repo.original.get(path);
    if (text === undefined || text === was || (text === null && was === undefined)) edits.delete(path); else edits.set(path, text);
  }
  // A name cannot be a file and a folder at once: no patch, zip or disk could hold it.
  const fresh = files.filter(([p]) => edits.get(p) != null && !repo.original.has(p) && !repo.edits.has(p));
  if (fresh.length) {
    const all = workingFiles(repo.original, edits).map(([p]) => p);
    for (const [p] of fresh) if (all.some((x) => x.startsWith(`${p}/`) || p.startsWith(`${x}/`))) throw new Error(`"${p}" cannot be made: a file and a folder would have the same name.`);
  }
  const grows = files.some(([p, t]) => (t?.length ?? 0) > (repo.edits.get(p)?.length ?? 0));
  if (grows && sizeOf(repo.original.values()) + sizeOf(edits.values()) > MAX_PROJECT) throw new Error(`A project can hold ${MAX_PROJECT / 1024 / 1024} MB with its changes, and this one is full. Revert or shorten a file first.`);
  for (const [path] of files) wait.add(path);
  waiting.set(id, wait);
  stamp++;
  useRepos.setState((s) => ({ loaded: { ...s.loaded, [id]: { ...repo, edits } } }));
  clearTimeout(timer);
  timer = setTimeout(() => void flushRepos(), 300);
}

export const readFileOf = (r: LoadedRepo, path: string): string | null => (r.edits.has(path) ? r.edits.get(path) as string | null : r.original.get(path) ?? null);

export function repoFiles(id: string): RepoFiles {
  const repo = async () => {
    await loadRepo(id);
    const r = useRepos.getState().loaded[id];
    if (!r) throw new Error(useRepos.getState().problem[id] ?? "This project is not in this browser.");
    return r;
  };
  const change = async (path: string, text: string | null) => { await repo(); changeRepo(id, [[path, text]]); await flushRepos(); };
  return {
    list: async () => { const r = await repo(); return workingFiles(r.original, r.edits).map(([p]) => p); },
    read: async (path) => readFileOf(await repo(), path),
    write: change,
    remove: (path) => change(path, null),
  };
}

/** Take a project and its changes out of this browser. */
export async function removeRepo(id: string): Promise<void> {
  waiting.delete(id);
  await last;
  await run<void>("readwrite", (p, f) => { p.delete(id); f.delete(range(id)); });
  useRepos.setState((s) => ({ loaded: without(s.loaded, id), problem: without(s.problem, id) }));
  tabs?.postMessage(id);
  await listRepos();
}

/* ── taking changes out ──────────────────────────────────────────────────── */

const fileName = (m: RepoManifest) => m.name.replace(/[^\w.-]/g, "-");

export async function downloadPatch(id: string): Promise<void> {
  await loadRepo(id);
  const r = useRepos.getState().loaded[id];
  if (r) download(`${fileName(r.manifest)}.patch`, makePatch(changesOf(r.original, r.edits)), "text/x-patch");
}

export async function downloadProject(id: string): Promise<void> {
  await loadRepo(id);
  const r = useRepos.getState().loaded[id];
  if (r) await downloadZip(fileName(r.manifest), workingFiles(r.original, r.edits).map(([path, content]) => ({ path: `${fileName(r.manifest)}/${path}`, content })));
}

/* ── opening from GitHub ─────────────────────────────────────────────────── */

/** More than this is not read even through the person's own computer. */
const MAX_ZIP = 60 * 1024 * 1024;
/** One request each, and the web page's own server answers 240 a minute. */
const MAX_FOLDER_FILES = 200;

async function get(url: string): Promise<{ status: number; bytes: Uint8Array; own: string }> {
  let res: Response | null = null, own = false;
  if (bridgeReady()) {
    try {
      res = await bridgeFetch("/proxy", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url }) });
      if (!res.headers.get("x-upstream-status")) res = null;
    } catch { /* the page's own server is next */ }
  }
  if (!res) {
    try { res = await fetch(`/api/proxy?mode=raw&url=${encodeURIComponent(url)}`); } catch { throw new Error("The project could not be fetched. Check your connection, then try again."); }
    // The server's own refusals are JSON, and GitHub's archives and files are never sent as that.
    own = !res.ok && /application\/json/.test(res.headers.get("content-type") ?? "");
  }
  const bytes = await readCapped(res.body, MAX_ZIP);
  if (!bytes) throw new RepoTooBig(`It is over ${MAX_ZIP / 1024 / 1024} MB.`);
  let says = "";
  if (own) try { says = String((JSON.parse(new TextDecoder().decode(bytes)) as { error?: unknown }).error ?? ""); } catch { /* the status says enough */ }
  return { status: res.status, bytes, own: says };
}

async function fetchOk(url: string, a: RepoAddress): Promise<Uint8Array> {
  const { status, bytes, own } = await get(url);
  if (status === 200) return bytes;
  if (status === 413) throw new RepoTooBig("It is over 5 MB as an archive, the most this site can fetch.");
  if (status === 404) throw new Error(`GitHub has no public ${a.gist ? "gist" : "project"} there${a.ref === "HEAD" ? "" : `, or it has no branch called ${a.ref}`}. Private projects cannot be opened.`);
  if (status === 429 || status === 403) throw new Error("GitHub or this site is being asked too often. Wait a few minutes, then try again.");
  throw new Error(own ? `The project could not be fetched: ${own}` : `GitHub answered ${status}. Try again in a moment.`);
}

async function inflate(bytes: Uint8Array, max: number): Promise<Uint8Array> {
  const out = await readCapped(new Blob([bytes.slice().buffer as ArrayBuffer]).stream().pipeThrough(new DecompressionStream("deflate-raw")), max);
  if (!out) throw new Error("The archive is not honest about its sizes, so nothing was opened.");
  return out;
}

/** One folder, file by file: a project's archive cannot be asked for in part. */
async function fetchFolder(a: RepoAddress): Promise<OpenedRepo> {
  let list: unknown;
  try { list = JSON.parse(new TextDecoder().decode(await fetchOk(treeUrl(a), a))); } catch (e) { if (e instanceof SyntaxError) list = null; else throw e; }
  const files = readTree(list, a.folder);
  if (!files) throw new Error("GitHub's list of that folder could not be read. Try again in a moment.");
  const left: LeftOut[] = [], keep = files.filter(({ path, size }) => { const why = leftOutWhy(path, size); if (why) left.push({ path, why }); return !why; });
  if (keep.length > MAX_FOLDER_FILES) throw new RepoTooBig(`That folder has ${keep.length} files, and up to ${MAX_FOLDER_FILES} can be fetched one by one.`);
  const got = new Map<string, Uint8Array>(), next = keep[Symbol.iterator]();
  await Promise.all(Array.from({ length: 6 }, async () => { for (const { path } of next) got.set(path, await fetchOk(rawUrl(a, path), a)); }));
  return assemble(a, keep.map((f): [string, Uint8Array] => [f.path, got.get(f.path) as Uint8Array]), left);
}

async function fetchRepo(a: RepoAddress): Promise<OpenedRepo> {
  try {
    try { return await openArchive(await fetchOk(zipUrl(a), a), a, inflate); }
    catch (e) { if (e instanceof RepoTooBig && a.folder && !a.gist) return await fetchFolder(a); throw e; }
  } catch (e) {
    if (!(e instanceof RepoTooBig)) throw e;
    const folder = a.gist ? "" : ` Try one ${a.folder ? "smaller " : ""}folder of it, with an address such as github.com/${a.owner}/${a.name}/tree/${a.ref === "HEAD" ? "main" : a.ref}/${a.folder || "src"}.`;
    throw new Error(`${a.owner}/${a.name} is too big to open here. ${e.message}${folder}${bridgeReady() ? "" : " With your computer connected in the Bridge app, larger projects can be fetched."}`);
  }
}

/** Open a public project, or the copy of it that is already here. Throws in words for the person. */
export async function openFromGitHub(address: string, branch = ""): Promise<{ id: string; existed: boolean }> {
  const a = parseRepoAddress(address, branch);
  if (!a) throw new Error("That is not a GitHub project. Use owner/name, or the address of a project, a folder in one, or a gist.");
  const id = repoId(a), rows = await listRepos();
  // An earlier failure to read it must not outlive this.
  const opened = async (existed: boolean) => { await listRepos(); useRepos.setState((s) => ({ problem: without(s.problem, id) })); return { id, existed }; };
  if (rows.some((r) => r.id === id)) {
    await run<void>("readwrite", (p) => { const q = p.get(id) as IDBRequest<RepoRow | undefined>; q.onsuccess = () => { if (q.result) p.put({ ...q.result, openedAt: Date.now() }); }; });
    return opened(true);
  }
  if (rows.length >= MAX_PROJECTS) throw new Error(`Up to ${MAX_PROJECTS} projects can be kept here. Remove one from the list first.`);
  const { manifest, texts } = await fetchRepo(a);
  try {
    await run<void>("readwrite", (p, f) => {
      f.delete(range(id));
      for (const [path, text] of texts) f.put(text, [id, "o", path] satisfies Key);
      p.put({ id, manifest, openedAt: Date.now(), changed: 0 } satisfies RepoRow);
    });
  } catch { throw new Error("There is not enough space in this browser for that project. Remove another project, or open one folder of it."); }
  return opened(false);
}

export const repoTitle = (m: RepoManifest): string => `${m.gist ? `gist ${m.name.slice(0, 8)}` : `${m.owner}/${m.name}`}${m.folder ? `/${m.folder}` : ""}`;
