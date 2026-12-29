/* What the command palette finds, and in which order.

   PURE: files and commands arrive as plain records. */

import { NATIVE_EXT, extOf } from "./office/files";
import { isTrashed } from "./vfsops";

export interface SearchFile { path: string; name: string; kind: "file" | "dir"; content: string; updatedAt: number }
/** `line` is set when the match is in the text and not in the name. */
export interface FileHit { path: string; name: string; line?: string }

const NATIVE = new Set<string>(Object.values(NATIVE_EXT));

/** The first line holding `needle`, cut to a stretch around it that fits one row. */
function lineWith(text: string, needle: string): string | null {
  const at = text.toLowerCase().indexOf(needle);
  if (at === -1) return null;
  const start = text.lastIndexOf("\n", at) + 1;
  const end = text.indexOf("\n", at);
  const from = Math.max(start, at - 30);
  const line = text.slice(from, Math.min(end === -1 ? text.length : end, at + needle.length + 90)).trim();
  return from > start ? `...${line}` : line;
}

function matchIn(f: SearchFile, needle: string): string | null {
  // An image stored as a data URL is letters by chance, not text.
  if (f.content.startsWith("data:")) return null;
  if (!NATIVE.has(extOf(f.path))) return lineWith(f.content, needle);
  // Office files are JSON: look in what was written, not in the field names.
  if (!f.content.toLowerCase().includes(needle)) return null;
  const texts: string[] = [];
  try {
    JSON.parse(f.content, (_key, v: unknown) => { if (typeof v === "string") texts.push(v); return v; });
  } catch { return null; }
  return lineWith(texts.join("\n"), needle);
}

/** Files whose name matches, then files whose text does; newest first, `each` of either.
 *  Folders and the trash are left out. `contents` false looks at names only: the palette
 *  finds text through lib/search-all.ts. */
export function findFiles(files: SearchFile[], q: string, each = 8, contents = true): FileHit[] {
  const needle = q.trim().toLowerCase();
  if (!needle) return [];
  const names: FileHit[] = [], inside: FileHit[] = [];
  const live = files.filter((f) => f.kind === "file" && !isTrashed(f.path)).sort((a, b) => b.updatedAt - a.updatedAt);
  for (const f of live) {
    if (names.length >= each && (!contents || inside.length >= each)) break;
    if (f.name.toLowerCase().includes(needle)) {
      if (names.length < each) names.push({ path: f.path, name: f.name });
    } else if (contents && inside.length < each) {
      const line = matchIn(f, needle);
      if (line !== null) inside.push({ path: f.path, name: f.name, line });
    }
  }
  return [...names, ...inside];
}

export interface Rankable { label: string; hint?: string; /** The match is in this, not in the label. */ line?: unknown }

/** The part of a label that names the thing: "Open Chat" is found as "Chat". */
const nameOf = (label: string) => label.replace(/^(?:open|go to|start|theme:|wallpaper:|scene:|layout:) (?=\S)/, "");
const wordsOf = (text: string) => text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** How a command matches, best first: 6 the name itself, 5 its beginning, 4 words in it, 3 the first
 *  letters of its words, 2 letters in a row anywhere in it, 1 words in the hint. 0 is only scattered
 *  letters, or nothing at all. */
function tier(c: Rankable, needle: string): number {
  const label = c.label.toLowerCase(), name = nameOf(label), asked = wordsOf(needle);
  const starts = (text: string) => { const words = wordsOf(text); return asked.length > 0 && asked.every((a) => words.some((w) => w.startsWith(a))); };
  if (name === needle || label === needle) return 6;
  if (name.startsWith(needle) || label.startsWith(needle)) return 5;
  if (starts(label)) return 4;
  let k = 0;
  for (const w of wordsOf(name)) if (w[0] === needle[k]) k++;
  if (k >= needle.length) return 3;
  if (label.includes(needle)) return 2;
  return c.hint && starts(c.hint.toLowerCase()) ? 1 : 0;
}

/** Only has the letters somewhere, in order ("dkl" for "Dock position: left"), which a longer word
 *  can do by chance. */
export const isLoose = (c: Rankable, q: string): boolean => c.line === undefined && tier(c, q.trim().toLowerCase()) === 0;

/** Labels that really hold what was typed, best first, then every match found inside something saved
 *  (those have nothing in their label to score), then the loose ones. */
export function rankCommands<T extends Rankable>(commands: T[], q: string, limit = 60): T[] {
  const needle = q.trim().toLowerCase();
  if (!needle) return commands.slice(0, limit);
  const inside = commands.filter((c) => c.line !== undefined);
  const named = commands
    .filter((c) => c.line === undefined)
    .map((c) => ({ c, t: tier(c, needle), s: score(c.label.toLowerCase(), needle) + (c.hint ? score(c.hint.toLowerCase(), needle) * 0.3 : 0) }))
    .filter((x) => x.t > 0 || x.s > 0)
    .sort((a, b) => b.t - a.t || b.s - a.s);
  const close = named.filter((x) => x.t > 0).map((x) => x.c), loose = named.filter((x) => x.t === 0).map((x) => x.c);
  return [...close.slice(0, Math.max(0, limit - inside.length)), ...inside, ...loose].slice(0, limit);
}

/** Subsequence score: every needle char must appear in order. Consecutive and
 *  word-start matches score higher, so short acronyms beat scattered letters. */
function score(hay: string, needle: string): number {
  let hi = 0;
  let total = 0;
  let streak = 0;
  for (const ch of needle) {
    const idx = hay.indexOf(ch, hi);
    if (idx === -1) return 0;
    const atWordStart = idx === 0 || hay[idx - 1] === " " || hay[idx - 1] === ":";
    streak = idx === hi ? streak + 1 : 0;
    total += 1 + streak * 2 + (atWordStart ? 3 : 0);
    hi = idx + 1;
  }
  return total + Math.max(0, 12 - hay.length * 0.05);
}
