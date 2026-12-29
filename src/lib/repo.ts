/* A public GitHub project (or gist) opened in Code Studio: which one an address means, which of
   its files are kept, and how what was changed becomes a patch.

   The archive is a stranger's. Every path is checked before anything is unpacked, only the files
   that will be kept are unpacked at all, and none of them may come out larger than it said.

   PURE: bytes and text in, files and text out. */

import { listZip, type ZipFileInfo } from "./office/zipread";
import { crc32 } from "./zip";
import { diffLines, type DiffOp } from "./textdiff";

const KB = 1024, MB = 1024 * KB;
export const MAX_FILE = 200 * KB;
export const MAX_LOCK_FILE = 100 * KB;
export const MAX_ENTRIES = 5000;
/** Originals and changed copies together. */
export const MAX_PROJECT = 25 * MB;
export const MAX_PROJECTS = 5;

/* ── which project ───────────────────────────────────────────────────────── */

export interface RepoAddress {
  owner: string;
  /** For a gist, its id. */
  name: string;
  /** A branch, tag or commit. "HEAD" is the default branch. */
  ref: string;
  /** Only this folder of it, or "" for all. */
  folder: string;
  gist: boolean;
}

const OWNER = /^[a-z\d](?:[a-z\d-]{0,38})$/i, NAME = /^[\w.-]{1,100}$/, GIST = /^[a-f\d]{20,40}$/i;
const okName = (s: string) => NAME.test(s) && !/^\.+$/.test(s);
/** The names git allows for a branch, near enough. */
const okRef = (s: string) => s.length <= 200 && !/[\s~^:?*[\]\\%#\p{Cc}]|\.\.|\/\/|@\{|^[-/.]|[/.]$|\.lock$/u.test(s);

/** Read "owner/name", a github.com address (with /tree/branch/folder) or a gist address.
 *  `branch` is what was typed beside it, and wins. Null for anything else. */
export function parseRepoAddress(input: string, branch = ""): RepoAddress | null {
  const text = input.trim(), wanted = branch.trim();
  if (wanted && !okRef(wanted)) return null;
  const short = /^([^/\s:]+)\/([^/\s:]+)$/.exec(text);
  const make = (owner: string, rawName: string, tree: string[], gist = false): RepoAddress | null => {
    const name = rawName.replace(/\.git$/, "");
    if (!OWNER.test(owner) || !(gist ? GIST.test(name) : okName(name))) return null;
    // A branch may have a slash in its name, and only what was typed beside it can say so.
    const path = tree.join("/"), named = wanted && (path === wanted || path.startsWith(`${wanted}/`));
    const ref = wanted || tree[0] || "HEAD", folder = named ? path.slice(wanted.length + 1) : tree.slice(1).join("/");
    return okRef(ref) && (!folder || isSafePath(folder)) ? { owner, name, ref, folder, gist } : null;
  };
  if (short && !/^(www\.|gist\.)?github\.com$/i.test(short[1])) return make(short[1], short[2], []);
  let url: URL, parts: string[];
  try {
    url = new URL(/^[a-z][a-z\d+.-]*:/i.test(text) ? text : `https://${text}`);
    parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  } catch { return null; }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port) return null;
  if (/^gist\.github\.com$/i.test(url.hostname)) return parts.length === 2 ? make(parts[0], parts[1], [], true) : parts.length === 1 ? make("gist", parts[0], [], true) : null;
  if (!/^(www\.)?github\.com$/i.test(url.hostname) || parts.length < 2) return null;
  if (parts.length === 2) return make(parts[0], parts[1], []);
  return parts[2] === "tree" && parts.length > 3 ? make(parts[0], parts[1], parts.slice(3)) : null;
}

/** What a project is saved under. GitHub does not tell owners or names apart by their capitals. */
export const repoId = (a: RepoAddress): string =>
  `${a.gist ? "gist:" : ""}${`${a.owner}/${a.name}`.toLowerCase()}@${a.ref}${a.folder ? `:${a.folder}` : ""}`;

const enc = (path: string) => path.split("/").map(encodeURIComponent).join("/");
export const zipUrl = (a: RepoAddress): string => `https://codeload.github.com/${a.gist ? `gist/${a.name}` : `${a.owner}/${a.name}`}/zip/${enc(a.ref)}`;
/** The list of a folder's files, and one of them: for a project whose archive is too big. */
export const treeUrl = (a: RepoAddress): string => `https://api.github.com/repos/${a.owner}/${a.name}/git/trees/${encodeURIComponent(`${a.ref}:${a.folder}`)}?recursive=1`;
export const rawUrl = (a: RepoAddress, path: string): string => `https://raw.githubusercontent.com/${a.owner}/${a.name}/${enc(a.ref)}/${enc(path)}`;

/* ── which files ─────────────────────────────────────────────────────────── */

/** A path that stays inside the project and means the same on every system. */
export function isSafePath(path: string): boolean {
  return path.length <= 500 && !/[\\\p{Cc}]|^[a-z]:/iu.test(path) && path.split("/").every((p) => p !== "" && p !== "." && p !== ".." && p.toLowerCase() !== ".git");
}

const VENDORED = /(^|\/)(node_modules|bower_components|jspm_packages|vendor|third_party|Pods|__pycache__|\.venv|venv|\.next|\.git)\//;
const LOCK = /(^|\/)([^/]*\.lock|[^/]*-lock\.(json|ya?ml)|bun\.lockb?|npm-shrinkwrap\.json|go\.sum)$/i;
const SECRET = /(^|\/)\.env[^/]*$/i;

/** Why a file is left out, by its name and size, or null to keep it. */
export function leftOutWhy(path: string, size: number): string | null {
  if (!isSafePath(path)) return VENDORED.test(path) ? "in a folder of other people's code" : "a name that cannot be used";
  if (VENDORED.test(path)) return "in a folder of other people's code";
  if (SECRET.test(path)) return "may hold keys (.env)";
  if (LOCK.test(path) && size > MAX_LOCK_FILE) return "a lock file over 100 KB";
  if (size > MAX_FILE) return "over 200 KB";
  return null;
}

export interface LeftOut { path: string; why: string }
export const NOT_TEXT = "not text";
/** "12 not text, 3 over 200 KB" */
export function describeLeft(left: readonly LeftOut[]): string {
  const n = new Map<string, number>();
  for (const l of left) n.set(l.why, (n.get(l.why) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1]).map(([why, c]) => `${c} ${why}`).join(", ");
}

/** The text of a file, or null when it is not text. A byte order mark stays, so an unchanged file is unchanged. */
export function decodeText(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); } catch { return null; }
}

export interface RepoFile { path: string; size: number; hash: string }
export interface RepoManifest extends RepoAddress { commit?: string; files: RepoFile[]; left: LeftOut[] }
export interface OpenedRepo { manifest: RepoManifest; texts: Map<string, string> }

/** The archive cannot be taken whole; one folder of the project might be. */
export class RepoTooBig extends Error {}

export function assemble(address: RepoAddress, files: Iterable<[string, Uint8Array]>, left: LeftOut[], commit?: string): OpenedRepo {
  const texts = new Map<string, string>(), kept: RepoFile[] = [];
  let total = 0;
  for (const [path, bytes] of files) {
    const text = decodeText(bytes);
    if (text === null) { left.push({ path, why: NOT_TEXT }); continue; }
    total += bytes.length;
    texts.set(path, text);
    kept.push({ path, size: bytes.length, hash: crc32(bytes).toString(16).padStart(8, "0") });
  }
  if (total > MAX_PROJECT) throw new RepoTooBig(`Its text files are over ${MAX_PROJECT / MB} MB together.`);
  if (!kept.length) throw new Error(address.folder ? `There are no text files in ${address.folder}.` : "There are no text files in this project.");
  kept.sort((a, b) => (a.path < b.path ? -1 : 1));
  return { manifest: { ...address, ...(commit ? { commit } : {}), files: kept, left }, texts };
}

/** GitHub writes the commit into the archive's comment. */
function commitOf(zip: Uint8Array): string | undefined {
  const tail = zip.subarray(-42);
  const text = String.fromCharCode(...tail.subarray(2));
  return tail[0] === 40 && tail[1] === 0 && /^[0-9a-f]{40}$/.test(text) ? text : undefined;
}

/** `max`: stop, and throw, as soon as more than this many bytes come out. */
export type CappedInflate = (bytes: Uint8Array, max: number) => Promise<Uint8Array>;

async function unpack(zip: Uint8Array, f: ZipFileInfo, inflate: CappedInflate): Promise<Uint8Array> {
  const at = f.offset, u16 = (o: number) => zip[o] | (zip[o + 1] << 8);
  if (at + 30 > zip.length || u16(at) !== 0x4b50 || u16(at + 2) !== 0x0403) throw new Error("The archive is damaged.");
  const from = at + 30 + u16(at + 26) + u16(at + 28), data = zip.subarray(from, from + f.csize);
  if (data.length !== f.csize || (f.method !== 0 && f.method !== 8)) throw new Error("The archive is damaged.");
  const out = f.method === 0 ? data : await inflate(data, f.size);
  if (out.length !== f.size) throw new Error(`The archive is not honest about the size of ${f.path.slice(0, 120)}.`);
  return out;
}

/** Open an archive as GitHub makes them, with everything in one folder named after the project. */
export async function openArchive(zip: Uint8Array, address: RepoAddress, inflate: CappedInflate): Promise<OpenedRepo> {
  const all = listZip(zip, { maxEntries: 0xffff });
  // One bad path means that the archive is not what it seems, so nothing of it is used.
  for (const { path } of all) {
    const p = path.replace(/\\/g, "/");
    if (p.startsWith("/") || /^[a-z]:/i.test(p) || p.split("/").includes("..") || p.includes("\0")) throw new Error(`Nothing was opened: "${path.slice(0, 120)}" points outside the project.`);
  }
  const files = all.filter((f) => !f.path.endsWith("/"));
  if (files.length > MAX_ENTRIES) throw new RepoTooBig(`It has ${files.length} files, and up to ${MAX_ENTRIES} can be opened.`);
  const top = files[0]?.path.split("/")[0] ?? "", wrapped = files.every((f) => f.path.startsWith(`${top}/`));
  const left: LeftOut[] = [], keep: Array<[string, ZipFileInfo]> = [];
  let total = 0;
  for (const f of files) {
    const path = wrapped ? f.path.slice(top.length + 1) : f.path;
    if (address.folder && !path.startsWith(`${address.folder}/`)) continue;
    const why = leftOutWhy(path, f.size);
    if (why) { left.push({ path, why }); continue; }
    keep.push([path, f]);
    total += f.size;
  }
  // Judged before anything is unpacked. Pictures and the like still count here, so there is room for them.
  if (total > 4 * MAX_PROJECT) throw new RepoTooBig(`Its files are over ${MAX_PROJECT / MB} MB together.`);
  const got: Array<[string, Uint8Array]> = [];
  for (const [path, f] of keep) got.push([path, await unpack(zip, f, inflate)]);
  return assemble(address, got, left, commitOf(zip));
}

/** GitHub's list of a folder, as paths from the project's top. Null when it cannot be read as one. */
export function readTree(value: unknown, folder: string): Array<{ path: string; size: number }> | null {
  const v = value as { tree?: unknown; truncated?: unknown } | null;
  if (!v || !Array.isArray(v.tree)) return null;
  const files = v.tree.flatMap((x: { path?: unknown; type?: unknown; size?: unknown } | null) =>
    x?.type === "blob" && typeof x.path === "string" && typeof x.size === "number" ? [{ path: `${folder}/${x.path}`, size: x.size }] : []);
  if (v.truncated === true) throw new RepoTooBig("GitHub's list of this folder is too long.");
  return files;
}

/** A saved manifest, or null when it is not one. */
export function parseManifest(v: unknown): RepoManifest | null {
  const m = v as RepoManifest | null;
  if (!m || typeof m !== "object" || ![m.owner, m.name, m.ref, m.folder].every((x) => typeof x === "string") || !Array.isArray(m.files)) return null;
  const files = m.files.filter((f) => f && typeof f.path === "string" && isSafePath(f.path) && Number.isFinite(f.size) && typeof f.hash === "string");
  const left = (Array.isArray(m.left) ? m.left : []).filter((l) => l && typeof l.path === "string" && typeof l.why === "string");
  return { owner: m.owner, name: m.name, ref: m.ref, folder: m.folder, gist: m.gist === true, ...(typeof m.commit === "string" ? { commit: m.commit } : {}), files, left };
}

/* ── what changed ────────────────────────────────────────────────────────── */

export type Texts = ReadonlyMap<string, string>;
/** Only what differs from the original. null: the file was deleted. */
export type Edits = ReadonlyMap<string, string | null>;

/** The project as it is now, in order. */
export function workingFiles(original: Texts, edits: Edits): Array<[path: string, text: string]> {
  const out: Array<[string, string]> = [];
  for (const [p, t] of original) if (!edits.has(p)) out.push([p, t]);
  for (const [p, t] of edits) if (t !== null) out.push([p, t]);
  return out.sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

export interface RepoChange {
  kind: "changed" | "added" | "deleted" | "renamed";
  path: string;
  /** What a renamed file was called. */
  from?: string;
  before: string;
  after: string;
}

/** Lines with their ends, so a last line without one differs from the same line with one. */
const linesOf = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/** How alike two files are, 0 to 1, by the lines they share. */
function alike(a: string, b: string): number {
  if (a === b) return 1;
  const x = linesOf(a), y = linesOf(b), have = new Map<string, number>();
  for (const l of x) have.set(l, (have.get(l) ?? 0) + 1);
  let same = 0;
  for (const l of y) { const n = have.get(l) ?? 0; if (n) { have.set(l, n - 1); same += l.length; } }
  return same / Math.max(a.length, b.length, 1);
}

const MAX_RENAME_PAIRS = 2500;

export function changesOf(original: Texts, edits: Edits): RepoChange[] {
  const out: RepoChange[] = [], gone: Array<[string, string]> = [], made: Array<[string, string]> = [];
  for (const [path, text] of edits) {
    const was = original.get(path);
    if (text === null) { if (was !== undefined) gone.push([path, was]); }
    else if (was === undefined) made.push([path, text]);
    else if (was !== text) out.push({ kind: "changed", path, before: was, after: text });
  }
  // A deleted file and a new one with mostly the same lines are one file under another name.
  const pairs = gone.length * made.length <= MAX_RENAME_PAIRS
    ? gone.flatMap(([from, before]) => made.map(([path, after]) => ({ from, before, path, after, score: before && after ? alike(before, after) : 0 }))).filter((p) => p.score >= 0.5).sort((a, b) => b.score - a.score)
    : [];
  const used = new Set<string>();
  for (const { from, before, path, after } of pairs) {
    if (used.has(`-${from}`) || used.has(`+${path}`)) continue;
    used.add(`-${from}`).add(`+${path}`);
    out.push({ kind: "renamed", path, from, before, after });
  }
  for (const [path, before] of gone) if (!used.has(`-${path}`)) out.push({ kind: "deleted", path, before, after: "" });
  for (const [path, after] of made) if (!used.has(`+${path}`)) out.push({ kind: "added", path, before: "", after });
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

const CONTEXT = 3;

/** The @@ blocks between two texts. Lines are compared with their ends, which lib/textdiff.ts drops. */
function hunks(before: string, after: string): string {
  const a = linesOf(before), b = linesOf(after), ids = new Map<string, number>();
  const key = (lines: string[]) => lines.map((l) => { let n = ids.get(l); if (n === undefined) ids.set(l, n = ids.size); return n; }).join("\n");
  const { ops } = diffLines(key(a), key(b));
  let out = "", i = 0, aAt = 0, bAt = 0;
  const line = (o: DiffOp): string => {
    const text = o.kind === "add" ? b[(o.b as number) - 1] : a[(o.a as number) - 1];
    return `${o.kind === "same" ? " " : o.kind === "add" ? "+" : "-"}${text.endsWith("\n") ? text : `${text}\n\\ No newline at end of file\n`}`;
  };
  const skip = (o: DiffOp) => { if (o.kind !== "add") aAt++; if (o.kind !== "del") bAt++; };
  while (i < ops.length) {
    if (ops[i].kind === "same") { skip(ops[i++]); continue; }
    // From three lines before the change until six unchanged ones in a row, of which three belong.
    let end = i, quiet = 0;
    for (let k = i; k < ops.length && quiet <= 2 * CONTEXT; k++) if (ops[k].kind === "same") quiet++; else { end = k; quiet = 0; }
    const lead = Math.min(CONTEXT, i, aAt, bAt);
    const block = ops.slice(i - lead, Math.min(ops.length, end + 1 + CONTEXT));
    const aLen = block.filter((o) => o.kind !== "add").length, bLen = block.filter((o) => o.kind !== "del").length;
    // An empty side is named by the line before it.
    const span = (at: number, n: number) => { const from = at - lead + (n ? 1 : 0); return n === 1 ? `${from}` : `${from},${n}`; };
    out += `@@ -${span(aAt, aLen)} +${span(bAt, bLen)} @@\n${block.map(line).join("")}`;
    for (const o of block.slice(lead)) skip(o);
    i += block.length - lead;
  }
  return out;
}

/** A path as git writes it: quoted when it has a quote, a backslash or a control character. */
function gitPath(path: string): string {
  if (!/["\\\p{Cc}]/u.test(path)) return path;
  return `"${path.replace(/["\\]/g, "\\$&").replace(/\p{Cc}/gu, (c) => [...new TextEncoder().encode(c)].map((x) => `\\${x.toString(8).padStart(3, "0")}`).join(""))}"`;
}

/** Everything that changed, as one patch for `git apply`. */
export function makePatch(changes: readonly RepoChange[]): string {
  return changes.map((c) => {
    const from = c.from ?? c.path, body = hunks(c.before, c.after);
    // After a name with a space, git ends the line with a tab, so that the name's end is certain.
    const named = (p: string) => `${gitPath(p)}${/ /.test(p) ? "\t" : ""}`;
    return [
      `diff --git ${gitPath(`a/${from}`)} ${gitPath(`b/${c.path}`)}\n`,
      c.kind === "added" ? "new file mode 100644\n" : c.kind === "deleted" ? "deleted file mode 100644\n" : "",
      c.kind === "renamed" ? `similarity index ${Math.floor(alike(c.before, c.after) * 100)}%\nrename from ${gitPath(from)}\nrename to ${gitPath(c.path)}\n` : "",
      body && `--- ${c.kind === "added" ? "/dev/null" : named(`a/${from}`)}\n+++ ${c.kind === "deleted" ? "/dev/null" : named(`b/${c.path}`)}\n`,
      body,
    ].join("");
  }).join("");
}

/** What a text box or a model gives back always has plain line ends. Put back the ones the file
 *  had, so that a Windows file does not come out changed on every line. */
export function keepLineEnds(before: string, edited: string): string {
  if (!before.includes("\r")) return edited;
  const ends = before.match(/\r\n|\r|\n/g) ?? [];
  const crlf = ends.filter((e) => e === "\r\n").length, usual = crlf * 2 >= ends.length ? "\r\n" : "\n";
  const { ops } = diffLines(before, edited), now = ops.filter((o) => o.kind !== "del");
  return now.map((o, i) => o.text + (i === now.length - 1 ? "" : o.kind === "same" && ends[(o.a as number) - 1] || usual)).join("");
}

/** The same for a model's reply, which also loses or gains the last line end. */
export function fitReply(before: string | undefined, reply: string): string {
  const plain = reply.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  if (before === undefined) return `${plain}\n`;
  return keepLineEnds(before, `${plain}${/(?:\r\n|\r|\n)*$/.exec(before)?.[0].replace(/\r\n?/g, "\n") ?? ""}`);
}

/* ── looking around ──────────────────────────────────────────────────────── */

export interface TreeRow { path: string; name: string; depth: number; dir: boolean }

/** The rows of a file tree: folders first, and only what is inside the open ones. */
export function treeRows(paths: readonly string[], open: ReadonlySet<string>): TreeRow[] {
  const kids = new Map<string, Map<string, TreeRow>>([["", new Map()]]);
  for (const path of paths) {
    const parts = path.split("/");
    let up = "";
    parts.forEach((name, depth) => {
      const here = up ? `${up}/${name}` : name, dir = depth < parts.length - 1;
      kids.get(up)?.set(`${dir ? 0 : 1}${name}`, { path: here, name, depth, dir });
      if (dir && !kids.has(here)) kids.set(here, new Map());
      up = here;
    });
  }
  const out: TreeRow[] = [];
  const walk = (dir: string) => {
    for (const [, row] of [...(kids.get(dir) ?? [])].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      out.push(row);
      if (row.dir && open.has(row.path)) walk(row.path);
    }
  };
  walk("");
  return out;
}

/** The folders down to the first place with a choice: every file is inside them, so closed they only hide the files. */
export function onlyWay(paths: readonly string[]): string[] {
  const dirs = (path: string) => path.split("/").slice(0, -1);
  const way = paths.length ? dirs(paths[0]) : [];
  for (const path of paths) {
    const here = dirs(path), fork = way.findIndex((name, i) => name !== here[i]);
    if (fork >= 0) way.length = fork;
  }
  return way.map((_, i) => way.slice(0, i + 1).join("/"));
}

export interface FileHits { path: string; lines: Array<{ n: number; text: string }>; more: number }
export const MAX_HITS = 500;
const MAX_HITS_IN_FILE = 50;

/** Every line with this text in it, file by file. `capped`: there may be more. */
export function searchFiles(files: Iterable<readonly [string, string]>, query: string, matchCase = false): { files: FileHits[]; total: number; capped: boolean } {
  const out: FileHits[] = [], fold = (s: string) => (matchCase ? s : s.toLowerCase()), want = fold(query);
  let total = 0;
  if (!query) return { files: out, total, capped: false };
  for (const [path, text] of files) {
    if (!fold(text).includes(want)) continue;
    const hit: FileHits = { path, lines: [], more: 0 };
    text.split(/\r\n|\r|\n/).forEach((l, i) => {
      if (!fold(l).includes(want)) return;
      if (hit.lines.length >= MAX_HITS_IN_FILE || total >= MAX_HITS) { hit.more++; return; }
      const at = Math.max(0, fold(l).indexOf(want) - 60);
      hit.lines.push({ n: i + 1, text: `${at ? "…" : ""}${l.slice(at, at + 200).trim()}` });
      total++;
    });
    if (hit.lines.length) out.push(hit);
    if (total >= MAX_HITS) return { files: out, total, capped: true };
  }
  return { files: out, total, capped: false };
}
