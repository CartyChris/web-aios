/* ────────────────────────────────────────────────────────────────────────────
   Terminal — tokenising, pipes, completion and the text filters.

   `cat /notes/a.md | grep -i todo | wc -l` is split on UNQUOTED pipes only,
   each stage is tokenised with shell-ish quoting ("a b", 'a b', a\ b), and the
   filters below take the previous stage's output as their input. parseShell
   reads the whole grammar; shell-run.ts expands and runs what it returns.

   PURE. No DOM, no clock, no store — the VFS arrives as a list of paths.
   ──────────────────────────────────────────────────────────────────────────── */

export function tokenize(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  let has = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (c === "\\" && quote === '"' && i + 1 < line.length) cur += line[++i];
      else cur += c;
    } else if (c === '"' || c === "'") { quote = c; has = true; }
    else if (c === "\\" && i + 1 < line.length) { cur += line[++i]; has = true; }
    else if (/\s/.test(c)) { if (has || cur) { out.push(cur); cur = ""; has = false; } }
    else { cur += c; has = true; }
  }
  if (has || cur) out.push(cur);
  return out;
}

export type Pipeline = { ok: true; stages: string[] } | { ok: false; reason: string };

/** Split on `|` outside quotes. `a || b` and a trailing pipe are errors. */
export function splitPipeline(line: string): Pipeline {
  const stages: string[] = [];
  let cur = "";
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === "\\" && quote === '"' && i + 1 < line.length) { cur += c + line[++i]; continue; }
      if (c === quote) quote = null;
      cur += c;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; cur += c; continue; }
    if (c === "\\" && i + 1 < line.length) { cur += c + line[++i]; continue; }
    if (c === "|") { stages.push(cur.trim()); cur = ""; continue; }
    cur += c;
  }
  if (quote) return { ok: false, reason: "unterminated quote" };
  stages.push(cur.trim());
  if (stages.some((s) => !s)) return { ok: false, reason: "empty stage in pipeline" };
  return { ok: true, stages };
}

/** Resolve a path argument against a working directory, handling `.` and `..`. */
export function resolvePath(cwd: string, p: string): string {
  const parts = (p.startsWith("/") ? p : `${cwd}/${p}`).split("/");
  const out: string[] = [];
  for (const seg of parts) {
    if (!seg || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return "/" + out.join("/");
}

function commonPrefix(list: string[]): string {
  if (!list.length) return "";
  let p = list[0];
  for (const s of list) while (!s.startsWith(p)) p = p.slice(0, -1);
  return p;
}

export interface Completion {
  /** The whole input line with the last word completed as far as it is unambiguous. */
  line: string;
  /** Every candidate when more than one remains; empty when completion was unique. */
  options: string[];
}

/** The last word of a half-typed line: where it starts, what it means once
 *  quotes and escapes are read, and the quote it opened with, if any. */
function lastWord(line: string): { start: number; text: string; quote: string } {
  let start = line.length, text = "", quote = "", open = "", inWord = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (open) {
      if (c === open) open = "";
      else if (c === "\\" && open === '"' && i + 1 < line.length) text += line[++i];
      else text += c;
      continue;
    }
    if (/[\s|;&<>]/.test(c)) { inWord = false; continue; }
    if (!inWord) { inWord = true; start = i; text = ""; quote = c === '"' || c === "'" ? c : ""; }
    if (c === '"' || c === "'") open = c;
    else if (c === "\\" && i + 1 < line.length) text += line[++i];
    else text += c;
  }
  return inWord ? { start, text, quote } : { start: line.length, text: "", quote: "" };
}

/** Write a finished name back so that the shell reads it as one plain word. */
function quoteWord(text: string, quote: string, done: boolean): string {
  if (quote === '"') return `"${text.replace(/["\\$`]/g, "\\$&")}${done ? '"' : ""}`;
  if (quote === "'" && !text.includes("'")) return `'${text}${done ? "'" : ""}`;
  const home = text.startsWith("~/") ? "~/" : "";
  return home + text.slice(home.length).replace(/[\s"'\\$`*?[\]{}|&;<>()#~!]/g, "\\$&");
}

/**
 * Complete the word under the cursor (the end of the line). The first word of
 * each command completes against commands; later words against VFS paths,
 * relative to `cwd`, with folders offered with a trailing slash. A path passed
 * in with a trailing slash is an empty folder.
 */
export function complete(line: string, commands: string[], paths: string[], cwd: string): Completion {
  const { start, text: word, quote } = lastWord(line);
  const head = line.slice(0, start);
  const isFirst = /(^|[|;]|&&|\b(then|do|else|if|elif))\s*$/.test(head);

  let candidates: string[];
  if (isFirst) {
    candidates = [...new Set(commands)].filter((c) => c.startsWith(word)).sort();
  } else {
    const slash = word.lastIndexOf("/");
    const typedDir = slash === -1 ? "" : word.slice(0, slash + 1);
    const partial = word.slice(slash + 1);
    const abs = resolvePath(cwd, (typedDir.startsWith("~/") ? typedDir.slice(1) : typedDir) || ".");
    const prefix = abs === "/" ? "/" : abs + "/";
    const names = new Set<string>();
    for (const p of paths) {
      if (!p.startsWith(prefix)) continue;
      const tail = p.slice(prefix.length);
      const seg = tail.split("/")[0];
      if (!seg || !seg.startsWith(partial)) continue;
      names.add(tail.includes("/") ? `${seg}/` : seg);
    }
    candidates = [...names].sort().map((n) => typedDir + n);
  }

  if (!candidates.length) return { line, options: [] };
  if (candidates.length === 1) {
    const c = candidates[0];
    const dir = c.endsWith("/");
    return { line: head + quoteWord(c, quote, !dir) + (dir ? "" : " "), options: [] };
  }
  const shared = commonPrefix(candidates);
  return { line: shared.length > word.length ? head + quoteWord(shared, quote, false) : line, options: candidates };
}

/* ── the grammar ─────────────────────────────────────────────────────────── */

/** A piece of a word. `q` = it was quoted, so it is never split or globbed. */
export type Part =
  | { t: "lit"; v: string; q: boolean }
  | { t: "var"; v: string; q: boolean }
  | { t: "cmd"; list: ShellList; q: boolean };
export interface Word { parts: Part[] }
export interface Redirect { op: ">" | ">>" | "<"; word: Word }
export interface Command { words: Word[]; redirects: Redirect[] }
export type ShellNode =
  | { kind: "pipe"; commands: Command[]; negate: boolean }
  | { kind: "if"; branches: Array<{ test: ShellList; body: ShellList }>; otherwise: ShellList | null }
  | { kind: "for"; name: string; words: Word[]; body: ShellList };
export type Joiner = ";" | "&&" | "||";
/** `join` is how a node hangs on the one before it. */
export type ShellList = Array<{ join: Joiner; node: ShellNode }>;
export type Parsed = { ok: true; list: ShellList } | { ok: false; reason: string };

class SyntaxProblem extends Error {}

type Tok = { t: "word"; word: Word; line: number } | { t: "op"; v: string; line: number };

/** The text of a word made only of literal text, else null. */
export const plainText = (w: Word): string | null =>
  w.parts.every((p) => p.t === "lit") ? w.parts.map((p) => (p.t === "lit" ? p.v : "")).join("") : null;

/** An unquoted single literal: what a keyword or an operator-like word has to be. */
const bare = (w: Word): string | null => {
  const p = w.parts[0];
  return w.parts.length === 1 && p.t === "lit" && !p.q ? p.v : null;
};

/** Index of the `)` closing a `$(` whose contents start at `from`. */
function closeParen(s: string, from: number): number {
  let depth = 1, quote = "";
  for (let i = from; i < s.length; i++) {
    const c = s[i];
    if (c === "\\" && quote !== "'") { i++; continue; }
    if (quote) { if (c === quote) quote = ""; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i;
  }
  return -1;
}

/** Where the text of `ask` stops: at a single unquoted `|`. A lone apostrophe
 *  ("what's new") is text here, so then the whole line belongs to the question. */
function sentenceEnd(s: string): number {
  let quote = "", end = s.length;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "\\" && quote !== "'") i++;
    else if (quote) { if (c === quote) quote = ""; }
    else if (c === '"' || c === "'") quote = c;
    else if (c === "|" && s[i + 1] === "|") i++;
    else if (c === "|" && end === s.length) end = i;
  }
  return quote ? s.length : end;
}

function lex(src: string, script: boolean, nested: boolean): Tok[] {
  const toks: Tok[] = [];
  let i = 0, line = 1, depth = 0;
  const fail = (m: string): never => { throw new SyntaxProblem(script ? `line ${line}: ${m}` : m); };
  const op = (v: string) => { toks.push({ t: "op", v, line }); i += v.length; };

  /** Is the next word the name of a command (rather than an argument)? */
  const atCommand = () => {
    const last = toks[toks.length - 1];
    if (!last) return true;
    if (last.t === "op") return !/[<>]/.test(last.v);
    return commandNext;
  };
  let commandNext = false;

  /** `$NAME`, `${NAME}`, `$?` and `$(...)`; any other dollar is just a dollar. */
  const dollar = (q: boolean): Part => {
    const rest = src.slice(i, i + 200);
    if (rest.startsWith("$((")) fail("arithmetic, $(( )), is not supported");
    if (rest.startsWith("$(")) {
      if (nested) fail("$( ) inside another $( ) is not supported. Put the inner result in a variable first");
      const end = closeParen(src, i + 2);
      if (end < 0) fail("missing ) after $(");
      const inner = parseList(src.slice(i + 2, end), false, true);
      line += src.slice(i, end).split("\n").length - 1;
      i = end + 1;
      return { t: "cmd", list: inner, q };
    }
    const m = /^\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\}|(\?))/.exec(rest);
    if (m) { i += m[0].length; return { t: "var", v: m[1] ?? m[2] ?? "?", q }; }
    if (rest.startsWith("${")) fail("only ${NAME} is supported between ${ and }");
    i++;
    return { t: "lit", v: "$", q };
  };
  const noBackticks = () => fail("backticks are not supported. Use $(command), or single quotes to keep them as text");

  const word = (): Word => {
    const parts: Part[] = [];
    const lit = (v: string, q: boolean) => {
      const last = parts[parts.length - 1];
      if (last?.t === "lit" && last.q === q) last.v += v; else parts.push({ t: "lit", v, q });
    };
    while (i < src.length) {
      const c = src[i];
      if (/[\s|;&<>]/.test(c)) break;
      if (c === "'") {
        const end = src.indexOf("'", i + 1);
        if (end < 0) fail("missing closing quote ('). To use an apostrophe as text, put the text in double quotes");
        const v = src.slice(i + 1, end);
        lit(v, true);
        line += v.split("\n").length - 1;
        i = end + 1;
      } else if (c === '"') {
        i++;
        lit("", true);
        while (src[i] !== '"') {
          if (i >= src.length) fail('missing closing quote (")');
          const d = src[i];
          if (d === "\\" && /["\\$`\n]/.test(src[i + 1] ?? "")) { if (src[i + 1] !== "\n") lit(src[i + 1], true); i += 2; }
          else if (d === "$") parts.push(dollar(true));
          else if (d === "`") noBackticks();
          else { if (d === "\n") line++; lit(d, true); i++; }
        }
        i++;
      } else if (c === "\\") {
        if (src[i + 1] === "\n") { line++; i += 2; }
        else if (i + 1 >= src.length) { lit("\\", true); i++; }
        else { lit(src[i + 1], true); i += 2; }
      } else if (c === "$") parts.push(dollar(false));
      else if (c === "`") noBackticks();
      else { lit(c, false); i++; }
    }
    return { parts };
  };

  while (i < src.length) {
    const c = src[i];
    if (c === "\n") { op("\n"); line++; continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (c === "\\" && src[i + 1] === "\n") { i += 2; line++; continue; }
    // At the prompt `write a.md # Title` means the text; only a script has comments mid-line.
    if (c === "#" && (script || atCommand())) { while (i < src.length && src[i] !== "\n") i++; continue; }
    if (c === "&" || c === "|" || c === ";") {
      const two = src.slice(i, i + 2);
      if (two === "&&" || two === "||") op(two);
      else if (two === ";;") fail("unexpected ;;");
      else if (two === "|&" || two === "&>") fail(`${two} is not supported. Errors always go to the screen`);
      else if (c === "&") fail("running in the background (&) is not supported. Quote the & to use it as text");
      else op(c);
      continue;
    }
    if (c === "<" || c === ">") {
      const prev = toks[toks.length - 1];
      if (prev?.t === "word" && /[0-9]/.test(src[i - 1] ?? "") && /^[0-9]$/.test(bare(prev.word) ?? "")) {
        fail(`${src[i - 1]}${c} is not supported, only plain ${c}. Errors always go to the screen`);
      }
      if (src.startsWith("<<", i)) fail("<< is not supported. Read from a file with <, or use printf and a pipe");
      op(src.startsWith(">>", i) ? ">>" : c);
      continue;
    }
    const isCommand = atCommand();
    const w = word();
    toks.push({ t: "word", word: w, line });
    const name = isCommand ? bare(w) : null;
    commandNext = name !== null && /^(if|then|elif|else|do|!)$/.test(name);
    if (name === "if" || name === "for") depth++;
    else if (name === "fi" || name === "done") depth--;
    else if (name === "ask" && depth === 0) {
      // `ask` takes a sentence: "is 5 > 3?" must not write a file called 3?.
      const nl = src.indexOf("\n", i);
      const all = src.slice(i, nl < 0 ? src.length : nl);
      const text = all.slice(0, sentenceEnd(all));
      i += text.length;
      if (text.trim()) toks.push({ t: "word", word: { parts: [{ t: "lit", v: text.trim(), q: true }] }, line });
    }
  }
  return toks;
}

const UNSUPPORTED = new Set(["while", "until", "case", "function", "select", "[["]);
const CLOSERS = new Set(["then", "elif", "else", "fi", "do", "done"]);

function parseList(src: string, script: boolean, nested: boolean): ShellList {
  const toks = lex(src, script, nested);
  let at = 0;
  const show = (t: Tok | undefined) => (!t ? "the end" : t.t === "op" ? (t.v === "\n" ? "the end of the line" : t.v) : bare(t.word) ?? "a word");
  const fail = (m: string, t: Tok | undefined = toks[at] ?? toks[toks.length - 1]): never => {
    throw new SyntaxProblem(script && t ? `line ${t.line}: ${m}` : m);
  };
  const isOp = (t: Tok | undefined, ...v: string[]) => t?.t === "op" && v.includes(t.v);
  const key = () => { const t = toks[at]; return t?.t === "word" ? bare(t.word) : null; };
  const skipLines = () => { while (isOp(toks[at], "\n")) at++; };
  const expect = (k: string, after: string) => { if (key() !== k) fail(`missing ${k} after ${after}`); at++; };

  const command = (): Command => {
    const cmd: Command = { words: [], redirects: [] };
    for (;;) {
      const t = toks[at];
      if (t?.t === "word") { cmd.words.push(t.word); at++; continue; }
      if (t?.t === "op" && (t.v === ">" || t.v === ">>" || t.v === "<")) {
        const f = toks[at + 1];
        if (f?.t !== "word") return fail(`missing file name after ${t.v}`, t);
        if (cmd.redirects.some((r) => (r.op === "<") === (t.v === "<"))) return fail(`only one ${t.v === "<" ? "input" : "output"} file is allowed for a command`, t);
        cmd.redirects.push({ op: t.v, word: f.word });
        at += 2;
        continue;
      }
      return cmd;
    }
  };

  const node = (): ShellNode => {
    const k = key();
    if (k !== null && UNSUPPORTED.has(k)) fail(k === "[[" ? "[[ ]] is not supported. Use [ ]" : `${k} is not supported here. Use if or for`);
    if (k !== null && CLOSERS.has(k)) fail(`${k} without ${k === "do" || k === "done" ? "for" : "if"}`);
    if (k === "if") {
      const branches: Array<{ test: ShellList; body: ShellList }> = [];
      let otherwise: ShellList | null = null;
      do {
        const word = key() as string;
        at++;
        const test = list(word);
        expect("then", word);
        branches.push({ test, body: list("then") });
      } while (key() === "elif");
      if (key() === "else") { at++; otherwise = list("else"); }
      expect("fi", "if");
      return { kind: "if", branches, otherwise };
    }
    if (k === "for") {
      at++;
      const name = key();
      if (name === null || !/^[A-Za-z_]\w*$/.test(name)) return fail("for needs a name: for x in a b c; do ...; done");
      at++;
      expect("in", `for ${name}`);
      const words: Word[] = [];
      for (let t = toks[at]; t?.t === "word"; t = toks[++at]) words.push(t.word);
      const ended = isOp(toks[at], ";", "\n");
      if (ended) { at++; skipLines(); }
      if (!ended || key() !== "do") fail("missing ; do after the list");
      at++;
      const body = list("do");
      expect("done", "for");
      return { kind: "for", name, words, body };
    }
    const negate = k === "!";
    if (negate) at++;
    const commands: Command[] = [];
    for (;;) {
      const c = command();
      if (!c.words.length && !c.redirects.length) fail(`missing command ${isOp(toks[at], "|", "&&", "||", ";") ? "before" : "after"} ${isOp(toks[at], "|", "&&", "||", ";") ? show(toks[at]) : show(toks[at - 1])}`);
      if (!c.words.length) fail("a redirect needs a command");
      commands.push(c);
      if (!isOp(toks[at], "|")) return { kind: "pipe", commands, negate };
      at++;
      skipLines();
    }
  };

  /** Commands up to the end, or up to a closing keyword when inside `opener`. */
  const list = (opener: string | null): ShellList => {
    const out: ShellList = [];
    let join: Joiner = ";";
    for (;;) {
      skipLines();
      const k = key();
      if (at >= toks.length || (opener && k !== null && CLOSERS.has(k))) {
        if (join !== ";") fail(`missing command after ${join}`);
        if (opener && !out.length) fail(`missing command after ${opener}`);
        return out;
      }
      const n = node();
      out.push({ join, node: n });
      const sep = toks[at];
      if (!sep) return out;
      if (!isOp(sep, ";", "\n", "&&", "||")) {
        fail(n.kind === "pipe" ? `unexpected ${show(sep)}` : `${show(sep)} cannot follow ${n.kind === "if" ? "fi" : "done"}. Put the loop in a script and use sh to pipe it`);
      }
      join = isOp(sep, "&&") ? "&&" : isOp(sep, "||") ? "||" : ";";
      at++;
    }
  };
  return list(null);
}

/**
 * Turn a line (or a whole script) into commands, pipes, redirects, `;`, `&&`,
 * `||`, `if` and `for`. Nothing here runs or expands anything, and anything
 * that cannot be done is an error with a reason, never dropped.
 */
export function parseShell(src: string, script = false): Parsed {
  try { return { ok: true, list: parseList(src.replace(/\r\n?/g, "\n"), script, false) }; }
  catch (e) {
    if (e instanceof SyntaxProblem) return { ok: false, reason: e.message };
    throw e;
  }
}

/* ── filters ─────────────────────────────────────────────────────────────── */

export interface Flags { flags: Set<string>; values: Record<string, string>; rest: string[] }

/** `-i -v -n 5 pattern` -> flags {i,v}, values {n: "5"}, rest ["pattern"].
 *  `valued` lists the flags that take the following argument. `-5` is `-n 5`. */
export function parseFlags(args: string[], valued: string[] = []): Flags {
  const flags = new Set<string>();
  const values: Record<string, string> = {};
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") { rest.push(...args.slice(i + 1)); break; }
    if (/^-\d+$/.test(a)) { values.n = a.slice(1); continue; }
    // `-n5` and `-d,` carry their value in the same word.
    const upTo = [...a.slice(1)].findIndex((l) => valued.includes(l));
    if (/^-[A-Za-z]+$/.test(a) || (upTo >= 0 && /^-[A-Za-z]+$/.test(a.slice(0, upTo + 2)))) {
      const letters = a.slice(1).split("");
      for (let j = 0; j < letters.length; j++) {
        const l = letters[j];
        if (valued.includes(l)) {
          const inline = a.slice(j + 2);
          if (inline) { values[l] = inline; break; }
          if (i + 1 < args.length) values[l] = args[++i];
          break;
        }
        flags.add(l);
      }
      continue;
    }
    rest.push(a);
  }
  return { flags, values, rest };
}

const lines = (text: string): string[] => {
  if (!text) return [];
  const ls = text.split("\n");
  if (ls[ls.length - 1] === "") ls.pop();
  return ls;
};

export interface GrepOpts { ignoreCase?: boolean; invert?: boolean; count?: boolean; lineNumbers?: boolean }

/** Fixed-string or regex grep. A pattern that is not a valid regex is matched literally. */
export function grepText(text: string, pattern: string, o: GrepOpts = {}): string {
  let re: RegExp;
  try { re = new RegExp(pattern, o.ignoreCase ? "i" : ""); }
  catch { re = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), o.ignoreCase ? "i" : ""); }
  const hits: string[] = [];
  lines(text).forEach((l, i) => {
    if (re.test(l) !== Boolean(o.invert)) hits.push(o.lineNumbers ? `${i + 1}:${l}` : l);
  });
  return o.count ? String(hits.length) : hits.join("\n");
}

export function wcText(text: string): { lines: number; words: number; chars: number } {
  return {
    lines: text ? text.split("\n").length - (text.endsWith("\n") ? 1 : 0) : 0,
    words: text.split(/\s+/).filter(Boolean).length,
    chars: [...text].length,
  };
}

export const headText = (text: string, n = 10): string => lines(text).slice(0, Math.max(0, n)).join("\n");
export const tailText = (text: string, n = 10): string => (n <= 0 ? "" : lines(text).slice(-n).join("\n"));

export function sortText(text: string, o: { reverse?: boolean; numeric?: boolean; unique?: boolean } = {}): string {
  let ls = lines(text);
  ls.sort((a, b) => (o.numeric ? (parseFloat(a) || 0) - (parseFloat(b) || 0) || a.localeCompare(b) : a.localeCompare(b)));
  if (o.reverse) ls.reverse();
  if (o.unique) ls = ls.filter((l, i) => i === 0 || l !== ls[i - 1]);
  return ls.join("\n");
}

/** A `tree` drawing of the paths under `root`, folders first. ASCII only.
 *  A path with a trailing slash is a folder, which matters when it is empty. */
export function treeText(paths: string[], root: string, maxDepth = 6): { text: string; dirs: number; files: number } {
  const r = root === "/" ? "" : root.replace(/\/+$/, "");
  type T = { children: Map<string, T>; dir?: boolean };
  const top: T = { children: new Map() };
  const isDirNode = (t: T) => Boolean(t.dir) || t.children.size > 0;
  for (const p of paths) {
    if (r && !p.startsWith(r + "/")) continue;
    const segs = p.slice(r.length + 1).split("/").filter(Boolean);
    let cur = top;
    for (const s of segs) {
      if (!cur.children.has(s)) cur.children.set(s, { children: new Map() });
      cur = cur.children.get(s)!;
    }
    if (p.endsWith("/")) cur.dir = true;
  }
  let dirs = 0, files = 0;
  const out: string[] = [root || "/"];
  const walk = (t: T, pre: string, depth: number) => {
    const entries = [...t.children.entries()].sort(([a, x], [b, y]) => {
      const ad = isDirNode(x) ? 0 : 1, bd = isDirNode(y) ? 0 : 1;
      return ad - bd || a.localeCompare(b);
    });
    entries.forEach(([name, child], i) => {
      const last = i === entries.length - 1;
      const isDir = isDirNode(child);
      if (isDir) dirs++; else files++;
      out.push(`${pre}${last ? "`-- " : "|-- "}${name}${isDir ? "/" : ""}`);
      if (isDir && depth < maxDepth) walk(child, pre + (last ? "    " : "|   "), depth + 1);
    });
  };
  walk(top, "", 1);
  return { text: out.join("\n"), dirs, files };
}

/** `*.md`, `note-?`, plain substrings. Case-insensitive. */
export function globMatch(name: string, glob: string): boolean {
  if (!/[*?]/.test(glob)) return name.toLowerCase().includes(glob.toLowerCase());
  const re = new RegExp("^" + glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$", "i");
  return re.test(name);
}
