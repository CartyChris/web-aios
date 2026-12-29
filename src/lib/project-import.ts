/* Opening a project the person already has: a .zip, or several files.

   The files come from anywhere, so they are checked before anything is unpacked: a path that
   climbs out of the project, or a size no preview could hold, refuses the whole import and says
   which file it was. Opening most of a project without a word would be worse.

   What is left out is what AI Studio cannot hold (it keeps text) or must not pass on: .env files
   hold keys, and a change made with a model sends it the whole project.

   PURE: bytes in, files out. */
import type { ProjectFile } from "./scaffold";

export const MAX_IMPORT_FILES = 400;
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;
const clean = (path: string) => path.replace(/\\/g, "/");
/** What a Mac adds to every archive. Not the person's files, so not counted. */
const isJunk = (path: string) => /(^|\/)(__MACOSX\/|\.DS_Store$|Thumbs\.db$)/.test(clean(path));
const isSecret = (path: string) => /(^|\/)\.env(\.(?!example$|sample$|template$)[^/]*)?$/.test(path);

/** Why this list of files cannot be opened, or null when it can. */
export function importProblem(entries: ReadonlyArray<{ path: string; size: number }>): string | null {
  const list = entries.filter((e) => !isJunk(e.path) && !/[\\/]$/.test(e.path));
  for (const { path } of list) {
    const p = clean(path);
    if (p.startsWith("/") || /^[a-z]:/i.test(p)) return `Nothing was opened: "${path.slice(0, 120)}" is an absolute path. A project's files must all be inside its own folder.`;
    if (p.split("/").includes("..")) return `Nothing was opened: "${path.slice(0, 120)}" points outside the project. A project's files must all be inside its own folder.`;
    if (!p || p.includes("\0")) return "Nothing was opened: one of the files has a name that cannot be used.";
  }
  const hint = "Leave out folders such as node_modules, .git and dist, then try again.";
  if (!list.length) return "There are no files in there.";
  if (list.length > MAX_IMPORT_FILES) return `This project has ${list.length} files, and AI Studio opens up to ${MAX_IMPORT_FILES}. ${hint}`;
  const total = list.reduce((n, e) => n + e.size, 0);
  if (total > MAX_IMPORT_BYTES) return `This project is ${mb(total)}, and AI Studio opens up to ${mb(MAX_IMPORT_BYTES)}. ${hint}`;
  return null;
}

export interface ImportedProject {
  name: string;
  targetId: string;
  files: ProjectFile[];
  /** Files that were left out: not text, or likely to hold keys. */
  skipped: string[];
}

function textOf(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return null; }
}

/** Files that sit at the top of a project. */
const ROOT_FILE = /^(package\.json|index\.html|tsconfig\.json|project\.godot|requirements\.txt|pyproject\.toml|README(\.\w+)?|\.gitignore)$/i;

/** Turn unpacked files into a project. Call after importProblem has passed. */
export function readImport(source: string, entries: Iterable<[string, Uint8Array]>): ImportedProject {
  const skipped: string[] = [];
  let files: ProjectFile[] = [];
  for (const [raw, bytes] of entries) {
    if (isJunk(raw)) continue;
    const path = clean(raw).split("/").filter((p) => p && p !== ".").join("/");
    const content = isSecret(path) ? null : textOf(bytes);
    if (content === null) skipped.push(path);
    else files.push({ path, content });
  }
  // An archive of a folder, which is what GitHub gives, has everything one level down.
  const top = files[0]?.path.split("/")[0] ?? "";
  if (files.every((f) => f.path.startsWith(`${top}/`)) && files.some((f) => ROOT_FILE.test(f.path.slice(top.length + 1)))) {
    files = files.map((f) => ({ ...f, path: f.path.slice(top.length + 1) }));
  }
  // One page under another name is still the page.
  if (files.length === 1 && /\.html?$/i.test(files[0].path)) files = [{ ...files[0], path: "index.html" }];
  files.sort((a, b) => a.path.localeCompare(b.path));
  const name = source.replace(/\.[^.]*$/, "").replace(/[^\p{L}\p{N}_ -]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 40) || "project";
  return { name, targetId: guessTarget(files), files, skipped };
}

/** Which kind of project this is, from its own files. It decides how the preview runs it. */
export function guessTarget(files: readonly ProjectFile[]): string {
  const has = (re: RegExp) => files.some((f) => re.test(f.path));
  if (has(/(^|\/)project\.godot$/)) return "godot";
  if (has(/\.(uproject|Build\.cs)$/)) return "unreal";
  if (has(/(^|\/)Assets\/.*\.cs$/)) return "unity";
  const pkg = files.filter((f) => /(^|\/)package\.json$/.test(f.path)).sort((a, b) => a.path.length - b.path.length)[0];
  if (pkg) {
    let p: { dependencies?: object; devDependencies?: object; bin?: unknown } | null = null;
    try { p = JSON.parse(pkg.content); } catch { /* judged by its files below */ }
    const uses = (n: string) => n in { ...p?.dependencies, ...p?.devDependencies };
    if (uses("next")) return "next-app";
    if (uses("@react-three/fiber")) return "r3f";
    if (uses("react")) return uses("express") ? "fullstack" : "vite-react";
    if (uses("three")) return "three-scene";
    if (uses("express") && !has(/(^|\/)index\.html$/)) return "node-api";
    if (p?.bin && !has(/(^|\/)index\.html$/)) return "cli";
    return "vite-vanilla";
  }
  if (has(/^index\.html$/)) return files.length === 1 ? "single-html" : "vite-vanilla";
  if (has(/\.[jt]sx$/)) return "vite-react";
  if (has(/\.py$/)) return "python-api";
  return "vite-vanilla";
}
