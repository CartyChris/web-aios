/* ────────────────────────────────────────────────────────────────────────────
   Terminal — expanding and running what parseShell (shellparse.ts) returns.

   Everything the outside world owns arrives through ShellHost: the files, the
   clock, the screen, and the commands that reach the rest of the system (ask,
   open, theme ...). The commands that only need files and text live here, so a
   test can run a whole script against a Map.

   Rules that protect people's files:
   - Errors go to the screen, never down a pipe or into a file.
   - A command that fails with nothing to show passes nothing on: the rest of
     its pipeline does not run and its output file is left as it was. (bash
     would empty the file; losing it helps nobody.)
   - Whatever rm, mv, cp or rmdir removes or replaces goes to the trash.
   - A command that asks for confirmation (`reset --yes`) only accepts one that
     was typed: not one from a pattern, a variable, xargs or a script.

   PURE. No DOM, no store, no clock.
   ──────────────────────────────────────────────────────────────────────────── */

import { bytes } from "./format";
import { collapse, diffLines } from "./textdiff";
import { baseName, dirOf, isTrashed, isUnder, joinPath } from "./vfsops";
import {
  globMatch, grepText, headText, parseFlags, parseShell, plainText, resolvePath, sortText, tailText, tokenize, treeText, wcText,
  type Command, type Flags, type Part, type ShellList, type ShellNode, type Word,
} from "./shellparse";

export interface Result {
  out: string;
  err: string;
  /** 0 is success; `&&`, `||`, `if` and `$?` read it. */
  code: number;
  /** Said on the screen but never piped or saved, like "moved a.md to the trash". */
  note?: string;
}
export interface RunInfo {
  /** The output goes straight to the screen, so it may be shown as it arrives. */
  screen: boolean;
  /** Every word was typed as is at the prompt; needed to confirm something destructive. */
  typed: boolean;
}
export interface ShellEntry { path: string; dir: boolean; size: number }

export interface ShellHost {
  entries: () => ShellEntry[];
  /** A file's text, or null when it is missing or a folder. */
  read: (path: string) => string | null;
  write: (path: string, content: string) => void;
  mkdir: (path: string) => void;
  /** Rename one file or folder entry. */
  move: (from: string, to: string) => void;
  copy: (from: string, to: string) => void;
  /** Move a file or a whole folder to the trash; a reason when it cannot. */
  trash: (path: string) => string | null;
  /** Every other command. Null when there is no such command. */
  run: (name: string, argv: string[], stdin: string | null, signal: AbortSignal, info: RunInfo) => Promise<Result | null>;
  print: (text: string, kind: "out" | "err" | "sys") => void;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

/** What lasts between lines, for as long as the window is open. */
export interface ShellState { cwd: string; vars: Map<string, string>; status: number }
export const newShell = (cwd = "/"): ShellState => ({ cwd, vars: new Map([["HOME", "/"]]), status: 0 });

export const MAX_STEPS = 10_000;
/** Far above what browser storage can hold; stops a doubling loop from filling memory. */
const MAX_TEXT = 5_000_000;
const MAX_WORDS = 20_000;
const MAX_NESTING = 20;

class Problem extends Error { constructor(message: string, readonly code = 1) { super(message); } }
/** Ends the whole line, not just one command. */
class Halt extends Error {}
class Interrupted extends Error {}

interface Env {
  host: ShellHost;
  state: ShellState;
  signal: AbortSignal;
  /** Shared by everything one typed line starts, so nesting cannot dodge the cap. */
  count: { steps: number };
  nesting: number;
  /** Where output goes; null is the screen. */
  capture: string[] | null;
  /** The line was typed at the prompt, not read from a script or built by $( ). */
  prompt: boolean;
}

interface Ctx { env: Env; stdin: string | null; screen: boolean; path: (p: string) => string }
type Builtin = (args: string[], c: Ctx) => Result | null | Promise<Result | null>;

const say = (out: string, code = 0, err = ""): Result => ({ out, err, code });
const nl = (s: string): string => (s === "" || s.endsWith("\n") ? s : s + "\n");
const lines = (s: string): string[] => { const l = s.split("\n"); if (l[l.length - 1] === "") l.pop(); return l; };
const cap = (s: string): string => { if (s.length > MAX_TEXT) throw new Problem("the output is too large (over 5 MB)"); return s; };

/* ── files ───────────────────────────────────────────────────────────────── */

const isDir = (h: ShellHost, p: string): boolean =>
  p === "/" || h.entries().some((e) => (e.path === p && e.dir) || e.path.startsWith(p + "/"));
const exists = (h: ShellHost, p: string): boolean => p === "/" || h.entries().some((e) => e.path === p || e.path.startsWith(p + "/"));

/** Refuse a destination that would fail or do harm, before anything runs. */
function checkTarget(h: ShellHost, p: string, name: string): void {
  if (isDir(h, p)) throw new Problem(`${name}: is a folder`);
  if (isTrashed(p)) throw new Problem(`${name}: is in the trash`);
  const dir = dirOf(p);
  if (!isDir(h, dir)) throw new Problem(`${dir}: no such folder (make it with mkdir -p)`);
  if (name.endsWith("/")) throw new Problem(`${name}: no such folder`);
}

/** Folders exist only while something is in them, unless they have an entry of
 *  their own. Emptying one in a shell must not make it vanish. */
function keepFolder(h: ShellHost, dir: string): void {
  if (dir !== "/" && !isTrashed(dir) && !isDir(h, dir)) h.mkdir(dir);
}

function trash(h: ShellHost, p: string): void {
  const why = h.trash(p);
  if (why) throw new Problem(`${p}: ${why}`);
  keepFolder(h, dirOf(p));
}

const TRASH_NOTE = "(restore it from Files > Trash)";

/** Read the named files, or what was piped in when none is named (or for "-"). */
function inputs(names: string[], c: Ctx): { files: Array<{ name: string; text: string }>; err: string[] } {
  const files: Array<{ name: string; text: string }> = [];
  const err: string[] = [];
  if (!names.length) {
    if (c.stdin === null) throw new Problem("no input (give a file, or pipe into it)");
    return { files: [{ name: "", text: c.stdin }], err };
  }
  for (const name of names) {
    if (name === "-" && c.stdin !== null) { files.push({ name: "-", text: c.stdin }); continue; }
    const p = c.path(name);
    const text = p === "/dev/null" ? "" : c.env.host.read(p);
    if (text !== null) files.push({ name, text });
    else err.push(`${name}: ${isDir(c.env.host, p) ? "is a folder" : "no such file"}`);
  }
  return { files, err };
}

const joinFiles = (files: Array<{ text: string }>): string =>
  cap(files.map((f, i) => (i < files.length - 1 ? nl(f.text) : f.text)).join(""));

/** Flags checked against what the command knows, so a typo is never ignored. */
function options(args: string[], known: string, valued = ""): Flags {
  const f = parseFlags(args, [...valued]);
  const end = args.indexOf("--");
  const seen = end < 0 ? args : args.slice(0, end);
  for (const x of [...f.flags, ...Object.keys(f.values)]) if (!known.includes(x) && !valued.includes(x)) throw new Problem(`unknown option -${x}`, 2);
  for (const v of valued) if (seen.some((a) => a.endsWith(v) && /^-[A-Za-z]+$/.test(a)) && f.values[v] === undefined) throw new Problem(`-${v} needs a value`, 2);
  const long = seen.find((a) => /^-(-.|[A-Za-z])/.test(a) && f.rest.includes(a));
  if (long) throw new Problem(`unknown option ${long}`, 2);
  return f;
}

/** Run `one` for each name, carrying on past the ones that fail. */
function each(names: string[], one: (name: string) => string | void): Result {
  const notes: string[] = [], err: string[] = [];
  for (const n of names) {
    try { const note = one(n); if (note) notes.push(note); }
    catch (e) { if (!(e instanceof Problem)) throw e; err.push(e.message); }
  }
  return { out: "", err: err.join("\n"), code: err.length ? 1 : 0, ...(notes.length ? { note: notes.join("\n") } : {}) };
}

/** cp and mv share everything but the last step. */
function transfer(cmd: "cp" | "mv", args: string[], c: Ctx): Result {
  const h = c.env.host;
  const o = options(args, cmd === "cp" ? "rRf" : "f");
  if (o.rest.length < 2) throw new Problem(`usage: ${cmd} <from> <to>`, 2);
  const last = o.rest[o.rest.length - 1];
  const from = o.rest.slice(0, -1);
  const dest = c.path(last);
  const into = isDir(h, dest);
  if (from.length > 1 && !into) throw new Problem(`${last}: no such folder`);
  const placed = new Set<string>();
  return each(from, (name) => {
    const src = c.path(name);
    if (!exists(h, src)) throw new Problem(`${name}: no such file or folder`);
    if (src === "/" || isTrashed(dest)) throw new Problem(`${src === "/" ? "/" : last}: cannot be used here`);
    const to = into ? joinPath(dest, baseName(src)) : dest;
    if (to === src) throw new Problem(`${name} and ${last} are the same`);
    if (placed.has(to)) throw new Problem(`${name}: another file was just put at ${to}`);
    const folder = isDir(h, src);
    if (folder && cmd === "cp" && !o.flags.has("r") && !o.flags.has("R")) throw new Problem(`${name}: is a folder (use cp -r)`);
    if (folder && isUnder(to, src)) throw new Problem(`${name}: a folder cannot go inside itself`);
    if (folder && exists(h, to)) throw new Problem(`${to}: already exists`);
    if (!folder || !last.endsWith("/")) checkTarget(h, to, into || folder ? to : last);
    else if (!isDir(h, dirOf(to))) throw new Problem(`${dirOf(to)}: no such folder`);
    const replaced = exists(h, to);
    if (replaced) trash(h, to);
    const all = h.entries().filter((e) => isUnder(e.path, src)).map((e) => e.path).sort();
    for (const p of all) {
      const q = to + p.slice(src.length);
      if (cmd === "mv") h.move(p, q);
      else if (h.read(p) === null) h.mkdir(q);
      else h.copy(p, q);
    }
    if (cmd === "mv") keepFolder(h, dirOf(src));
    placed.add(to);
    return replaced ? `moved the old ${to} to the trash ${TRASH_NOTE}` : undefined;
  });
}

/* ── patterns ────────────────────────────────────────────────────────────── */

/** Match one path segment. In `pat` a backslash makes the next character plain.
 *  Walks both strings once with a single fallback, so no pattern is slow. */
export function matchSegment(pat: string, name: string): boolean {
  /** Try one pattern item against one character: the index after it, or -1. */
  const item = (p: number, ch: string): number => {
    const c = pat[p];
    if (c === "?") return p + 1;
    if (c === "\\" && p + 1 < pat.length) return pat[p + 1] === ch ? p + 2 : -1;
    if (c === "[") {
      let q = p + 1, hit = false;
      const not = pat[q] === "!" || pat[q] === "^";
      if (not) q++;
      for (let first = true; q < pat.length && (first || pat[q] !== "]"); first = false) {
        if (pat[q] === "\\" && q + 1 < pat.length) q++;
        const lo = pat[q++];
        let hi = lo;
        if (pat[q] === "-" && q + 1 < pat.length && pat[q + 1] !== "]") { q++; if (pat[q] === "\\") q++; hi = pat[q++]; }
        if (ch >= lo && ch <= hi) hit = true;
      }
      if (q < pat.length) return hit !== not ? q + 1 : -1;
    }
    return c === ch ? p + 1 : -1;
  };
  let p = 0, n = 0, star = -1, mark = 0;
  while (n < name.length) {
    if (pat[p] === "*") { star = ++p; mark = n; continue; }
    const next = p < pat.length ? item(p, name[n]) : -1;
    if (next >= 0) { p = next; n++; }
    else if (star >= 0) { p = star; n = ++mark; }
    else return false;
  }
  while (pat[p] === "*") p++;
  return p === pat.length;
}

const plain = (pat: string): string => pat.replace(/\\(.)/g, "$1");
const hasPattern = (pat: string): boolean => /[*?[]/.test(pat.replace(/\\./g, ""));

/** Paths matching a pattern, written the way it was typed (relative stays relative). */
export function expandGlob(pat: string, cwd: string, entries: ShellEntry[]): string[] {
  const absolute = pat.startsWith("/");
  const segs = pat.split("/").filter((s, i, a) => s !== "" || (i === a.length - 1 && i > 0));
  const children = new Map<string, Map<string, boolean>>([["/", new Map()]]);
  for (const e of entries) {
    const parts = e.path.split("/").slice(1);
    let dir = "/";
    parts.forEach((name, i) => {
      const kids = children.get(dir) ?? new Map<string, boolean>();
      children.set(dir, kids);
      const folder = i < parts.length - 1 || e.dir;
      kids.set(name, folder || (kids.get(name) ?? false));
      dir = joinPath(dir, name);
      if (folder && !children.has(dir)) children.set(dir, new Map());
    });
  }
  let found = [{ typed: absolute ? "/" : "", at: absolute ? "/" : cwd }];
  segs.forEach((seg, i) => {
    const last = i === segs.length - 1;
    const next: typeof found = [];
    for (const f of found) {
      const kids = children.get(f.at);
      if (!kids) continue;
      if (seg === "") { next.push(f); continue; }
      const name = plain(seg);
      if (name === "." || name === "..") { next.push({ typed: `${f.typed}${name}${last ? "" : "/"}`, at: resolvePath(f.at, name) }); continue; }
      const names = hasPattern(seg) ? [...kids.keys()].filter((k) => (seg[0] === "." || k[0] !== ".") && matchSegment(seg, k)) : kids.has(name) ? [name] : [];
      for (const k of names) if (last || kids.get(k)) next.push({ typed: `${f.typed}${k}${last ? "" : "/"}`, at: joinPath(f.at, k) });
    }
    found = next;
  });
  // "./-r" instead of "-r": a file's name must never be read as an option.
  return found.map((f) => (f.typed.startsWith("-") ? `./${f.typed}` : f.typed)).sort();
}

/* ── expansion ───────────────────────────────────────────────────────────── */

/** `{a,b}` in unquoted text makes one word per choice. Without a comma it is text. */
export function expandBraces(word: Word): Word[] {
  // One atom per unquoted character; everything else is opaque.
  const atoms: Part[] = word.parts.flatMap((p): Part[] => (p.t === "lit" && !p.q ? [...p.v].map((v): Part => ({ t: "lit", v, q: false })) : [p]));
  const is = (a: Part, ch: string) => a.t === "lit" && !a.q && a.v === ch;
  if (!atoms.some((a) => is(a, "{"))) return [word];
  const go = (list: Part[]): Part[][] => {
    for (let i = 0; i < list.length; i++) {
      if (!is(list[i], "{")) continue;
      let depth = 0, from = i + 1;
      const choices: Part[][] = [];
      for (let j = i; j < list.length; j++) {
        if (is(list[j], "{")) depth++;
        else if (is(list[j], ",") && depth === 1) { choices.push(list.slice(from, j)); from = j + 1; }
        else if (is(list[j], "}") && --depth === 0) {
          if (!choices.length) break;
          choices.push(list.slice(from, j));
          const before = list.slice(0, i), after = go(list.slice(j + 1));
          const middle = choices.flatMap(go);
          if (middle.length * after.length > MAX_WORDS) throw new Problem("a { } pattern makes too many words");
          return middle.flatMap((m) => after.map((a) => [...before, ...m, ...a]));
        }
      }
    }
    return [list];
  };
  return go(atoms).map((parts) => ({ parts }));
}

const ASSIGN = /^[A-Za-z_]\w*=/;
/** `NAME=` at the start of a word, before any quote or expansion. */
const assigns = (w: Word): string | null => {
  const text = w.parts[0]?.t === "lit" && !w.parts[0].q ? w.parts[0].v : "";
  return ASSIGN.exec(text)?.[0].slice(0, -1) ?? null;
};

async function partText(p: Part, env: Env): Promise<string> {
  if (p.t === "lit") return p.v;
  if (p.t === "var") {
    if (p.v === "?") return String(env.state.status);
    if (p.v === "PWD") return env.state.cwd;
    return env.state.vars.get(p.v) ?? "";
  }
  // Its own copy of the folder and variables: nothing in $( ) changes the line around it.
  const capture: string[] = [];
  const inner: Env = { ...env, state: { ...env.state, vars: new Map(env.state.vars) }, capture, prompt: false };
  await runList(p.list, inner);
  env.state.status = inner.state.status;
  return capture.join("").replace(/\n+$/, "");
}

/** `~` or `~/x` at the start of a word is the top folder. */
const tilde = (w: Word): Word => {
  const p = w.parts[0];
  return p?.t === "lit" && !p.q && (p.v.startsWith("~/") || (p.v === "~" && w.parts.length === 1))
    ? { parts: [{ ...p, v: p.v.slice(1) || "/" }, ...w.parts.slice(1)] } : w;
};

/** The word as exactly one string: no splitting, no patterns. */
async function oneText(word: Word, env: Env): Promise<string> {
  let s = "";
  for (const p of tilde(word).parts) s += await partText(p, env);
  return cap(s);
}

/** The words that one typed word becomes. `patterns` is off for commands that take a sentence. */
async function expandWord(word: Word, env: Env, patterns: boolean): Promise<string[]> {
  const out: string[] = [];
  const whole = tilde(word);
  for (const w of patterns ? expandBraces(whole) : [whole]) {
    // `pat` is the word with every quoted or literal special character escaped.
    let text = "", pat = "", open = false;
    const flush = () => {
      if (!open) return;
      const hits = patterns && hasPattern(pat) ? expandGlob(pat, env.state.cwd, env.host.entries()) : [];
      for (const h of hits.length ? hits : [text]) out.push(h);
      text = pat = "";
      open = false;
    };
    const add = (s: string, quoted: boolean) => { text += s; pat += quoted ? s.replace(/[\\*?[\]!^-]/g, "\\$&") : s.replace(/\\/g, "\\\\"); open = true; };
    for (const p of w.parts) {
      const s = await partText(p, env);
      if (p.t === "lit" || p.q) { add(s, p.q); continue; }
      // An unquoted value splits at its spaces, as in any shell.
      s.split(/[ \t\n]+/).forEach((piece, i) => { if (i > 0) flush(); if (piece) add(piece, false); });
    }
    flush();
    if (out.length > MAX_WORDS) throw new Problem("too many words");
  }
  return out;
}

/* ── running ─────────────────────────────────────────────────────────────── */

/** Commands whose arguments are text to keep: a `*` or `?` in them is not a file pattern. */
const SENTENCE = new Set(["ask", "ai", "write", "find", "open"]);

async function step(env: Env): Promise<void> {
  if (++env.count.steps > MAX_STEPS) throw new Halt(`Stopped after ${MAX_STEPS.toLocaleString("en-US")} commands.`);
  // Let the page draw and hear Ctrl+C during a long loop.
  if (env.count.steps % 50 === 0) await env.host.sleep(0);
  if (env.signal.aborted) throw new Interrupted();
}

/** Give up on a promise as soon as Ctrl+C is pressed, whether or not it listens. */
async function orAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let stop = () => {};
  const aborted = new Promise<never>((_, no) => { stop = () => no(new Interrupted()); });
  if (signal.aborted) stop(); else signal.addEventListener("abort", stop);
  try { return await Promise.race([work, aborted]); }
  finally { signal.removeEventListener("abort", stop); }
}

/** Say which command an error is from; a usage line already does. */
const from = (name: string, err: string): string => err.split("\n").map((l) => (l.startsWith("usage: ") ? l : `${name}: ${l}`)).join("\n");

async function invoke(argv: string[], stdin: string | null, env: Env, info: RunInfo): Promise<Result> {
  await step(env);
  const [name, ...args] = argv;
  try {
    const c: Ctx = { env, stdin, screen: info.screen, path: (p) => resolvePath(env.state.cwd, p) };
    const r = (Object.hasOwn(BUILTINS, name) ? await BUILTINS[name](args, c) : null)
      ?? await orAbort(env.host.run(name, args, stdin, env.signal, info), env.signal);
    if (!r) return say("", 127, `${name}: command not found. Try \`help\`.`);
    cap(r.out);
    return r.err ? { ...r, err: from(name, r.err) } : r;
  } catch (e) {
    if (e instanceof Halt || e instanceof Interrupted) throw e;
    if (env.signal.aborted) throw new Interrupted();
    return say("", e instanceof Problem ? e.code : 1, from(name, e instanceof Error ? e.message : "failed"));
  }
}

function show(r: Result, env: Env, screen: boolean): void {
  if (screen && r.out !== "") env.host.print(r.out.replace(/\n$/, ""), "out");
  if (r.note) env.host.print(r.note, "out");
  if (r.err) env.host.print(r.err, "err");
}

/** Set variables from words that are all `NAME=value`. */
async function assign(words: Word[], env: Env): Promise<void> {
  env.state.status = 0;
  for (const w of words) {
    const name = assigns(w) as string;
    const [first, ...rest] = w.parts;
    const value = { parts: [{ t: "lit", v: first.t === "lit" ? first.v.slice(name.length + 1) : "", q: false } as Part, ...rest] };
    env.state.vars.set(name, await oneText(value, env));
  }
}

async function runCommand(cmd: Command, stdin: string | null, env: Env, last: boolean): Promise<Result> {
  const lead = cmd.words.findIndex((w) => assigns(w) === null);
  if (lead !== 0) {
    if (lead > 0) return say("", 2, `shell: put ${assigns(cmd.words[0])}=... on its own first: ${assigns(cmd.words[0])}=...; command`);
    if (cmd.redirects.length) return say("", 2, "shell: a redirect needs a command");
    await step(env);
    await assign(cmd.words, env);
    return say("", env.state.status);
  }
  const argv: string[] = [];
  const name = plainText(cmd.words[0]);
  for (const w of cmd.words) {
    if (name === "export" && assigns(w)) argv.push(await oneText(w, env));
    else argv.push(...await expandWord(w, env, !SENTENCE.has(name ?? "")));
  }
  if (!argv.length) return say("", env.state.status);
  const typed = env.prompt && cmd.words.every((w, i) => plainText(w) === argv[i]) && argv.length === cmd.words.length;

  let target: { path: string; name: string; append: boolean } | null = null;
  for (const r of cmd.redirects) {
    if (r.word.parts.some((p) => p.t === "lit" && !p.q && /[*?[{]/.test(p.v))) return say("", 1, `shell: name one exact file after ${r.op}`);
    const file = await oneText(r.word, env);
    if (!file) return say("", 1, `shell: the file name after ${r.op} is empty`);
    const path = resolvePath(env.state.cwd, file);
    if (r.op === "<") {
      stdin = path === "/dev/null" ? "" : env.host.read(path);
      if (stdin === null) return say("", 1, `shell: ${file}: ${isDir(env.host, path) ? "is a folder" : "no such file"}`);
    } else {
      if (path !== "/dev/null") checkTarget(env.host, path, file);
      target = { path, name: file, append: r.op === ">>" };
    }
  }

  const r = await invoke(argv, stdin, env, { screen: last && !target && !env.capture, typed });
  if (!target) return r;
  if ((r.err && r.code !== 0 && !r.out) || target.path === "/dev/null") return { ...r, out: "" };
  // Checked again: the command itself may have moved the folder.
  checkTarget(env.host, target.path, target.name);
  env.host.write(target.path, cap((target.append ? env.host.read(target.path) ?? "" : "") + r.out));
  return { ...r, out: "" };
}

async function runNode(node: ShellNode, env: Env): Promise<void> {
  if (node.kind === "if") {
    for (const b of node.branches) {
      await runList(b.test, env);
      if (env.state.status === 0) { await runList(b.body, env); return; }
    }
    env.state.status = 0;
    if (node.otherwise) await runList(node.otherwise, env);
    return;
  }
  if (node.kind === "for") {
    const values: string[] = [];
    for (const w of node.words) values.push(...await expandWord(w, env, true));
    env.state.status = 0;
    for (const v of values) { env.state.vars.set(node.name, v); await runList(node.body, env); }
    return;
  }
  let stdin: string | null = null;
  let r: Result = say("");
  for (let i = 0; i < node.commands.length; i++) {
    const last = i === node.commands.length - 1;
    try { r = await runCommand(node.commands[i], stdin, env, last); }
    catch (e) { if (!(e instanceof Problem)) throw e; r = say("", e.code, `shell: ${e.message}`); }
    show(r, env, last && !env.capture);
    if (last && env.capture) {
      env.capture.push(r.out);
      if (env.capture.reduce((n, s) => n + s.length, 0) > MAX_TEXT) throw new Halt("Stopped: the output is too large (over 5 MB).");
    }
    if (r.err && r.code !== 0 && !r.out) break;
    stdin = r.out;
  }
  env.state.status = node.negate ? (r.code === 0 ? 1 : 0) : r.code;
}

async function runList(list: ShellList, env: Env): Promise<void> {
  for (const { join, node } of list) {
    if (join === "&&" && env.state.status !== 0) continue;
    if (join === "||" && env.state.status === 0) continue;
    try { await runNode(node, env); }
    catch (e) {
      if (!(e instanceof Problem)) throw e;
      env.host.print(`shell: ${e.message}`, "err");
      env.state.status = e.code;
    }
  }
}

/** Run one typed line. Never throws; how it went is in `state.status`. */
export async function runLine(line: string, state: ShellState, host: ShellHost, signal: AbortSignal): Promise<void> {
  const p = parseShell(line);
  if (!p.ok) { host.print(`shell: ${p.reason}`, "err"); state.status = 2; return; }
  try {
    await runList(p.list, { host, state, signal, count: { steps: 0 }, nesting: 0, capture: null, prompt: true });
  } catch (e) {
    if (e instanceof Interrupted) { host.print("^C", "sys"); state.status = 130; return; }
    host.print(e instanceof Error ? e.message : "The command failed.", "err");
    state.status = 1;
  }
}

/** `sh` runs in a copy of the shell, `source` in the shell itself. */
async function script(args: string[], c: Ctx, own: boolean): Promise<Result> {
  const cmd = own ? "sh" : "source";
  if (args.length !== 1 || args[0].startsWith("-")) throw new Problem(`usage: ${cmd} <file>`, 2);
  const text = c.env.host.read(c.path(args[0]));
  if (text === null) throw new Problem(`${args[0]}: no such file`, 127);
  if (c.env.nesting >= MAX_NESTING) throw new Problem("scripts are running each other too deeply");
  const p = parseShell(text, true);
  if (!p.ok) throw new Problem(`${args[0]}: ${p.reason}`, 2);
  const s = c.env.state;
  const state = own ? { ...s, vars: new Map(s.vars), status: 0 } : s;
  const capture: string[] | null = c.screen ? null : [];
  await runList(p.list, { ...c.env, state, capture, nesting: c.env.nesting + 1, prompt: false });
  return say(capture ? capture.join("") : "", state.status);
}

/* ── the commands ────────────────────────────────────────────────────────── */

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", "\\": "\\", a: "", b: "\b", f: "\f", v: "\v", "0": "\0" };
const unescape = (s: string): string => s.replace(/\\([ntr\\abfv0])/g, (_, k: string) => ESCAPES[k]);

function printf(args: string[]): string {
  if (!args.length) throw new Problem("usage: printf <format> [value ...]", 2);
  const [format, ...values] = args;
  let out = "", used = 0;
  do {
    const before = used;
    // Escapes in the format only: a value is printed as it is, unless %b asks.
    out += format.replace(/\\([ntr\\abfv0])|%([-0]*)(\d*)(?:\.(\d+))?([a-zA-Z%])/g, (all, esc?: string, flags = "", width = "", prec?: string, kind = "") => {
      if (esc) return ESCAPES[esc];
      if (kind === "%") return "%";
      if (Number(width) > 1000 || Number(prec ?? 0) > 100) throw new Problem(`${all}: the width is too large`);
      const v = values[used++] ?? "";
      let s: string;
      if (kind === "s") s = prec === undefined ? v : v.slice(0, Number(prec));
      else if (kind === "b") s = unescape(v);
      else if (kind === "c") s = v.slice(0, 1);
      else {
        const n = Number(v);
        if (!Number.isFinite(n)) throw new Problem(`${v}: not a number`);
        if (kind === "d" || kind === "i") s = String(Math.trunc(n));
        else if (kind === "f") s = n.toFixed(prec === undefined ? 6 : Number(prec));
        else if (kind === "x") s = Math.trunc(n).toString(16);
        else throw new Problem(`${all}: only %s %b %c %d %i %f %x and %% are supported`);
      }
      const w = Number(width);
      if (flags.includes("-")) return s.padEnd(w);
      return flags.includes("0") && kind !== "s" ? (s.startsWith("-") ? "-" + s.slice(1).padStart(w - 1, "0") : s.padStart(w, "0")) : s.padStart(w);
    });
    if (used === before) break;
    cap(out);
  } while (used < values.length);
  return out;
}

function test(args: string[], c: Ctx): boolean {
  if (args[0] === "!") return !test(args.slice(1), c);
  const h = c.env.host;
  if (!args.length) return false;
  if (args.length === 1) return args[0] !== "";
  if (args.length === 2) {
    const [op, v] = args;
    if (op === "-z") return v === "";
    if (op === "-n") return v !== "";
    if (op === "-e") return exists(h, c.path(v));
    if (op === "-f") return h.read(c.path(v)) !== null;
    if (op === "-d") return isDir(h, c.path(v));
    if (op === "-s") return Boolean(h.read(c.path(v)));
    throw new Problem(`${op}: unknown test`, 2);
  }
  if (args.length > 3) throw new Problem("too many words. Quote a value that has spaces, and join tests with && or ||", 2);
  const [a, op, b] = args;
  if (op === "=" || op === "==") return a === b;
  if (op === "!=") return a !== b;
  const compare: Record<string, (x: number, y: number) => boolean> = {
    "-eq": (x, y) => x === y, "-ne": (x, y) => x !== y, "-lt": (x, y) => x < y, "-le": (x, y) => x <= y, "-gt": (x, y) => x > y, "-ge": (x, y) => x >= y,
  };
  if (!Object.hasOwn(compare, op)) throw new Problem(`${op}: unknown test`, 2);
  for (const v of [a, b]) if (!/^[+-]?\d+$/.test(v)) throw new Problem(`${v || '""'}: not a whole number`, 2);
  return compare[op](Number(a), Number(b));
}

const CLASSES: Record<string, string> = {
  upper: "A-Z", lower: "a-z", digit: "0-9", alpha: "A-Za-z", alnum: "A-Za-z0-9", space: " \\t\\n\\r",
  punct: "!\"#$%&'()*+,./:;<=>?@[\\\\]^_`{|}~-",
};
/** `a-z`, `[:upper:]` and `\n` written out as a list of characters. */
function charSet(spec: string): string[] {
  const s = [...unescape(spec.replace(/\[:(\w+):\]/g, (all, k: string) => {
    if (!Object.hasOwn(CLASSES, k)) throw new Problem(`${all}: unknown class`);
    return CLASSES[k];
  }))];
  const out: string[] = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i + 1] === "-" && i + 2 < s.length) {
      const lo = s[i].codePointAt(0)!, hi = s[i + 2].codePointAt(0)!;
      if (hi < lo || hi - lo > 5000) throw new Problem(`${s[i]}-${s[i + 2]}: not a usable range`);
      for (let k = lo; k <= hi; k++) out.push(String.fromCodePoint(k));
      i += 2;
    } else out.push(s[i]);
  }
  return out;
}

function tr(args: string[], text: string): string {
  const o = options(args, "ds");
  const del = o.flags.has("d"), squeeze = o.flags.has("s");
  const [a, b] = o.rest;
  if (a === undefined || (b === undefined && !del && !squeeze) || o.rest.length > (del ? 1 : 2)) throw new Problem("usage: tr [-d] [-s] <from> [to]", 2);
  const from = charSet(a), to = b === undefined ? [] : charSet(b);
  if (b !== undefined && !to.length) throw new Problem("the second set is empty");
  const map = new Map<string, string>();
  from.forEach((ch, i) => { if (!map.has(ch)) map.set(ch, to.length ? to[Math.min(i, to.length - 1)] : ch); });
  const repeats = new Set(to.length ? to : from);
  const out: string[] = [];
  for (const ch of text) {
    if (del) { if (!map.has(ch)) out.push(ch); continue; }
    const t = map.get(ch) ?? ch;
    if (squeeze && repeats.has(t) && out[out.length - 1] === t) continue;
    out.push(t);
  }
  return out.join("");
}

function cut(args: string[], c: Ctx): Result {
  const o = options(args, "s", "dfc");
  const spec = o.values.f ?? o.values.c;
  if (spec === undefined || (o.values.f !== undefined && o.values.c !== undefined)) throw new Problem("usage: cut -d <mark> -f <list> [file], or cut -c <list> [file]", 2);
  const ranges = spec.split(",").map((r) => {
    const m = /^(\d*)(-?)(\d*)$/.exec(r);
    const lo = Number(m?.[1] || 1), hi = m?.[2] ? Number(m[3] || Infinity) : lo;
    if (!m || (!m[1] && !m[3]) || lo < 1 || hi < lo) throw new Problem(`${r || '""'}: not a usable list`);
    return [lo, hi];
  });
  const mark = o.values.d ?? "\t";
  if ([...mark].length !== 1) throw new Problem("-d takes one character");
  const keep = <T,>(xs: T[]) => xs.filter((_, i) => ranges.some(([lo, hi]) => i + 1 >= lo && i + 1 <= hi));
  const { files, err } = inputs(o.rest, c);
  const out = files.flatMap((f) => lines(f.text)).flatMap((l) => {
    if (o.values.c !== undefined) return [keep([...l]).join("")];
    if (!l.includes(mark)) return o.flags.has("s") ? [] : [l];
    return [keep(l.split(mark)).join(mark)];
  });
  return say(out.length ? out.join("\n") + "\n" : "", err.length ? 1 : 0, err.join("\n"));
}

function diff(args: string[], c: Ctx): Result {
  const o = options(args, "uq");
  if (o.rest.length !== 2) throw new Problem("usage: diff <old> <new>", 2);
  const { files, err } = inputs(o.rest, c);
  if (err.length) return say("", 2, err.join("\n"));
  const [a, b] = files;
  if (a.text === b.text) return say("");
  if (o.flags.has("q")) return say(`${a.name} and ${b.name} differ\n`, 1);
  const { ops } = diffLines(lines(a.text).join("\n"), lines(b.text).join("\n"));
  if (ops.every((x) => x.kind === "same")) return say("Only the line endings differ.\n", 1);
  const out = [`--- ${a.name}`, `+++ ${b.name}`];
  const rows = collapse(ops, (x) => x.kind === "same", 3);
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].kind === "skip") continue;
    const hunk: typeof ops = [];
    for (let r = rows[i]; r?.kind === "row"; r = rows[++i]) hunk.push(r.row);
    const span = (side: "a" | "b") => { const n = hunk.filter((x) => x[side] !== undefined); return `${n[0]?.[side] ?? 0},${n.length}`; };
    out.push(`@@ -${span("a")} +${span("b")} @@`, ...hunk.map((x) => `${x.kind === "add" ? "+" : x.kind === "del" ? "-" : " "}${x.text}`));
  }
  return say(out.join("\n") + "\n", 1);
}

function dateText(ms: number, args: string[]): string {
  const d = new Date(ms);
  if (!args.length) return d.toString();
  if (args.length > 1 || !args[0].startsWith("+")) throw new Problem('usage: date [+format], for example date "+%Y-%m-%d"', 2);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  const name = (o: Intl.DateTimeFormatOptions) => d.toLocaleDateString("en-US", o);
  const parts: Record<string, () => string> = {
    Y: () => String(d.getFullYear()), m: () => p(d.getMonth() + 1), d: () => p(d.getDate()), y: () => p(d.getFullYear() % 100),
    H: () => p(d.getHours()), M: () => p(d.getMinutes()), S: () => p(d.getSeconds()), I: () => p(d.getHours() % 12 || 12), p: () => (d.getHours() < 12 ? "AM" : "PM"),
    F: () => `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, T: () => `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`,
    A: () => name({ weekday: "long" }), a: () => name({ weekday: "short" }), B: () => name({ month: "long" }), b: () => name({ month: "short" }),
    s: () => String(Math.floor(ms / 1000)), n: () => "\n", "%": () => "%",
  };
  return args[0].slice(1).replace(/%(.)/g, (all, k: string) => {
    if (!Object.hasOwn(parts, k)) throw new Problem(`${all}: unknown date part`);
    return parts[k]();
  });
}

function seq(args: string[]): string {
  const n = args.map((a) => (a.trim() === "" ? NaN : Number(a)));
  if (n.length < 1 || n.length > 3 || !n.every(Number.isFinite)) throw new Problem("usage: seq [first [step]] <last>", 2);
  const first = n.length > 1 ? n[0] : 1, by = n.length > 2 ? n[1] : 1, last = n[n.length - 1];
  if (by === 0) throw new Problem("the step cannot be 0");
  const count = Math.floor((last - first) / by + 1e-9) + 1;
  if (count > 100_000) throw new Problem("too many numbers (the limit is 100,000)");
  const places = Math.min(10, Math.max(...args.map((a) => a.split(".")[1]?.length ?? 0)));
  return Array.from({ length: Math.max(0, count) }, (_, i) => (first + i * by).toFixed(places) + "\n").join("");
}

async function xargs(args: string[], c: Ctx): Promise<Result> {
  let i = 0, size = 0, mark = "", token = "";
  for (; i < args.length && /^-./.test(args[i]); i++) {
    const m = /^-([nId])(.*)$/.exec(args[i]);
    if (!m) throw new Problem(`unknown option ${args[i]}`, 2);
    const v = m[2] || args[++i];
    if (!v) throw new Problem(`-${m[1]} needs a value`, 2);
    if (m[1] === "n") { size = Number(v); if (!Number.isInteger(size) || size < 1) throw new Problem(`${v}: not a usable count`); }
    else if (m[1] === "I") token = v;
    else mark = unescape(v);
  }
  if (c.stdin === null) throw new Problem("no input (pipe something into it)");
  const cmd = args.length > i ? args.slice(i) : ["echo"];
  const items = mark ? c.stdin.replace(/\n$/, "").split(mark).filter(Boolean)
    : token ? lines(c.stdin).filter((l) => l.trim())
    : lines(c.stdin).flatMap(tokenize);
  const out: string[] = [], err: string[] = [], notes: string[] = [];
  let code = 0;
  const per = token ? 1 : size || Math.max(1, items.length);
  for (let k = 0; k < items.length; k += per) {
    const batch = items.slice(k, k + per);
    const argv = token ? cmd.map((w) => w.split(token).join(batch[0])) : [...cmd, ...batch];
    const r = await invoke(argv, "", c.env, { screen: false, typed: false });
    out.push(nl(r.out));
    if (r.err) err.push(r.err);
    if (r.note) notes.push(r.note);
    if (r.code) code = 123;
    if (out.length % 100 === 0) cap(out.join(""));
  }
  return { ...say(out.join(""), code, err.join("\n")), ...(notes.length ? { note: notes.join("\n") } : {}) };
}

function ls(args: string[], c: Ctx): Result {
  const h = c.env.host;
  const bareNames = args.includes("-1");
  const o = options(args.filter((a) => a !== "-1"), "alh");
  const names = o.rest.length ? o.rest : ["."];
  const all = h.entries();
  // Sizes are for reading. Down a pipe, only names, so `ls | xargs` works.
  const long = (c.screen || o.flags.has("l")) && !bareNames;
  const row = (name: string, size: number) => (long ? `${name.padEnd(34)} ${bytes(size)}` : name);
  const blocks: string[] = [], err: string[] = [], files: string[] = [];
  for (const name of names) {
    const dir = c.path(name);
    if (!isDir(h, dir)) {
      const f = all.find((e) => e.path === dir);
      if (f) files.push(row(name, f.size)); else err.push(`${name}: no such file or folder`);
      continue;
    }
    const prefix = dir === "/" ? "/" : `${dir}/`;
    const seen = new Map<string, string>();
    for (const e of all) {
      if (!e.path.startsWith(prefix)) continue;
      const tail = e.path.slice(prefix.length);
      const seg = tail.split("/")[0];
      // Dot-entries (the trash) are hidden unless asked for, as in any shell.
      if (!seg || (seg.startsWith(".") && !o.flags.has("a"))) continue;
      if (e.dir || tail.includes("/")) seen.set(seg, `${seg}/`);
      else if (!seen.has(seg)) seen.set(seg, row(seg, e.size));
    }
    const rows = [...seen.values()].sort();
    const body = rows.length ? rows.join("\n") : c.screen ? "(empty)" : "";
    blocks.push(names.length > 1 ? `${name}:${body ? `\n${body}` : ""}` : body);
  }
  if (files.length) blocks.unshift(files.sort().join("\n"));
  return say(nl(blocks.join("\n\n")), err.length ? 2 : 0, err.join("\n"));
}

function grep(args: string[], c: Ctx): Result {
  const h = c.env.host;
  const o = options(args, "ivncrRlqEh");
  const [pattern, ...names] = o.rest;
  if (pattern === undefined) throw new Problem("usage: grep [-i -v -n -c -r -l -q] <pattern> [file ...]", 2);
  const deep = o.flags.has("r") || o.flags.has("R");
  const err: string[] = [];
  let list = names;
  if (deep) {
    list = (names.length ? names : ["."]).flatMap((n) => {
      const root = c.path(n);
      if (!isDir(h, root)) return [n];
      const lead = n === "." ? "" : n.endsWith("/") ? n : `${n}/`;
      const from = root === "/" ? 1 : root.length + 1;
      return h.entries().filter((e) => !e.dir && isUnder(e.path, root) && (isTrashed(root) || !isTrashed(e.path))).map((e) => lead + e.path.slice(from)).sort();
    });
    if (!list.length) return say("", 1);
  }
  const got = inputs(list, c);
  err.push(...got.err);
  const named = (deep || list.length > 1) && !o.flags.has("h");
  let hit = false;
  const out: string[] = [];
  for (const f of got.files) {
    const text = grepText(f.text, pattern, { ignoreCase: o.flags.has("i"), invert: o.flags.has("v"), lineNumbers: o.flags.has("n") });
    // Counted here, because a match can be an empty line.
    const n = Number(grepText(f.text, pattern, { ignoreCase: o.flags.has("i"), invert: o.flags.has("v"), count: true }));
    if (n) hit = true;
    const label = named ? `${f.name}:` : "";
    if (o.flags.has("q")) continue;
    if (o.flags.has("l")) { if (n) out.push(f.name || "(input)"); }
    else if (o.flags.has("c")) out.push(label + n);
    else if (n) out.push(text.split("\n").map((l) => label + l).join("\n"));
  }
  return say(out.length ? cap(out.join("\n") + "\n") : "", err.length ? 2 : hit ? 0 : 1, err.join("\n"));
}

/** head and tail. `tail -n +3` starts at line 3. */
const ends = (which: "head" | "tail"): Builtin => (args, c) => {
  const o = options(args, "", "n");
  const raw = o.values.n ?? "10";
  const from = which === "tail" && /^\+\d+$/.test(raw);
  if (!from && !/^\d+$/.test(raw)) throw new Problem(`bad count "${raw}"`, 2);
  const n = Number(raw);
  const { files, err } = inputs(o.rest, c);
  const pick = (t: string) => (from ? lines(t).slice(Math.max(0, n - 1)).join("\n") : which === "head" ? headText(t, n) : tailText(t, n));
  const out = files.map((f) => (files.length > 1 ? `==> ${f.name} <==\n` : "") + nl(pick(f.text)));
  return say(out.join(files.length > 1 ? "\n" : ""), err.length ? 1 : 0, err.join("\n"));
};

const BUILTINS: Record<string, Builtin> = {
  help: (args) => {
    if (!args.length) return say(helpText());
    const rows = HELP.flatMap((g) => g.rows).filter((r) => r[0] === args[0]);
    if (!rows.length) throw new Problem(`${args[0]}: no such command`);
    return say(rows.map((r) => `${r[1]}  ${r[2]}\n`).join(""));
  },
  ls,
  cd: (args, c) => {
    if (args.length > 1) throw new Problem("give one folder. Quote a name that has spaces", 2);
    const s = c.env.state;
    const back = args[0] === "-" ? s.vars.get("OLDPWD") : undefined;
    if (args[0] === "-" && back === undefined) throw new Problem("there is no earlier folder yet");
    const dir = back ?? c.path(args[0] ?? "/");
    if (!isDir(c.env.host, dir)) throw new Problem(exists(c.env.host, dir) ? `${dir}: is a file` : `no such directory: ${dir}`);
    s.vars.set("OLDPWD", s.cwd);
    s.cwd = dir;
    return say(back ? `${dir}\n` : "");
  },
  pwd: (_a, c) => say(`${c.env.state.cwd}\n`),
  cat: (args, c) => {
    const o = options(args, "n");
    const { files, err } = inputs(o.rest, c);
    const text = joinFiles(files);
    const out = o.flags.has("n") ? nl(lines(text).map((l, i) => `${String(i + 1).padStart(6)}  ${l}`).join("\n")) : text;
    return say(out || (c.screen && files.length ? "(empty file)" : ""), err.length ? 1 : 0, err.join("\n"));
  },
  write: (args, c) => {
    const [file, ...text] = args;
    if (!file) throw new Problem("usage: write <file> <text>", 2);
    const p = c.path(file);
    if (isDir(c.env.host, p)) throw new Problem(`${file}: is a folder`);
    // With no text, what was piped in is the text; "" would empty the file.
    c.env.host.write(p, !text.length && c.stdin !== null ? c.stdin : text.join(" "));
    return { ...say(""), note: `wrote ${p}` };
  },
  rm: (args, c) => {
    const o = options(args, "rRf");
    if (!o.rest.length) { if (o.flags.has("f")) return say(""); throw new Problem("usage: rm [-r] <file ...>", 2); }
    const h = c.env.host;
    return each(o.rest, (name) => {
      const p = c.path(name);
      if (!exists(h, p)) { if (o.flags.has("f")) return; throw new Problem(`${name}: no such file`); }
      if (isDir(h, p) && !o.flags.has("r") && !o.flags.has("R")) throw new Problem(`${name}: is a folder (use rm -r)`);
      trash(h, p);
      return `moved ${p} to the trash ${TRASH_NOTE}`;
    });
  },
  rmdir: (args, c) => {
    const o = options(args, "");
    if (!o.rest.length) throw new Problem("usage: rmdir <folder ...>", 2);
    const h = c.env.host;
    return each(o.rest, (name) => {
      const p = c.path(name);
      if (!isDir(h, p)) throw new Problem(`${name}: ${exists(h, p) ? "is a file" : "no such folder"}`);
      if (p === "/" || h.entries().some((e) => e.path.startsWith(p + "/"))) throw new Problem(`${name}: is not empty`);
      trash(h, p);
    });
  },
  mkdir: (args, c) => {
    const o = options(args, "p");
    if (!o.rest.length) throw new Problem("usage: mkdir [-p] <folder ...>", 2);
    const h = c.env.host;
    return each(o.rest, (name) => {
      const p = c.path(name);
      if (isTrashed(p)) throw new Problem(`${name}: is in the trash`);
      if (isDir(h, p)) { if (o.flags.has("p")) return; throw new Problem(`${name}: already exists`); }
      let up = p;
      while (!exists(h, up)) up = dirOf(up);
      if (!isDir(h, up)) throw new Problem(`${up}: is a file`);
      if (up !== dirOf(p) && !o.flags.has("p")) throw new Problem(`${dirOf(p)}: no such folder (use mkdir -p)`);
      h.mkdir(p);
    });
  },
  touch: (args, c) => {
    const o = options(args, "");
    if (!o.rest.length) throw new Problem("usage: touch <file ...>", 2);
    const h = c.env.host;
    return each(o.rest, (name) => {
      const p = c.path(name);
      if (isDir(h, p)) return;
      checkTarget(h, p, name);
      if (h.read(p) === null) h.write(p, ""); else h.copy(p, p);
    });
  },
  cp: (args, c) => transfer("cp", args, c),
  mv: (args, c) => transfer("mv", args, c),
  find: (args, c) => {
    const at = args.indexOf("-name");
    // `find <words>` searches names and text through the host.
    if (at < 0) { if (!args.length) throw new Problem('usage: find <words>, or find [folder] -name "*.md"', 2); return null; }
    const glob = args[at + 1] ?? "*";
    const roots = [...args.slice(0, at), ...args.slice(at + 2)];
    if (roots.length > 1) throw new Problem(`unexpected "${roots[1]}"`, 2);
    const root = c.path(roots[0] ?? ".");
    if (!isDir(c.env.host, root)) throw new Problem(`${roots[0]}: no such folder`);
    const found = c.env.host.entries().map((e) => e.path)
      .filter((p) => p !== root && isUnder(p, root) && !isTrashed(p) && globMatch(baseName(p), glob)).sort();
    return say(found.length ? found.join("\n") + "\n" : c.screen ? "no matches\n" : "");
  },
  tree: (args, c) => {
    const o = options(args, "");
    const root = c.path(o.rest[0] ?? ".");
    if (!isDir(c.env.host, root)) throw new Problem(`${o.rest[0]}: no such folder`);
    const t = treeText(c.env.host.entries().filter((e) => !isTrashed(e.path)).map((e) => (e.dir ? `${e.path}/` : e.path)), root);
    return say(`${t.text}\n\n${t.dirs} director${t.dirs === 1 ? "y" : "ies"}, ${t.files} file${t.files === 1 ? "" : "s"}\n`);
  },
  grep,
  wc: (args, c) => {
    const o = options(args, "lwc");
    const { files, err } = inputs(o.rest, c);
    const counts = files.map((f) => ({ name: f.name, ...wcText(f.text) }));
    const several = counts.length > 1;
    if (several) counts.push(counts.reduce((a, b) => ({ name: "total", lines: a.lines + b.lines, words: a.words + b.words, chars: a.chars + b.chars }), { name: "total", lines: 0, words: 0, chars: 0 }));
    const out = counts.map((n) => {
      const only = [o.flags.has("l") && n.lines, o.flags.has("w") && n.words, o.flags.has("c") && n.chars].filter((x) => x !== false);
      return (only.length ? only.join(" ") : `${n.lines} lines  ${n.words} words  ${n.chars} chars`) + (several ? `  ${n.name}` : "");
    });
    return say(out.length ? out.join("\n") + "\n" : "", err.length ? 1 : 0, err.join("\n"));
  },
  head: ends("head"),
  tail: ends("tail"),
  sort: (args, c) => {
    const o = options(args, "rnu");
    const { files, err } = inputs(o.rest, c);
    const out = sortText(joinFiles(files), { reverse: o.flags.has("r"), numeric: o.flags.has("n"), unique: o.flags.has("u") });
    return say(out && out + "\n", err.length ? 2 : 0, err.join("\n"));
  },
  uniq: (args, c) => {
    const o = options(args, "cdu");
    if (o.rest.length > 1) throw new Problem("give one file. Use > to save the result", 2);
    const { files, err } = inputs(o.rest, c);
    const runs: Array<{ text: string; n: number }> = [];
    for (const l of lines(joinFiles(files))) {
      const last = runs[runs.length - 1];
      if (last?.text === l) last.n++; else runs.push({ text: l, n: 1 });
    }
    const out = runs.filter((r) => (!o.flags.has("d") || r.n > 1) && (!o.flags.has("u") || r.n === 1))
      .map((r) => `${o.flags.has("c") ? `${String(r.n).padStart(4)} ` : ""}${r.text}\n`);
    return say(out.join(""), err.length ? 1 : 0, err.join("\n"));
  },
  cut,
  tr: (args, c) => { if (c.stdin === null) throw new Problem("no input (pipe into it, or use <)"); return say(tr(args, c.stdin)); },
  diff,
  tee: (args, c) => {
    const o = options(args, "a");
    const text = c.stdin;
    if (text === null) throw new Problem("no input (pipe into it)");
    const h = c.env.host;
    const r = each(o.rest, (name) => {
      const p = c.path(name);
      checkTarget(h, p, name);
      h.write(p, cap((o.flags.has("a") ? h.read(p) ?? "" : "") + text));
    });
    return { ...r, out: text };
  },
  xargs,
  echo: (args) => {
    let i = 0, line = true, esc = false;
    for (; i < args.length && /^-[ne]+$/.test(args[i]); i++) { if (args[i].includes("n")) line = false; if (args[i].includes("e")) esc = true; }
    const text = args.slice(i).join(" ");
    return say((esc ? unescape(text) : text) + (line ? "\n" : ""));
  },
  printf: (args) => say(printf(args)),
  seq: (args) => say(seq(args)),
  date: (args, c) => say(dateText(c.env.host.now(), args) + "\n"),
  basename: (args) => {
    if (!args.length || args.length > 2) throw new Problem("usage: basename <path> [ending]", 2);
    const b = baseName(args[0]);
    return say((args[1] && b !== args[1] && b.endsWith(args[1]) ? b.slice(0, -args[1].length) : b) + "\n");
  },
  dirname: (args) => {
    if (args.length !== 1) throw new Problem("usage: dirname <path>", 2);
    const cutAt = args[0].replace(/\/+$/, "").lastIndexOf("/");
    return say((cutAt > 0 ? args[0].slice(0, cutAt) : args[0].startsWith("/") ? "/" : ".") + "\n");
  },
  sleep: async (args, c) => {
    const s = Number(args[0]);
    if (args.length !== 1 || args[0].trim() === "" || !(s >= 0 && s <= 86_400)) throw new Problem("usage: sleep <seconds>", 2);
    await orAbort(c.env.host.sleep(s * 1000), c.env.signal);
    return say("");
  },
  true: () => say(""),
  false: () => say("", 1),
  test: (args, c) => say("", test(args, c) ? 0 : 1),
  "[": (args, c) => {
    if (args[args.length - 1] !== "]") throw new Problem("missing ] at the end (it needs a space before it)", 2);
    return say("", test(args.slice(0, -1), c) ? 0 : 1);
  },
  which: (args) => {
    if (!args.length) throw new Problem("usage: which <command ...>", 2);
    const known = args.filter((a) => COMMANDS.includes(a));
    const missing = args.filter((a) => !COMMANDS.includes(a));
    return say(known.map((k) => `${k}: built into this shell\n`).join(""), missing.length ? 1 : 0, missing.map((m) => `${m}: not found`).join("\n"));
  },
  export: (args, c) => {
    // Bare `export` prints the settings profile, as it always has.
    if (!args.length) return null;
    return each(args, (a) => {
      const m = /^([A-Za-z_]\w*)(?:=([\s\S]*))?$/.exec(a);
      if (!m) throw new Problem(`${a}: not a usable name`);
      if (m[2] !== undefined) c.env.state.vars.set(m[1], m[2]);
    });
  },
  unset: (args, c) => {
    if (!args.length) throw new Problem("usage: unset <name ...>", 2);
    for (const a of args) c.env.state.vars.delete(a);
    return say("");
  },
  env: (args, c) => {
    if (args.length) throw new Problem("env only lists the variables", 2);
    const all = new Map(c.env.state.vars).set("PWD", c.env.state.cwd);
    return say([...all].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}\n`).join(""));
  },
  sh: (args, c) => script(args, c, true),
  source: (args, c) => script(args, c, false),
};

/** Every command, once: name, how to type it, what it does. Tab completion,
 *  `which` and `help` all read this. */
const HELP: Array<{ group: string; rows: Array<[string, string, string]> }> = [
  { group: "Files", rows: [
    ["ls", "ls [-a -l -1] [path ...]", "list a folder"],
    ["cd", "cd [folder]", "change folder; cd - goes back"],
    ["pwd", "pwd", "show the current folder"],
    ["cat", "cat [-n] <file ...>", "show files"],
    ["write", "write <file> <text>", "replace a file with this text, or with what is piped in"],
    ["touch", "touch <file ...>", "make an empty file"],
    ["mkdir", "mkdir [-p] <folder ...>", "make a folder"],
    ["cp", "cp [-r] <from ...> <to>", "copy; a replaced file goes to the trash"],
    ["mv", "mv <from ...> <to>", "move or rename; a replaced file goes to the trash"],
    ["rm", "rm [-r -f] <file ...>", "move to the trash"],
    ["rmdir", "rmdir <folder ...>", "remove an empty folder"],
    ["find", 'find [folder] -name "*.md"', "find by name; find <words> searches names and text"],
    ["tree", "tree [folder]", "draw a folder"],
    ["du", "du", "how much storage the files use"],
    ["diff", "diff <old> <new>", "what changed between two files"],
  ] },
  { group: "Text", rows: [
    ["grep", "grep [-i -v -n -c -r -l -q] <pattern> [file ...]", "lines that match"],
    ["wc", "wc [-l -w -c] [file ...]", "count lines, words and characters"],
    ["head", "head [-n 10] [file ...]", "the first lines"],
    ["tail", "tail [-n 10] [file ...]", "the last lines; -n +3 starts at line 3"],
    ["sort", "sort [-r -n -u] [file ...]", "sort lines"],
    ["uniq", "uniq [-c -d -u] [file]", "join repeated lines"],
    ["cut", "cut -d , -f 1,3 [file ...]", "keep some columns; -c keeps characters"],
    ["tr", "tr [-d -s] <from> [to]", "swap or drop characters"],
    ["tee", "tee [-a] <file ...>", "save what is piped in and pass it on"],
    ["xargs", "xargs [-n 1] [-I {}] <command>", "run a command on what is piped in"],
    ["echo", "echo [-n -e] <text>", "print text"],
    ["printf", "printf <format> [value ...]", "print with a format such as %s or %.2f"],
    ["seq", "seq [first [step]] <last>", "print numbers"],
    ["basename", "basename <path> [ending]", "the last part of a path"],
    ["dirname", "dirname <path>", "the folder part of a path"],
  ] },
  { group: "Shell and scripts", rows: [
    ["sh", "sh <file>", "run a script"],
    ["source", "source <file>", "run a script in this shell, keeping its variables"],
    ["test", "test -f <file>, or [ $A = b ]", "true or false; also -d -e -z -n -s != -eq -ne -lt -le -gt -ge"],
    ["[", "[ ... ]", "the same as test"],
    ["true", "true", "succeed"],
    ["false", "false", "fail"],
    ["sleep", "sleep <seconds>", "wait"],
    ["export", "export NAME=value", "set a variable; export alone prints your settings profile"],
    ["unset", "unset <name ...>", "forget a variable"],
    ["env", "env", "list the variables"],
    ["which", "which <command ...>", "is it a command here?"],
    ["history", "history [-c]", "earlier commands; -c clears them"],
    ["date", 'date ["+%Y-%m-%d"]', "the date and time"],
    ["clear", "clear", "clear the screen"],
    ["help", "help [command]", "this list"],
  ] },
  { group: "Apps and appearance", rows: [
    ["apps", "apps", "list the apps"],
    ["open", "open <app> [prompt]", "open an app"],
    ["close", "close <app>", "close an app"],
    ["repo", "repo [open owner/name [branch]]", "list the GitHub projects here, or open one in Code Studio"],
    ["windows", "windows", "list open windows"],
    ["profile", "profile [id]", "list or apply a desktop profile"],
    ["theme", "theme [id]", "list or apply a theme"],
    ["wallpaper", "wallpaper [id]", "list or apply a wallpaper"],
    ["set", "set [key] [value]", "list or change a setting"],
    ["reset", "reset --yes", "put every setting back to its default"],
    ["whoami", "whoami", "who is running this"],
  ] },
  { group: "AI", rows: [
    ["ask", "ask <question>", "ask the assistant; the whole line is the question"],
    ["ai", "ai <prompt>", "a plain answer you can pipe or save; piped text goes along"],
    ["model", "model [id]", "show or change the model"],
    ["provider", "provider [id]", "show or change the provider"],
    ["budget", "budget [dollars]", "show or change the spending limit"],
  ] },
];

export const COMMANDS: string[] = HELP.flatMap((g) => g.rows.map((r) => r[0]));
export const BUILTIN_NAMES: string[] = Object.keys(BUILTINS);

const helpText = (): string => [
  ...HELP.map((g) => `${g.group}\n${g.rows.map((r) => `  ${r[1].padEnd(32)}  ${r[2]}`).join("\n")}\n`),
  "Joining commands",
  "  a | b    a && b    a || b    a ; b    a > file    a >> file    a < file",
  '  $NAME  ${NAME}  $?  $(command)  ~  *  ?  [abc]  {a,b}    "quoted $NAME"  \'exactly this\'',
  "  if a; then b; else c; fi    for x in *.md; do echo $x; done",
  "",
  "Keys: Tab completes, Up and Down walk history, Ctrl+R searches it, Ctrl+C stops, Ctrl+L clears.",
  "",
].join("\n");

/* ── small decisions the screen needs ────────────────────────────────────── */

/** "5", "$5" or "2.50" as dollars; anything else is null, never NaN. */
export function parseBudget(text: string): number | null {
  const m = /^\$?(\d{1,9}(?:\.\d+)?|\.\d+)$/.exec(text.trim());
  return m ? Number(m[1]) : null;
}

/** The newest entry at or after `from` that holds `query`; -1 when none does. */
export function searchHistory(items: string[], query: string, from = 0): number {
  if (!query) return -1;
  const q = query.toLowerCase();
  return items.findIndex((l, i) => i >= from && l.toLowerCase().includes(q));
}
