/* Markdown to HTML, for everything a model or a person writes here.

   PURE, and safe by construction: every character of the source is escaped before it reaches the
   output, the only tags are the ones written in this file, and a link keeps its address only when
   it is http, https or mailto. A picture becomes a link, because a page that loads one tells its
   server that the answer was read.

   It covers what models actually send: headings, paragraphs, nested and numbered lists, task lists,
   tables, quotes and callouts, code with colours, rules, bold, italic, struck text, links, and
   formulas between $$, \[ \] or \( \). An answer is drawn while it is still arriving, so a code
   fence, a table or a list that has not ended yet is drawn as far as it goes. */

import { escapeHtml as esc, highlightHtml, languageOf } from "./highlight";
import { latexToMathML } from "./office/mathml";

/** Counts the task boxes, so that ticking the third one can find the third one in the source. */
interface Ctx { tasks: number }

/** Quotes in lists in quotes: deeper than any real text, and short of the stack. */
const MAX_DEPTH = 12;

const FENCE = /^([ \t]*)(`{3,}|~{3,})\s*([^`\n]*)$/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}>/;
const ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])(?:[ \t]+(.*)|[ \t]*)$/;
const DELIM = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
const CALLOUT = /^\[!(note|tip|important|warning|caution)\][ \t]*$/i;

const width = (s: string) => { let n = 0; for (const c of s) n += c === "\t" ? 4 - (n % 4) : 1; return n; };
const indentOf = (line: string) => width(/^[ \t]*/.exec(line)![0]);
/** The line without its first `n` columns of space. */
const dedent = (line: string, n: number) => {
  let i = 0, col = 0;
  while (i < line.length && col < n && (line[i] === " " || line[i] === "\t")) { col += line[i] === "\t" ? 4 - (col % 4) : 1; i++; }
  return " ".repeat(Math.max(0, col - n)) + line.slice(i);
};
const blank = (line: string | undefined) => line === undefined || !line.trim();

/** A formula; its own source when it cannot be read, as in an answer still being written. */
function formula(tex: string, block: boolean): string {
  try { return block ? `<div class="os-math">${latexToMathML(tex, { display: true })}</div>` : latexToMathML(tex); } catch { return `<code>${esc(tex)}</code>`; }
}

const SAFE_HREF = /^(?:https?:\/\/|mailto:)[^\s]+$/i;
const anchor = (href: string, html: string) => `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer nofollow">${html}</a>`;

/** The words of one paragraph, heading or cell. */
export function inline(src: string, depth = 0): string {
  const kept: string[] = [];
  const keep = (html: string) => `\uE000${kept.push(html) - 1}\uE001`;
  let text = src.replace(/[\uE000\uE001]/g, "");
  // What must not be read as anything else is taken out first: code, formulas, escapes, links.
  text = text.replace(/(`+)(?!`)([\s\S]{0,4000}?[^`])\1(?!`)/g, (_m, _t, code: string) => keep(`<code>${esc(/^ .* $/.test(code) && code.trim() ? code.slice(1, -1) : code)}</code>`));
  text = text.replace(/\\\(([\s\S]{1,2000}?)\\\)/g, (_m, tex: string) => keep(formula(tex, false)));
  text = text.replace(/\\([\\`*_{}[\]()#+\-.!|~>$<&"])/g, (_m, c: string) => keep(esc(c)));
  text = text.replace(/<((?:https?:\/\/|mailto:)[^\s<>]{1,2000})>/gi, (_m, url: string) => keep(anchor(url, esc(url.replace(/^mailto:/i, "")))));
  if (depth < 3) {
    text = text.replace(/(!?)\[((?:[^[\]]|\[[^[\]]{0,300}\]){0,1000})\]\(\s{0,9}<?((?:[^\s()<>]|\([^\s()]{0,400}\)){1,2000})>?(?:\s{1,9}(?:"[^"]{0,300}"|'[^']{0,300}'))?\s{0,9}\)/g, (m, pic: string, label: string, url: string) =>
      (SAFE_HREF.test(url) ? keep(anchor(url, `${inline(label || url, depth + 1)}${pic ? " (picture)" : ""}`)) : m));
  }
  text = text.replace(/(?<![\w/@.=])https?:\/\/[^\s<>"'`\uE000\uE001|]{1,2000}/gi, (m) => {
    // The full stop or bracket after an address is the sentence's, unless the address opened it.
    let url = m.replace(/[.,;:!?*_~]+$/, "");
    while (url.endsWith(")") && (url.match(/\)/g) ?? []).length > (url.match(/\(/g) ?? []).length) url = url.slice(0, -1).replace(/[.,;:!?*_~]+$/, "");
    return keep(anchor(url, esc(url))) + m.slice(url.length);
  });
  text = esc(text)
    .replace(/\*\*\*(?=\S)([^\n]{0,1000}?\S)\*\*\*/g, "<strong><em>$1</em></strong>")
    .replace(/\*\*(?=\S)([^\n]{0,2000}?[^\s*])\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^\w])__(?=\S)([^\n]{0,1000}?\S)__(?![\w]|\.\w)/g, "$1<strong>$2</strong>")
    .replace(/(^|[^\w*\\])\*(?=[^\s*])([^*\n]{0,1000}?[^\s*])\*(?![\w*])/g, "$1<em>$2</em>")
    .replace(/(^|[^\w_])_(?=[^\s_])([^_\n]{0,1000}?[^\s_])_(?![\w_])/g, "$1<em>$2</em>")
    .replace(/(^|[^*])\*(?=[^\s*])([^*\n]{0,1000}?[^\s*])\*(?!\*)/g, "$1<em>$2</em>")
    .replace(/~~(?=\S)([^\n]{0,1000}?\S)~~/g, "<del>$1</del>")
    .replace(/(?: {2,})?\n/g, "<br>");
  // A kept piece can hold another (a link's words), so this goes on until none is left.
  for (let i = 0; i < 6 && text.includes("\uE000"); i++) text = text.replace(/\uE000(\d+)\uE001/g, (_m, n: string) => kept[Number(n)] ?? "");
  return text;
}

/** The cells of a table row. A \| and a | inside `code` belong to the cell. */
function cells(line: string): string[] {
  const s = line.trim().replace(/^\|/, ""), out: string[] = [];
  let cur = "", code = false;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\" && s[i + 1] === "|") { cur += "|"; i++; continue; }
    if (s[i] === "`") code = !code && s.indexOf("`", i + 1) > 0;
    if (s[i] === "|" && !code) { out.push(cur.trim()); cur = ""; } else cur += s[i];
  }
  if (cur.trim() || !s.endsWith("|")) out.push(cur.trim());
  return out;
}

const isTable = (lines: string[], i: number) => lines[i].includes("|") && lines[i + 1] !== undefined && lines[i + 1].includes("-") && DELIM.test(lines[i + 1]) && cells(lines[i]).length === cells(lines[i + 1]).length;

function table(lines: string[], from: number): { html: string; next: number } {
  const align = cells(lines[from + 1]).map((c) => (/^:-+:$/.test(c) ? "center" : /-:$/.test(c) ? "right" : ""));
  const row = (line: string, tag: "th" | "td") => {
    const got = cells(line);
    return `<tr>${align.map((a, i) => `<${tag}${a ? ` style="text-align:${a}"` : ""}>${inline(got[i] ?? "").replace(/&lt;br\s*\/?&gt;/gi, "<br>")}</${tag}>`).join("")}</tr>`;
  };
  let i = from + 2;
  const body: string[] = [];
  while (i < lines.length && !blank(lines[i]) && lines[i].includes("|") && !FENCE.test(lines[i])) body.push(row(lines[i++], "td"));
  return { html: `<table><thead>${row(lines[from], "th")}</thead>${body.length ? `<tbody>${body.join("")}</tbody>` : ""}</table>`, next: i };
}

function code(text: string, info: string): string {
  const lang = /^[\w+#.-]+/.exec(info.trim())?.[0] ?? "";
  return `<pre class="os-pre" data-lang="${esc(lang)}"><code>${highlightHtml(text, languageOf(lang) ? lang : null)}</code></pre>`;
}

function list(lines: string[], from: number, ctx: Ctx, depth: number): { html: string; next: number } {
  const first = ITEM.exec(lines[from])!, base = indentOf(lines[from]), ordered = /\d/.test(first[2]);
  const items: string[][] = [];
  let i = from, loose = false;
  while (i < lines.length) {
    const line = lines[i], m = ITEM.exec(line);
    if (blank(line)) {
      // A blank line ends the list unless what follows is another item or belongs to this one.
      let j = i + 1;
      while (j < lines.length && blank(lines[j])) j++;
      const nextItem = j < lines.length ? ITEM.exec(lines[j]) : null;
      if (j >= lines.length || !(indentOf(lines[j]) > base + 1 || (nextItem && indentOf(lines[j]) >= base && /\d/.test(nextItem[2]) === ordered && !RULE.test(lines[j])))) break;
      if (indentOf(lines[j]) <= base + 1) loose = true;
      items.at(-1)!.push(...Array<string>(j - i).fill(""));
      i = j; continue;
    }
    if (m && indentOf(line) < base + 2 && !RULE.test(line)) {
      if (indentOf(line) < base || /\d/.test(m[2]) !== ordered) break;
      items.push([m[3] ?? ""]);
    } else if (indentOf(line) > base || (!HEADING.test(line) && !FENCE.test(line) && !QUOTE.test(line) && !RULE.test(line) && !blank(lines[i - 1]))) {
      items.at(-1)!.push(dedent(line, m && indentOf(line) < base + first[2].length + 1 ? indentOf(line) : base + first[2].length + 1));
    } else break;
    i++;
  }
  const html = items.map((body) => {
    while (body.length > 1 && blank(body.at(-1))) body.pop();
    const box = /^\[([ xX])\](?:\s+|$)/.exec(body[0]);
    const n = box ? ctx.tasks++ : -1;
    if (box) body[0] = body[0].slice(box[0].length);
    const inner = blocks(body, ctx, depth + 1);
    // One line of words needs no paragraph around it.
    const html = loose ? inner.join("") : inner.map((b) => (/^<p>[\s\S]*<\/p>$/.test(b) ? b.slice(3, -4) : b)).join("");
    return box ? `<li class="os-task"><input type="checkbox" data-task="${n}"${box[1] === " " ? "" : " checked"} disabled><span>${html}</span></li>` : `<li>${html}</li>`;
  }).join("");
  const start = ordered ? Number.parseInt(first[2], 10) : 1;
  return { html: ordered ? `<ol${start === 1 ? "" : ` start="${start}"`}>${html}</ol>` : `<ul>${html}</ul>`, next: i };
}

function blocks(lines: string[], ctx: Ctx, depth: number): string[] {
  const out: string[] = [];
  if (depth > MAX_DEPTH) return [`<p>${inline(lines.join("\n"))}</p>`];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (blank(line)) { i++; continue; }

    const fence = FENCE.exec(line);
    if (fence) {
      const end = new RegExp(`^[ \\t]*${fence[2][0]}{${fence[2].length},}\\s*$`), body: string[] = [];
      i++;
      while (i < lines.length && !end.test(lines[i])) body.push(dedent(lines[i++], width(fence[1])));
      i++;
      out.push(code(body.join("\n"), fence[3]));
      continue;
    }

    const open = /^\s*(\$\$|\\\[)/.exec(line);
    if (open) {
      const close = open[1] === "$$" ? "$$" : "\\]", from = line.indexOf(open[1]) + open[1].length;
      let tex = line.slice(from), j = i, at = tex.indexOf(close);
      while (at < 0 && j + 1 < lines.length && j - i < 60 && !blank(lines[j + 1])) { tex += `\n${lines[++j]}`; at = tex.indexOf(close); }
      if (at >= 0 && !tex.slice(at + close.length).trim()) { out.push(formula(tex.slice(0, at), true)); i = j + 1; continue; }
    }

    const h = HEADING.exec(line);
    if (h) { out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); i++; continue; }
    if (RULE.test(line)) { out.push("<hr>"); i++; continue; }

    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && (QUOTE.test(lines[i]) || (!blank(lines[i]) && !blank(body.at(-1)) && !ITEM.test(lines[i]) && !FENCE.test(lines[i]) && !HEADING.test(lines[i])))) body.push(lines[i++].replace(/^ {0,3}> ?/, ""));
      const kind = CALLOUT.exec(body[0] ?? "")?.[1].toLowerCase();
      const inner = blocks(kind ? body.slice(1) : body, ctx, depth + 1).join("");
      out.push(kind ? `<blockquote class="os-callout" data-kind="${kind}"><div class="os-callout-title">${kind[0].toUpperCase()}${kind.slice(1)}</div>${inner}</blockquote>` : `<blockquote>${inner}</blockquote>`);
      continue;
    }

    if (isTable(lines, i)) { const t = table(lines, i); out.push(t.html); i = t.next; continue; }
    if (ITEM.test(line)) { const l = list(lines, i, ctx, depth); out.push(l.html); i = Math.max(l.next, i + 1); continue; }

    const words: string[] = [line.trim()];
    i++;
    while (i < lines.length && !blank(lines[i]) && !FENCE.test(lines[i]) && !HEADING.test(lines[i]) && !RULE.test(lines[i]) && !QUOTE.test(lines[i]) && !isTable(lines, i) && !/^\s*(?:\$\$|\\\[)/.test(lines[i])
      // A number starts a list in the middle of a paragraph only when it is 1: "in\n1984. Then" is prose.
      && !(ITEM.test(lines[i]) && /^\s*(?:[-*+]|1[.)])\s+\S/.test(lines[i]))) words.push(lines[i++].trim());
    out.push(`<p>${inline(words.join("\n"))}</p>`);
  }
  return out;
}

/** The text as blocks of HTML, top to bottom. An answer grows at its end, so all but the last of
 *  them stay the same from one word to the next and need not be drawn again. */
export const mdBlocks = (src: string): string[] => blocks(src.replace(/\r\n?/g, "\n").split("\n"), { tasks: 0 }, 0);

export const mdToHtml = (src: string): string => mdBlocks(src).join("\n");

/** The source with its `n`th task box ticked or cleared; the same text when there is no such box. */
export function toggleTask(src: string, n: number): string {
  const lines = src.split("\n");
  let seen = 0, fence: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const bare = lines[i].replace(/^[\s>]*/, ""), f = /^(`{3,}|~{3,})/.exec(bare)?.[1];
    if (fence) { if (f && f[0] === fence[0] && f.length >= fence.length && !bare.slice(f.length).trim()) fence = null; continue; }
    if (f) { fence = f; continue; }
    const m = /^([\s>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)+\[)([ xX])(\](?:\s|$))/.exec(lines[i]);
    if (m && seen++ === n) { lines[i] = m[1] + (m[2] === " " ? "x" : " ") + lines[i].slice(m[1].length + 1); return lines.join("\n"); }
  }
  return src;
}
