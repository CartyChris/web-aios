/* Colours for source code: the words of a program as spans with a class each, for the Code Studio
   editor and for every code block a model writes.

   PURE. One scanner and a small table per language, because the job is to help the eye, not to
   parse: a word is looked up, never understood. Two promises hold for any input, and the tests
   check both on random text. The text that comes out is the text that went in, escaped, so an
   editor can lay it exactly under the caret. And the scan only moves forward, one match at a
   time, so a long or hostile file costs no more than its length. */

export type TokenKind = "comment" | "string" | "number" | "keyword" | "literal" | "type" | "name" | "tag" | "attr" | "added" | "removed";
export interface Token { kind: TokenKind | null; text: string }

/** The class on the span. Short, because a file has thousands of them. */
export const TOKEN_CLASS: Record<TokenKind, string> = {
  comment: "tk-c", string: "tk-s", number: "tk-n", keyword: "tk-k", literal: "tk-l", type: "tk-t", name: "tk-f", tag: "tk-k", attr: "tk-t", added: "tk-a", removed: "tk-d",
};

const words = (s: string) => new Set(s.split(" "));

interface Spec {
  /** Sticky patterns tried in order at each place. */
  rules: Array<[RegExp, TokenKind | null]>;
  keywords?: Set<string>;
  literals?: Set<string>;
  /** SQL keywords are the same in any case. */
  anyCase?: boolean;
}

const WORD = /[A-Za-z_$\u00c0-\uffff][\w$\u00c0-\uffff]*/y;
const NUMBER = /(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d+)?)[a-zA-Z%]{0,4}/y;
const DQ = /"(?:\\[\s\S]|[^"\\\n])*(?:"|(?=\n)|$)/y;
const SQ = /'(?:\\[\s\S]|[^'\\\n])*(?:'|(?=\n)|$)/y;
/** A template or a multi-line string: to its end, or to the end of the text while it is being typed. */
const TICK = /`(?:\\[\s\S]|[^`\\])*(?:`|$)/y;
const SLASHES = /\/\/[^\n]*/y;
const BLOCK = /\/\*[\s\S]*?(?:\*\/|$)/y;
const HASH = /#[^\n]*/y;

const JS: Spec = {
  rules: [[SLASHES, "comment"], [BLOCK, "comment"], [TICK, "string"], [DQ, "string"], [SQ, "string"],
    // A regular expression only where a value can start: after ( , = : [ ! & | ? { } ; or a line's start.
    [/(?<=^|[(,=:[!&|?{};\n]\s{0,40})\/(?![*/])(?:\\.|\[(?:\\.|[^\]\\\n]){0,200}\]|[^/\\\n[]){1,400}\/[a-z]*/y, "string"]],
  keywords: words("abstract as asserts async await break case catch class const continue debugger declare default delete do else enum export extends finally for from function get if implements import in infer instanceof interface is keyof let namespace new of out override package private protected public readonly return satisfies set static super switch this throw try type typeof unique using var void while with yield"),
  literals: words("true false null undefined NaN Infinity"),
};
const C_LIKE = (keywords: string, literals = "true false null nullptr NULL nil"): Spec => ({
  rules: [[SLASHES, "comment"], [BLOCK, "comment"], [/^[ \t]*#[ \t]*\w+/my, "keyword"], [DQ, "string"], [/'(?:\\[\s\S]|[^'\\\n]){1,8}'/y, "string"], [TICK, "string"]],
  keywords: words(keywords), literals: words(literals),
});
const PY: Spec = {
  rules: [[HASH, "comment"], [/[rbfuRBFU]{0,2}"""[\s\S]*?(?:"""|$)/y, "string"], [/[rbfuRBFU]{0,2}'''[\s\S]*?(?:'''|$)/y, "string"],
    [/[rbfuRBFU]{1,2}"(?:\\[\s\S]|[^"\\\n])*(?:"|(?=\n)|$)/y, "string"], [/[rbfuRBFU]{1,2}'(?:\\[\s\S]|[^'\\\n])*(?:'|(?=\n)|$)/y, "string"],
    [DQ, "string"], [SQ, "string"], [/@[\w.]+/y, "type"]],
  keywords: words("and as assert async await break case class continue def del elif else except finally for from global if import in is lambda match nonlocal not or pass raise return try while with yield self"),
  literals: words("True False None"),
};
const SH: Spec = {
  rules: [[/(?<=^|\s)#[^\n]*/y, "comment"], [/"(?:\\[\s\S]|[^"\\])*(?:"|$)/y, "string"], [/'[^']*(?:'|$)/y, "string"], [/\$(?:\{[^}\n]*\}|\w+|[@#?*!$-])/y, "type"], [/(?<=\s)--?[A-Za-z][\w-]*/y, "attr"]],
  keywords: words("if then else elif fi for in do done while until case esac function select return exit local export readonly declare set unset source alias sudo cd echo printf read test trap exec eval"),
  literals: words("true false"),
};
const SQL: Spec = {
  rules: [[/--[^\n]*/y, "comment"], [BLOCK, "comment"], [/'(?:''|[^'])*(?:'|$)/y, "string"], [DQ, "string"]],
  keywords: words("select from where and or not in is between like ilike join left right inner outer full cross on using group by order having limit offset union all distinct as insert into values update set delete create table view index drop alter add column primary key foreign references unique default check constraint with recursive case when then else end exists asc desc over partition returning begin commit rollback grant revoke"),
  literals: words("null true false"), anyCase: true,
};
const CSS: Spec = {
  rules: [[BLOCK, "comment"], [DQ, "string"], [SQ, "string"], [/@[\w-]+/y, "keyword"], [/#[\da-fA-F]{3,8}\b/y, "number"], [/--[\w-]+/y, "type"], [/(?<=[;{\s]|^)[\w-]+(?=\s{0,20}:[^:{};\n]{0,400}[;}\n])/y, "attr"], [/[.#][A-Za-z_-][\w-]*/y, "name"], [/-?(?:\d+\.?\d*|\.\d+)(?:%|[a-z]{1,4})?\b/y, "number"], [/[A-Za-z_-][\w-]*/y, null]],
  literals: words("none auto inherit initial unset"),
};
const JSON_: Spec = {
  rules: [[SLASHES, "comment"], [BLOCK, "comment"], [/"(?:\\[\s\S]|[^"\\\n])*"(?=\s*:)/y, "attr"], [DQ, "string"], [/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y, "number"]],
  literals: words("true false null"),
};
const YAML: Spec = {
  rules: [[/(?<=^|\s)#[^\n]*/y, "comment"], [/(?<=^[ \t]{0,80}(?:- )?)[\w./-]+(?=[ \t]{0,20}:(?:\s|$))/my, "attr"], [/^[ \t]*\[\[?[^\]\n]+\]\]?/my, "keyword"], [/(?<=^[ \t]{0,80})[\w.-]+(?=[ \t]{0,20}=)/my, "attr"], [DQ, "string"], [SQ, "string"], [/[&*][\w-]+/y, "type"]],
  literals: words("true false null yes no on off"),
};
const DIFF: Spec = { rules: [[/^@@[^\n]*/my, "type"], [/^(?:\+\+\+|---|diff |index )[^\n]*/my, "comment"], [/^\+[^\n]*/my, "added"], [/^-[^\n]*/my, "removed"], [/[^\n]+/y, null]] };
const MD: Spec = {
  rules: [[/^#{1,6} [^\n]*/my, "keyword"], [/^```[^\n]*/my, "comment"], [/`[^`\n]+`/y, "string"], [/\*\*[^*\n]+\*\*/y, "type"], [/^[ \t]*(?:[-*+]|\d+\.)(?= )/my, "number"], [/^>[^\n]*/my, "comment"], [/\[[^\]\n]{0,300}\]\([^)\n]{0,600}\)/y, "name"], [/[^\n`*[]+/y, null]],
};

const SPECS: Record<string, Spec> = {
  js: JS, py: PY, sh: SH, sql: SQL, css: CSS, json: JSON_, yaml: YAML, diff: DIFF, md: MD,
  c: C_LIKE("alignas alignof asm auto bool break case catch char class concept const constexpr consteval continue co_await co_return co_yield decltype default delete do double else enum explicit export extern final float for friend goto if inline int long mutable namespace new noexcept operator override private protected public register requires return short signed sizeof static static_assert struct switch template this thread_local throw try typedef typeid typename union unsigned using virtual void volatile wchar_t while"),
  java: C_LIKE("abstract as async await base boolean break byte case catch char class const continue data default delegate do double else enum event explicit extends final finally fixed float for foreach fun get if implements implicit import in init instanceof int interface internal is let lock long namespace native new object operator out override package params private protected public readonly record ref return sealed set short sizeof static struct super switch synchronized this throw throws transient try typeof uint ulong using val var virtual void volatile when where while yield guard func extension mutating self some any protocol"),
  go: C_LIKE("break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var string int int64 float64 bool byte error", "true false nil iota"),
  rust: { ...C_LIKE("as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type union unsafe use where while yield", "true false None Some Ok Err"), rules: [[SLASHES, "comment"], [BLOCK, "comment"], [DQ, "string"], [/'(?:\\.[^']{0,8}|[^'\\\n])'/y, "string"], [/'[a-z_]\w*/y, "type"], [/#!?\[[^\]\n]*\]/y, "type"], [/\w+!(?=[([{])/y, "name"]] },
};

const ALIAS: Record<string, string> = {
  javascript: "js", jsx: "js", mjs: "js", cjs: "js", ts: "js", tsx: "js", typescript: "js", mts: "js", cts: "js", node: "js",
  python: "py", python3: "py", bash: "sh", shell: "sh", zsh: "sh", console: "sh", sql: "sql", scss: "css", less: "css", json5: "json", jsonc: "json", webmanifest: "json",
  yml: "yaml", toml: "yaml", ini: "yaml", env: "yaml", patch: "diff", markdown: "md", mdx: "md",
  h: "c", cpp: "c", cc: "c", cxx: "c", hpp: "c", "c++": "c", glsl: "c", wgsl: "c", frag: "c", vert: "c", objc: "c", m: "c",
  cs: "java", csharp: "java", "c#": "java", kotlin: "java", kt: "java", swift: "java", dart: "java", scala: "java", php: "java", gd: "py", gdscript: "py", ruby: "py", rb: "py", golang: "go", rs: "rust",
  html: "html", htm: "html", xml: "html", svg: "html", vue: "html", svelte: "html",
};

/** The table to use for a fence's language or a file's extension; null for one it does not know. */
export function languageOf(name: string): string | null {
  const n = name.trim().toLowerCase();
  const key = ALIAS[n] ?? n;
  return key === "html" || Object.hasOwn(SPECS, key) ? key : null;
}
export const languageForPath = (path: string): string | null => {
  const base = (path.split("/").pop() ?? "").toLowerCase();
  if (base === "dockerfile" || base === "makefile") return "sh";
  return base.includes(".") ? languageOf(base.slice(base.lastIndexOf(".") + 1)) : null;
};

function scan(src: string, spec: Spec, out: Token[]): void {
  const push = (kind: TokenKind | null, text: string) => {
    const last = out.at(-1);
    if (last && last.kind === kind) last.text += text; else out.push({ kind, text });
  };
  const has = (set: Set<string> | undefined, w: string) => Boolean(set?.has(spec.anyCase ? w.toLowerCase() : w));
  let at = 0;
  next: while (at < src.length) {
    for (const [re, kind] of spec.rules) {
      re.lastIndex = at;
      const m = re.exec(src);
      if (!m || !m[0]) continue;
      push(kind === null && has(spec.literals, m[0]) ? "literal" : kind, m[0]);
      at += m[0].length;
      continue next;
    }
    WORD.lastIndex = at;
    const w = WORD.exec(src)?.[0];
    if (w) {
      at += w.length;
      if (has(spec.keywords, w)) push("keyword", w);
      else if (has(spec.literals, w)) push("literal", w);
      else if (src[at] === "(") push("name", w);
      else if (!spec.anyCase && spec.keywords && /^[A-Z][a-z]/.test(w)) push("type", w);
      else push(null, w);
      continue;
    }
    if (spec.keywords) {
      NUMBER.lastIndex = at;
      const n = NUMBER.exec(src)?.[0];
      if (n) { push("number", n); at += n.length; continue; }
    }
    push(null, src[at]); at++;
  }
}

/** HTML is three languages: its own tags, and what stands in <script> and <style>. */
function scanHtml(src: string, out: Token[]): void {
  const PIECE = /<!--[\s\S]*?(?:-->|$)|<\/?[A-Za-z][^\s/>]*|<![^>]*>?/g;
  const low = src.toLowerCase();
  let at = 0;
  const plain = (to: number) => { if (to > at) out.push({ kind: null, text: src.slice(at, to) }); at = to; };
  for (;;) {
    PIECE.lastIndex = at;
    const m = PIECE.exec(src);
    if (!m) break;
    plain(m.index);
    at = m.index + m[0].length;
    if (!/^<\/?[A-Za-z]/.test(m[0])) { out.push({ kind: "comment", text: m[0] }); continue; }
    out.push({ kind: "tag", text: m[0] });
    // The attributes, up to the closing >.
    const ATTR = /\s+|[^\s=>"'/]+|=|"[^"]*(?:"|$)|'[^']*(?:'|$)|\/?>|\//y;
    while (at < src.length) {
      ATTR.lastIndex = at;
      const a = ATTR.exec(src)?.[0] ?? src[at];
      at += a.length;
      const end = a === ">" || a === "/>";
      out.push({ kind: end ? "tag" : /^["']/.test(a) ? "string" : /^[^\s=/]/.test(a) ? "attr" : null, text: a });
      if (end) break;
    }
    const inner = /^<(script|style)$/i.exec(m[0])?.[1].toLowerCase();
    if (!inner || out.at(-1)?.text !== ">") continue;
    const close = low.indexOf(`</${inner}`, at);
    const body = src.slice(at, close < 0 ? src.length : close);
    if (body) scan(body, inner === "script" ? JS : CSS, out);
    at += body.length;
  }
  plain(src.length);
}

export function tokenize(src: string, lang: string | null): Token[] {
  const key = lang === null ? null : languageOf(lang), out: Token[] = [];
  if (!src) return out;
  if (key === null) return [{ kind: null, text: src }];
  if (key === "html") scanHtml(src, out); else scan(src, SPECS[key], out);
  return out;
}

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
export const escapeHtml = (s: string): string => s.replace(/[&<>"]/g, (c) => ESC[c]);

/** Longer than this is left uncoloured: laying out tens of thousands of spans is what would be slow. */
export const MAX_HIGHLIGHT = 120_000;

/** Source as HTML: escaped text, with a span around each coloured word. */
export function highlightHtml(src: string, lang: string | null): string {
  if (src.length > MAX_HIGHLIGHT) return escapeHtml(src);
  return tokenize(src, lang).map((t) => (t.kind === null ? escapeHtml(t.text) : `<span class="${TOKEN_CLASS[t.kind]}">${escapeHtml(t.text)}</span>`)).join("");
}
