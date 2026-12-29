/* One run of folder sync: the file traffic around sync-plan.ts.

   The rule is that a run never damages a file. Hashes are of the bytes a file stands for, which
   for a picture kept here as a data: URL are the picture's own bytes. What arrives is kept only
   if hashing it gives what the listing said, and a listing that was cut short stops the run
   before anything is written, because a file missing from it would look deleted.

   The bridge and the files here are injected, so tests run this against the real daemon. */

import { planSync, type BaseEntry, type SideFile } from "./sync-plan";
import { bytesToDataUrl } from "./data-url";
import { decodeText, fileContent, MAX_BINARY } from "./import-file";

export interface SyncDeps {
  fetch: (path: string, init?: RequestInit) => Promise<Response>;
  /** The files here, by path relative to the synced folder. */
  local: Record<string, string>;
  /** What a file holds right now; it may have been edited since `local` was taken. */
  read: (path: string) => string | undefined;
  write: (path: string, content: string, mime?: string) => void;
  /** One line per file, kept by the caller so a run that fails half way still shows what it did. */
  log: (line: string) => void;
}
export interface SyncRun { base: Record<string, BaseEntry>; changed: number; inSync: number }
/** Stopped before anything was written. The message is the whole explanation. */
export class SyncStop extends Error {}

interface Tree { entries?: Array<{ path: string; dir: boolean; size?: number; sha?: string }>; truncated?: boolean; cut?: string; binary?: boolean; error?: string }

const utf8 = (s: string) => new TextEncoder().encode(s);
const bytesOf = (path: string, content: string) => { const c = fileContent(path, content); return typeof c === "string" ? utf8(c) : c; };
async function sha32(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

/** Bytes as this desktop keeps them: text as text, anything else as a data: URL. */
export function keepAs(path: string, bytes: Uint8Array): string {
  let text: string | null = null;
  try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); } catch { /* not text */ }
  const url = bytesToDataUrl(path, bytes);
  // Some names are always text here (fileContent), and some binaries happen to be valid UTF-8.
  return text !== null && (decodeText(bytes) !== null || fileContent(path, url) === url) ? text : url;
}

/** Why this listing cannot be trusted to be whole, or null. Bridges before 2.2 cut a deep folder
 *  without saying so, but still name the first folder they did not open. */
export function listingCut(tree: Tree): string | null {
  if (tree.cut === "depth" || (tree.entries ?? []).some((e) => e.dir && e.path.split("/").length > 12)) return "the folder on your computer is more than 12 folders deep, which is the limit";
  return tree.truncated ? "the folder on your computer holds more than 5,000 files and folders, which is the limit" : null;
}

export async function syncFolder(deps: SyncDeps, remote: string, base: Record<string, BaseEntry>): Promise<SyncRun> {
  const dir = `sync/${remote}`;
  const call = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const r = await deps.fetch(path, init);
    const j = (await r.json().catch(() => ({}))) as T & { error?: string };
    if (!r.ok) throw new Error(j.error ?? `${path.split("?")[0]} ${r.status}`);
    return j;
  };

  const tree = await call<Tree>(`/tree?path=${encodeURIComponent(dir)}`);
  const cut = listingCut(tree);
  if (cut) throw new SyncStop(`Stopped: ${cut}. Nothing was changed on either side. Sync a smaller folder, or move folders like node_modules out of it.`);

  const listed = new Map((tree.entries ?? []).filter((e) => !e.dir).map((e) => [e.path, e]));
  const local = await Promise.all(Object.entries(deps.local).map(async ([path, content]) => {
    const bytes = bytesOf(path, content);
    return { path, bytes, binary: typeof fileContent(path, content) !== "string", sha: await sha32(bytes) };
  }));
  const here = new Map(local.map((f) => [f.path, f]));
  // A bridge before 2.2 carries text only: binary files stay out of the plan and keep their history.
  const waiting = new Set(tree.binary ? [] : local.filter((f) => f.binary).map((f) => f.path));
  const side = (files: Iterable<SideFile>) => [...files].filter((f) => !waiting.has(f.path));
  const plan = planSync(side(local), side(listed.values()), base);
  const next = plan.nextBase;
  const undo = (path: string) => { if (base[path]) next[path] = base[path]; else delete next[path]; };
  for (const path of waiting) undo(path);

  let changed = 0;
  const skip = (path: string, why: string) => { undo(path); deps.log(`skipped   ${path}  (${why})`); };

  /** The computer's bytes, or null (and reported) when they are not what the listing promised. */
  const fetchBytes = async (path: string): Promise<Uint8Array | null> => {
    const j = await call<{ content?: string; encoding?: string }>(`/read?binary=1&path=${encodeURIComponent(`${dir}/${path}`)}`);
    const bytes = j.encoding === "base64" ? Uint8Array.from(atob(j.content ?? ""), (c) => c.charCodeAt(0)) : utf8(j.content ?? "");
    if ((await sha32(bytes)) === listed.get(path)?.sha) return bytes;
    if (tree.binary) skip(path, "it changed while it was being read");
    else { undo(path); waiting.add(path); }
    return null;
  };
  const pull = async (path: string, to: string, bytes: Uint8Array): Promise<boolean> => {
    const content = keepAs(to, bytes);
    const packed = typeof fileContent(to, content) !== "string";
    if (packed && bytes.length > MAX_BINARY) { skip(path, "over the 1.5 MB limit for pictures and other binary files here"); return false; }
    if ((await sha32(bytesOf(to, content))) !== listed.get(path)?.sha) { skip(path, "not plain UTF-8 text, so it cannot be kept here unchanged"); return false; }
    if (deps.read(to) !== deps.local[to]) { skip(path, "it was edited here during the sync"); return false; }
    deps.write(to, content, packed ? /^data:([^;,]+)/.exec(content)?.[1] : undefined);
    return true;
  };
  const push = async (path: string) => {
    const f = here.get(path)!;
    const body = f.binary ? { content: bytesToDataUrl(path, f.bytes).split(",")[1], encoding: "base64" } : { content: deps.local[path] };
    await call("/write", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: `${dir}/${path}`, ...body }) });
  };

  for (const a of plan.actions) {
    const { path } = a;
    if (a.kind === "too-large") { deps.log(`skipped   ${path}  (${listed.get(path)?.size === undefined ? "a link, not a file" : "over 5 MB"})`); continue; }
    const text = deps.local[path];
    // Before 2.2 a picture arrived here as text with its bytes replaced by U+FFFD. That copy
    // looks "changed here", and sending it would destroy the original: fetch the file again.
    const theirs = a.kind !== "push" || (listed.has(path) && text.includes("\uFFFD")) ? await fetchBytes(path) : undefined;
    if (theirs === null) continue;
    const damaged = theirs && a.kind !== "pull" && new TextDecoder("utf-8", { ignoreBOM: true }).decode(theirs) === text;
    if (a.kind === "pull" || damaged) {
      if (!(await pull(path, path, theirs!))) continue;
      const sha = listed.get(path)!.sha!;
      next[path] = { l: sha, r: sha };
      deps.log(`received  ${path}`);
    } else if (a.kind === "conflict") {
      if (!(await pull(path, a.copyPath!, theirs!))) continue;
      await push(path);
      deps.log(`both kept ${path}  (computer's copy: ${a.copyPath})`);
    } else {
      await push(path);
      deps.log(`sent      ${path}`);
    }
    changed++;
  }
  if (waiting.size) deps.log(`${waiting.size} ${waiting.size === 1 ? "picture, PDF or other binary file needs" : "pictures, PDFs and other binary files need"} Bridge 2.2 to sync. Download it on the Daemon tab, then start it again.`);
  return { base: next, changed, inSync: plan.inSync };
}
