/* What the keys of a code editor do to its text: keep the indent on Enter, move lines in and out,
   comment them, and close what was opened.

   PURE. Each function says what to put where, and the editor puts it there through the browser's
   own insert, so Undo takes it back like anything typed. */

export interface Edit {
  /** The part that goes, and what comes in its place. */
  from: number;
  to: number;
  text: string;
  /** The selection afterwards. */
  start: number;
  end: number;
}

const INDENT = "  ";
const lineStart = (s: string, at: number) => s.lastIndexOf("\n", at - 1) + 1;
const lineEnd = (s: string, at: number) => { const i = s.indexOf("\n", at); return i < 0 ? s.length : i; };

/** What one step in is in this file: a tab where its lines start with tabs. */
export const indentUnit = (s: string): string => (/^\t/m.test(s.slice(0, 20_000)) ? "\t" : INDENT);

/** Enter: the new line starts where this one does, one step further after an opening bracket or a colon. */
export function newline(s: string, a: number, b: number): Edit {
  const head = s.slice(lineStart(s, a), a), indent = /^[ \t]*/.exec(head)![0], last = head.trimEnd().slice(-1);
  const opens = /[{([:]/.test(last), step = opens ? indentUnit(s) : "";
  const text = `\n${indent}${step}`, at = a + text.length;
  // Between a bracket and the one that closes it, the closing one goes to its own line.
  const closes = opens && last !== ":" && s[b] === { "{": "}", "(": ")", "[": "]" }[last];
  return { from: a, to: b, text: closes ? `${text}\n${indent}` : text, start: at, end: at };
}

/** Run something over every line the selection touches, and keep those lines selected. */
function perLine(s: string, a: number, b: number, fn: (line: string) => string): Edit {
  const from = lineStart(s, a);
  // A selection that ends at the very start of a line has not touched that line.
  const to = lineEnd(s, b > a && s[b - 1] === "\n" ? b - 1 : b);
  const lines = s.slice(from, to).split("\n"), out = lines.map(fn), text = out.join("\n");
  if (a === b) { const at = Math.max(from, a + out[0].length - lines[0].length); return { from, to, text, start: at, end: at }; }
  return { from, to, text, start: from, end: from + text.length };
}

/** Tab and Shift+Tab. With nothing selected, Tab only writes spaces at the caret. */
export function indent(s: string, a: number, b: number, back: boolean): Edit {
  const unit = indentUnit(s);
  if (back) return perLine(s, a, b, (l) => l.replace(unit === "\t" ? /^(\t| {1,4})/ : /^(\t| {1,2})/, ""));
  if (!s.slice(a, b).includes("\n")) return { from: a, to: b, text: unit, start: a + unit.length, end: a + unit.length };
  return perLine(s, a, b, (l) => (l ? unit + l : l));
}

/** By the names lib/highlight.ts gives a language. */
const LINE: Record<string, string> = { js: "//", json: "//", c: "//", java: "//", go: "//", rust: "//", py: "#", sh: "#", yaml: "#", sql: "--" };
const AROUND: Record<string, [string, string]> = { css: ["/*", "*/"], html: ["<!--", "-->"], md: ["<!--", "-->"] };

/** Comment the lines out, or back in when every one of them already is. Null where the language has no comments. */
export function toggleComment(s: string, a: number, b: number, lang: string | null): Edit | null {
  const mark = lang ? LINE[lang] : undefined, pair = lang ? AROUND[lang] : undefined;
  if (!mark && !pair) return null;
  const [open, close] = mark ? [mark, ""] : pair!;
  const probe = perLine(s, a, b, (l) => l), lines = probe.text.split("\n").filter((l) => l.trim());
  if (!lines.length) return null;
  const isOn = (l: string) => l.trimStart().startsWith(open) && (!close || l.trimEnd().endsWith(close));
  if (lines.every(isOn)) {
    return perLine(s, a, b, (l) => {
      if (!l.trim()) return l;
      const at = l.indexOf(open); let rest = l.slice(at + open.length).replace(/^ /, "");
      if (close) rest = rest.trimEnd().slice(0, -close.length).replace(/ $/, "");
      return l.slice(0, at) + rest;
    });
  }
  const depth = Math.min(...lines.map((l) => /^[ \t]*/.exec(l)![0].length));
  return perLine(s, a, b, (l) => (l.trim() ? `${l.slice(0, depth)}${open} ${l.slice(depth)}${close ? ` ${close}` : ""}` : l));
}

const PAIR: Record<string, string> = { "(": ")", "[": "]", "{": "}", '"': '"', "'": "'", "`": "`" };

/** A bracket or a quote typed over a selection goes around it. */
export function wrap(s: string, a: number, b: number, key: string): Edit | null {
  if (a === b || !PAIR[key]) return null;
  return { from: a, to: b, text: key + s.slice(a, b) + PAIR[key], start: a + 1, end: b + 1 };
}
