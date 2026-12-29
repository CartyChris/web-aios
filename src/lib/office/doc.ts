/* ────────────────────────────────────────────────────────────────────────────
   Writer's document model, and its trips in and out of real formats.

   One small block model sits between the editor and every format, so each
   format is written once and every pair converts through it:

     editor HTML  -> Doc  (in the app, with the browser's DOM)
     Markdown     <-> Doc
     .docx        <-> Doc (Office Open XML, WordprocessingML)
     .odt          <-> Doc (OpenDocument text, LibreOffice's own format)
     HTML          <-  Doc (clean, standalone, for export and print)

   Kept deliberately to what a person writes -- headings, paragraphs with
   alignment, bold/italic/underline/strike/code/links/colour, lists (nested by
   level), quotes, code blocks, tables, images, rules and page breaks -- so
   every construct round-trips instead of half the features being lossy.

   PURE. Zip entries are returned for lib/zip.ts; importers take the unzipped
   parts, so tests run without a browser.
   ──────────────────────────────────────────────────────────────────────────── */

import { escapeXml, parseXml, all, kids, child, attr, textOf, local, type XNode } from "./xml";
import { COMMENT_ID, commentMarks, docxCommentParts, docxComments, odtAnnotation, odtComment, type Comment } from "./comments";
import { DEFAULT_PAGE, docxHeaderPart, docxPage, docxSection, odtPage, odtPageStyles, pageCss, type PageSetup } from "./page";
import type { ZipEntry } from "../zip";

export interface Run {
  text: string;
  b?: boolean;
  i?: boolean;
  u?: boolean;
  s?: boolean;
  code?: boolean;
  href?: string;
  /** #rrggbb */
  color?: string;
  /** Ids of the comments on this text (Doc.comments). */
  cm?: string[];
}

export type Align = "left" | "center" | "right" | "justify";
export interface ListItem { runs: Run[]; level: number }

export type Block =
  | { t: "h"; level: 1 | 2 | 3 | 4; runs: Run[]; align?: Align }
  | { t: "p"; runs: Run[]; align?: Align }
  | { t: "quote"; runs: Run[] }
  | { t: "code"; text: string }
  | { t: "list"; ordered: boolean; items: ListItem[] }
  | { t: "table"; rows: Run[][][] }
  | { t: "img"; src: string; alt: string; w?: number; h?: number }
  | { t: "hr" }
  | { t: "pagebreak" };

export interface Doc {
  title: string;
  blocks: Block[];
  /** Absent until someone sets the page up; DEFAULT_PAGE is what they see until then. */
  page?: PageSetup;
  comments?: Comment[];
}

export const plain = (runs: Run[]): string => runs.map((r) => r.text).join("");

export function docText(doc: Doc): string {
  return doc.blocks
    .map((b) => {
      switch (b.t) {
        case "h": case "p": case "quote": return plain(b.runs);
        case "code": return b.text;
        case "list": return b.items.map((it) => plain(it.runs)).join("\n");
        case "table": return b.rows.map((r) => r.map(plain).join("\t")).join("\n");
        case "img": return b.alt;
        default: return "";
      }
    })
    .filter(Boolean)
    .join("\n\n");
}

export function wordCount(doc: Doc): { words: number; chars: number } {
  const t = docText(doc);
  const words = t.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
  return { words, chars: t.replace(/\s/g, "").length };
}

/* ── base64 (images travel as data: URLs) ────────────────────────────────── */

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    s += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (i + 1 < bytes.length ? B64[(n >> 6) & 63] : "=") + (i + 2 < bytes.length ? B64[n & 63] : "=");
  }
  return s;
}

export function fromBase64(s: string): Uint8Array {
  const clean = s.replace(/[^A-Za-z0-9+/]/g, "");
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const n = (B64.indexOf(clean[i]) << 18) | (B64.indexOf(clean[i + 1]) << 12) | ((B64.indexOf(clean[i + 2]) & 63) << 6) | (B64.indexOf(clean[i + 3]) & 63);
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length && clean[i + 2] !== undefined) out[o++] = (n >> 8) & 255;
    if (o < out.length && clean[i + 3] !== undefined) out[o++] = n & 255;
  }
  return out;
}

export function parseDataUrl(src: string): { mime: string; bytes: Uint8Array } | null {
  const m = /^data:(image\/(?:png|jpeg|gif|webp|svg\+xml));base64,(.*)$/s.exec(src);
  return m ? { mime: m[1], bytes: fromBase64(m[2]) } : null;
}

/** Display size in px, capped at 600 wide with the proportions kept; 480 x 317 when unknown. */
export function imgSize(b: { w?: number; h?: number }): [number, number] {
  const w = Math.min(600, b.w ?? 480);
  const h = b.h && b.w ? Math.round((b.h * w) / b.w) : Math.round(w * 0.66);
  return [w, Math.max(1, h)];
}

/** The picture formats a browser shows, by file extension. */
export const MIME_OF: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };

/** A picture from a package as a block, or a line of text in its place when no browser can show
 *  the format (Word's .emf and .wmf), so the reader knows something was there. */
function pictureBlock(files: Map<string, string | Uint8Array>, path: string, alt: string, w: number, h: number): Block | null {
  const bytes = files.get(path);
  if (!bytes || typeof bytes === "string") return null;
  const mime = MIME_OF[path.split(".").pop()?.toLowerCase() ?? ""];
  if (!mime) return { t: "p", runs: [{ text: `[image: ${alt}]`, i: true }] };
  return { t: "img", src: `data:${mime};base64,${toBase64(bytes)}`, alt, ...(w > 0 && h > 0 ? { w, h } : {}) };
}

const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpeg", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg" };

/* ── Markdown ────────────────────────────────────────────────────────────── */

function mdInline(runs: Run[]): string {
  return runs
    .map((r) => {
      let t = r.code ? `\`${r.text}\`` : r.text.replace(/([\\*_`[\]~])/g, "\\$1");
      if (!r.code) {
        if (r.b) t = `**${t}**`;
        if (r.i) t = `*${t}*`;
        if (r.s) t = `~~${t}~~`;
      }
      if (r.href) t = `[${t}](${r.href})`;
      return t;
    })
    .join("");
}

export function toMarkdown(doc: Doc): string {
  const out: string[] = [];
  for (const b of doc.blocks) {
    switch (b.t) {
      case "h": out.push(`${"#".repeat(b.level)} ${mdInline(b.runs)}`); break;
      case "p": out.push(mdInline(b.runs)); break;
      case "quote": out.push(`> ${mdInline(b.runs)}`); break;
      case "code": out.push("```\n" + b.text + "\n```"); break;
      case "list": out.push(b.items.map((it, i) => `${"  ".repeat(it.level)}${b.ordered ? `${i + 1}.` : "-"} ${mdInline(it.runs)}`).join("\n")); break;
      case "table": {
        if (!b.rows.length) break;
        const w = Math.max(...b.rows.map((r) => r.length));
        const row = (r: Run[][]) => `| ${Array.from({ length: w }, (_, j) => mdInline(r[j] ?? []).replace(/\|/g, "\\|")).join(" | ")} |`;
        out.push([row(b.rows[0]), `|${" --- |".repeat(w)}`, ...b.rows.slice(1).map(row)].join("\n"));
        break;
      }
      case "img": out.push(`![${b.alt}](${b.src.startsWith("data:") ? "embedded-image" : b.src})`); break;
      case "hr": out.push("---"); break;
      case "pagebreak": out.push("<div style=\"page-break-after: always\"></div>"); break;
    }
  }
  return out.join("\n\n") + "\n";
}

/** Inline Markdown: **bold**, *italic* or _italic_, ~~strike~~, `code`, [text](url), backslash escapes. */
export function parseInline(src: string): Run[] {
  const runs: Run[] = [];
  const push = (text: string, fmt: Omit<Run, "text">) => {
    if (!text) return;
    const last = runs[runs.length - 1];
    if (last && JSON.stringify({ ...last, text: "" }) === JSON.stringify({ ...fmt, text: "" })) last.text += text;
    else runs.push({ text, ...fmt });
  };
  const walk = (s: string, fmt: Omit<Run, "text">) => {
    let i = 0, buf = "";
    const flush = () => { push(buf, fmt); buf = ""; };
    while (i < s.length) {
      const rest = s.slice(i);
      if (s[i] === "\\" && i + 1 < s.length) { buf += s[i + 1]; i += 2; continue; }
      let m: RegExpExecArray | null;
      if ((m = /^`([^`]+)`/.exec(rest))) { flush(); push(m[1], { ...fmt, code: true }); i += m[0].length; continue; }
      if ((m = /^\[([^\]]+)\]\(([^)\s]+)\)/.exec(rest))) { flush(); walk(m[1], { ...fmt, href: m[2] }); i += m[0].length; continue; }
      if (rest.startsWith("**") && (m = closeStrong(rest))) { flush(); walk(m[1], { ...fmt, b: true }); i += m[0].length; continue; }
      if ((m = /^__(.+?)__/.exec(rest))) { flush(); walk(m[1], { ...fmt, b: true }); i += m[0].length; continue; }
      if ((m = /^~~(.+?)~~/.exec(rest))) { flush(); walk(m[1], { ...fmt, s: true }); i += m[0].length; continue; }
      if ((m = /^\*(?!\s)(.+?)\*/.exec(rest)) || (m = /^_(?!\s)(.+?)_(?![A-Za-z0-9])/.exec(rest))) { flush(); walk(m[1], { ...fmt, i: true }); i += m[0].length; continue; }
      buf += s[i++];
    }
    flush();
  };
  walk(src, {});
  return runs;
}

/** "**...**" whose inside has balanced single asterisks, so "**a *b***" is
 *  bold around an italic rather than bold stopping at the first "**". */
function closeStrong(rest: string): RegExpExecArray | null {
  for (let k = rest.indexOf("**", 3); k > 0; k = rest.indexOf("**", k + 1)) {
    const inner = rest.slice(2, k);
    if (!inner.trim()) continue;
    const stars = (inner.replace(/\\\*/g, "").match(/\*/g) ?? []).length;
    if (stars % 2 === 0) {
      const m = [rest.slice(0, k + 2), inner] as unknown as RegExpExecArray;
      return m;
    }
  }
  return null;
}

export function fromMarkdown(md: string, title = "Untitled"): Doc {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let para: string[] = [];
  const flushPara = () => { if (para.length) { blocks.push({ t: "p", runs: parseInline(para.join(" ")) }); para = []; } };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m: RegExpExecArray | null;
    if (/^```/.test(line)) {
      flushPara();
      const body: string[] = [];
      while (++i < lines.length && !/^```/.test(lines[i])) body.push(lines[i]);
      blocks.push({ t: "code", text: body.join("\n") });
      continue;
    }
    if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) { flushPara(); blocks.push({ t: "h", level: Math.min(4, m[1].length) as 1 | 2 | 3 | 4, runs: parseInline(m[2].trim()) }); continue; }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { flushPara(); blocks.push({ t: "hr" }); continue; }
    if ((m = /^>\s?(.*)$/.exec(line))) { flushPara(); blocks.push({ t: "quote", runs: parseInline(m[1]) }); continue; }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      flushPara();
      const ordered = /^\s*\d+[.)]/.test(line);
      const items: ListItem[] = [];
      while (i < lines.length && (m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]))) {
        items.push({ level: Math.min(4, Math.floor(m[1].replace(/\t/g, "  ").length / 2)), runs: parseInline(m[3]) });
        i++;
      }
      i--;
      blocks.push({ t: "list", ordered, items });
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1] ?? "")) {
      flushPara();
      const cells = (l: string) => l.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => parseInline(c.trim().replace(/\\\|/g, "|")));
      const rows = [cells(line)];
      i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
      i--;
      blocks.push({ t: "table", rows });
      continue;
    }
    if (!line.trim()) { flushPara(); continue; }
    para.push(line.trim());
  }
  flushPara();
  return { title, blocks };
}

/* ── HTML (export) ───────────────────────────────────────────────────────── */

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const safeHref = (h: string) => (/^(https?:|mailto:|#)/i.test(h) ? h : "#");

function htmlRuns(runs: Run[], comments: boolean): string {
  return runs
    .map((r) => {
      let t = esc(r.text).replace(/\n/g, "<br>");
      if (r.code) t = `<code>${t}</code>`;
      if (r.b) t = `<strong>${t}</strong>`;
      if (r.i) t = `<em>${t}</em>`;
      if (r.u) t = `<u>${t}</u>`;
      if (r.s) t = `<s>${t}</s>`;
      if (r.color && /^#[0-9a-f]{6}$/i.test(r.color)) t = `<span style="color:${r.color}">${t}</span>`;
      if (r.href) t = `<a href="${esc(safeHref(r.href))}">${t}</a>`;
      // For the editor only: a page for other people does not carry the notes made on it.
      if (comments) for (const id of r.cm ?? []) if (COMMENT_ID.test(id)) t = `<span data-comment="${id}">${t}</span>`;
      return t;
    })
    .join("");
}

export function toHtml(doc: Doc, opts: { standalone?: boolean } = {}): string {
  const al = (a?: Align) => (a && a !== "left" ? ` style="text-align:${a}"` : "");
  const runsHtml = (runs: Run[]) => htmlRuns(runs, !opts.standalone);
  const body = doc.blocks
    .map((b) => {
      switch (b.t) {
        case "h": return `<h${b.level}${al(b.align)}>${runsHtml(b.runs)}</h${b.level}>`;
        case "p": return `<p${al(b.align)}>${runsHtml(b.runs) || "<br>"}</p>`;
        case "quote": return `<blockquote>${runsHtml(b.runs)}</blockquote>`;
        case "code": return `<pre><code>${esc(b.text)}</code></pre>`;
        case "list": {
          const tag = b.ordered ? "ol" : "ul";
          return `<${tag}>${b.items.map((it) => `<li style="margin-left:${it.level * 1.5}em">${runsHtml(it.runs)}</li>`).join("")}</${tag}>`;
        }
        case "table": return `<table>${b.rows.map((r, i) => `<tr>${r.map((c) => `<${i ? "td" : "th"}>${runsHtml(c)}</${i ? "td" : "th"}>`).join("")}</tr>`).join("")}</table>`;
        case "img": return /^data:image\/(png|jpeg|gif|webp);base64,/.test(b.src) || /^https?:/.test(b.src) ? `<p><img src="${esc(b.src)}" alt="${esc(b.alt)}"${b.w ? ` width="${b.w}"` : ""}${b.w && b.h ? ` height="${b.h}"` : ""}></p>` : "";
        case "hr": return "<hr>";
        case "pagebreak": return `<div style="page-break-after:always"></div>`;
      }
    })
    .join("\n");
  if (!opts.standalone) return body;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(doc.title)}</title><style>body{font:16px/1.6 Georgia,serif;max-width:46em;margin:3em auto;padding:0 1em;color:#1a1a1a}h1,h2,h3,h4{font-family:system-ui,sans-serif;line-height:1.25}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:.3em .6em}blockquote{border-left:3px solid #ccc;margin-left:0;padding-left:1em;color:#555}pre{background:#f4f4f4;padding:1em;overflow:auto}img{max-width:100%}${doc.page ? pageCss(doc.page) : ""}</style></head><body>\n${body}\n</body></html>`;
}

/* ── .docx (WordprocessingML) ────────────────────────────────────────────── */

const W_NS = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"`;

export function toDocx(doc: Doc, opts: { when?: string } = {}): ZipEntry[] {
  const rels: string[] = [
    `<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`,
    `<Relationship Id="rIdNumbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>`,
  ];
  const page = doc.page ?? DEFAULT_PAGE;
  const lines = (["header", "footer"] as const).filter((k) => page[k]);
  for (const k of lines) rels.push(`<Relationship Id="rId${k}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${k}" Target="${k}1.xml"/>`);
  const media: ZipEntry[] = [];
  const mediaTypes = new Set<string>();
  let relN = 0;

  const marks = commentMarks(doc);
  const noteParts = marks.list.length ? docxCommentParts(marks.list, W_NS) : [];
  for (const n of noteParts) rels.push(`<Relationship Id="rId${n.kind}" Type="${n.kind === "comments" ? "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" : "http://schemas.microsoft.com/office/2011/relationships/commentsExtended"}" Target="${n.kind}.xml"/>`);

  const runXml = (r: Run, bold = false) =>
    (marks.before.get(r) ?? []).map((i) => `<w:commentRangeStart w:id="${i}"/>`).join("") + textXml(r, bold)
    + (marks.after.get(r) ?? []).map((i) => `<w:commentRangeEnd w:id="${i}"/><w:r><w:commentReference w:id="${i}"/></w:r>`).join("");
  const textXml = (r: Run, bold: boolean) => {
    const pr = [
      r.b || bold ? "<w:b/>" : "", r.i ? "<w:i/>" : "", r.u || r.href ? `<w:u w:val="single"/>` : "", r.s ? "<w:strike/>" : "",
      r.code ? `<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>` : "",
      r.href ? `<w:color w:val="0563C1"/>` : r.color && /^#[0-9a-f]{6}$/i.test(r.color) ? `<w:color w:val="${r.color.slice(1).toUpperCase()}"/>` : "",
    ].join("");
    const parts = r.text.split("\n").map((t) => `<w:t xml:space="preserve">${escapeXml(t)}</w:t>`).join("<w:br/>");
    const run = `<w:r>${pr ? `<w:rPr>${pr}</w:rPr>` : ""}${parts}</w:r>`;
    if (!r.href) return run;
    const id = `rIdL${++relN}`;
    rels.push(`<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${escapeXml(r.href)}" TargetMode="External"/>`);
    return `<w:hyperlink r:id="${id}">${run}</w:hyperlink>`;
  };
  const jc = (a?: Align) => (a && a !== "left" ? `<w:jc w:val="${a === "justify" ? "both" : a}"/>` : "");
  const para = (style: string | null, runs: Run[], extra = "", bold = false) =>
    `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}${extra}</w:pPr>${runs.map((r) => runXml(r, bold)).join("")}</w:p>`;

  const body: string[] = [];
  let imgN = 0;
  // Word numbers every paragraph of one numId as one list, so each numbered list needs its own.
  let numIds = 1;
  for (const b of doc.blocks) {
    switch (b.t) {
      case "h": body.push(para(`Heading${b.level}`, b.runs, jc(b.align))); break;
      case "p": body.push(para(null, b.runs, jc(b.align))); break;
      case "quote": body.push(para("Quote", b.runs)); break;
      case "code": body.push(...b.text.split("\n").map((l) => para("Code", [{ text: l, code: true }]))); break;
      case "list": {
        const numId = b.ordered ? ++numIds : 1;
        for (const it of b.items) body.push(para("ListParagraph", it.runs, `<w:numPr><w:ilvl w:val="${Math.min(8, it.level)}"/><w:numId w:val="${numId}"/></w:numPr>`));
        break;
      }
      case "table": {
        const w = Math.max(1, ...b.rows.map((r) => r.length));
        body.push(`<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/><w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map((e) => `<w:${e} w:val="single" w:sz="4" w:space="0" w:color="999999"/>`).join("")}</w:tblBorders></w:tblPr><w:tblGrid>${`<w:gridCol w:w="${Math.floor(9000 / w)}"/>`.repeat(w)}</w:tblGrid>${b.rows
          .map((r, ri) => `<w:tr>${Array.from({ length: w }, (_, j) => `<w:tc><w:tcPr><w:tcW w:w="${Math.floor(9000 / w)}" w:type="dxa"/></w:tcPr>${para(null, r[j] ?? [], "", ri === 0)}</w:tc>`).join("")}</w:tr>`)
          .join("")}</w:tbl>`);
        break;
      }
      case "img": {
        const d = parseDataUrl(b.src);
        if (!d || d.mime === "image/svg+xml" || d.mime === "image/webp") { body.push(para(null, [{ text: `[image: ${b.alt}]`, i: true }])); break; }
        const n = ++imgN, ext = EXT[d.mime], id = `rIdImg${n}`;
        media.push({ path: `word/media/image${n}.${ext}`, content: d.bytes });
        mediaTypes.add(ext);
        rels.push(`<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${n}.${ext}"/>`);
        const [wPx, hPx] = imgSize(b);
        const cx = wPx * 9525, cy = hPx * 9525;
        body.push(`<w:p><w:r><w:drawing><wp:inline><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${n}" name="Image ${n}" descr="${escapeXml(b.alt)}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${n}" name="image${n}.${ext}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`);
        break;
      }
      case "hr": body.push(`<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="999999"/></w:pBdr></w:pPr></w:p>`); break;
      case "pagebreak": body.push(`<w:p><w:r><w:br w:type="page"/></w:r></w:p>`); break;
    }
  }

  const heading = (lvl: number, size: number) => `<w:style w:type="paragraph" w:styleId="Heading${lvl}"><w:name w:val="heading ${lvl}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="80"/><w:outlineLvl w:val="${lvl - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${size}"/></w:rPr></w:style>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles ${W_NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>${heading(1, 36)}${heading(2, 30)}${heading(3, 26)}${heading(4, 24)}<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="720"/></w:pPr><w:rPr><w:i/><w:color w:val="555555"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:sz w:val="20"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="40"/></w:pPr></w:style><w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/></w:style></w:styles>`;
  const lvls = (ordered: boolean) =>
    Array.from({ length: 9 }, (_, l) => `<w:lvl w:ilvl="${l}"><w:start w:val="1"/><w:numFmt w:val="${ordered ? (l % 3 === 1 ? "lowerLetter" : l % 3 === 2 ? "lowerRoman" : "decimal") : "bullet"}"/><w:lvlText w:val="${ordered ? `%${l + 1}.` : l % 2 ? "◦" : "•"}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (l + 1)}" w:hanging="360"/></w:pPr></w:lvl>`).join("");
  const numbering = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering ${W_NS}><w:abstractNum w:abstractNumId="0">${lvls(false)}</w:abstractNum><w:abstractNum w:abstractNumId="1">${lvls(true)}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>${Array.from({ length: numIds - 1 }, (_, i) => `<w:num w:numId="${i + 2}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>`).join("")}</w:numbering>`;
  const when = opts.when ?? "2026-01-01T00:00:00Z";

  return [
    { path: "[Content_Types].xml", content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${[...mediaTypes].map((e) => `<Default Extension="${e}" ContentType="image/${e}"/>`).join("")}<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>${lines.map((k) => `<Override PartName="/word/${k}1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${k}+xml"/>`).join("")}${noteParts.map((n) => `<Override PartName="/${n.path}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${n.kind}+xml"/>`).join("")}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>` },
    { path: "_rels/.rels", content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>` },
    { path: "docProps/core.xml", content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${escapeXml(doc.title)}</dc:title><dc:creator>Web-AIOS Writer</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${when}</dcterms:created></cp:coreProperties>` },
    { path: "word/document.xml", content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W_NS}><w:body>${body.join("")}${docxSection(page)}</w:body></w:document>` },
    { path: "word/styles.xml", content: styles },
    { path: "word/numbering.xml", content: numbering },
    ...noteParts.map(({ path, content }) => ({ path, content })),
    ...lines.map((k) => ({ path: `word/${k}1.xml`, content: docxHeaderPart(k, page[k], W_NS) })),
    { path: "word/_rels/document.xml.rels", content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join("")}</Relationships>` },
    ...media,
  ];
}

/** The value of a child's w:val, the way WordprocessingML writes most properties. */
const valOf = (n: XNode | undefined, name: string): string | undefined => { const c = n && child(n, name); return c && attr(c, "val"); };

/** The children that hold content, looking through the wrappers Word puts around it: content
 *  controls (forms, cover pages, a table of contents), tracked insertions, custom XML. */
const WRAPPERS = new Set(["sdt", "sdtContent", "ins", "moveTo", "customXml", "smartTag"]);
function content(n: XNode, name?: string): XNode[] {
  return kids(n).flatMap((c) => (WRAPPERS.has(local(c.name)) ? content(c, name) : name === undefined || local(c.name) === name ? [c] : []));
}

/** Read the parts of an unzipped .docx. */
export function fromDocx(files: Map<string, string | Uint8Array>, title = "Imported document"): Doc {
  const text = (p: string) => { const v = files.get(p); return v === undefined ? "" : typeof v === "string" ? v : new TextDecoder().decode(v); };
  const docXml = text("word/document.xml");
  if (!docXml) throw new Error("This .docx has no word/document.xml.");
  const relMap = new Map<string, string>();
  for (const r of all(parseXml(text("word/_rels/document.xml.rels")), "Relationship")) relMap.set(attr(r, "Id") ?? "", attr(r, "Target") ?? "");

  // Which numIds are ordered, from numbering.xml (level 0's format decides).
  const orderedNum = new Set<string>();
  const numXml = parseXml(text("word/numbering.xml"));
  const absOrdered = new Map<string, boolean>();
  for (const an of all(numXml, "abstractNum")) {
    const lvl0 = kids(an, "lvl").find((l) => attr(l, "ilvl") === "0") ?? kids(an, "lvl")[0];
    const fmt = valOf(lvl0, "numFmt");
    absOrdered.set(attr(an, "abstractNumId") ?? "", !!fmt && fmt !== "bullet" && fmt !== "none");
  }
  for (const n of all(numXml, "num")) {
    if (absOrdered.get(valOf(n, "abstractNumId") ?? "")) orderedNum.add(attr(n, "numId") ?? "");
  }

  // Styles by id. Their names stay English in a translated Word, where the ids do not.
  const styles = new Map(all(parseXml(text("word/styles.xml")), "style").map((st) => [attr(st, "styleId") ?? "", st]));
  /** The list a paragraph style carries, its own or inherited ("List Bullet" has one). */
  const styleNum = (id: string | undefined): XNode | undefined => {
    for (let k = 0; id && k < 20; k++) {
      const st = styles.get(id), pr = st && child(st, "pPr"), num = pr && child(pr, "numPr");
      if (num) return num;
      id = valOf(st, "basedOn");
    }
    return undefined;
  };

  const notes = docxComments(text("word/comments.xml"), text("word/commentsExtended.xml"));
  /** Comments whose range is open where we are, and those that have covered some text. */
  const open = new Set<string>(), placed = new Set<string>();
  const markRange = (n: XNode) => {
    const id = attr(n, "id") ?? "", ln = local(n.name);
    if (ln === "commentRangeStart" && notes.has(id)) open.add(id);
    else if (ln === "commentRangeEnd") open.delete(id);
  };
  const runsOf = (p: XNode): Run[] => {
    const out: Run[] = [];
    const visit = (n: XNode, href?: string) => {
      for (const c of kids(n)) {
        const ln = local(c.name);
        if (ln === "hyperlink") { const id = attr(c, "id"); visit(c, id ? relMap.get(id) : href); continue; }
        if (WRAPPERS.has(ln) || ln === "fldSimple") { visit(c, href); continue; }
        if (ln !== "r") { markRange(c); continue; }
        const mark = child(c, "commentReference"), markId = mark && attr(mark, "id");
        if (markId !== undefined && notes.has(markId)) {
          // A comment on a point has only this mark, and goes on the words before it.
          const before = out[out.length - 1];
          if (!placed.has(markId) && before) { before.cm = [...(before.cm ?? []), `c${markId}`]; placed.add(markId); }
          open.delete(markId);
        }
        const pr = child(c, "rPr");
        const on = (name: string) => { const e = pr && child(pr, name); return !!e && !["0", "false"].includes(attr(e, "val") ?? ""); };
        const u = pr && child(pr, "u");
        const color = pr && child(pr, "color") && attr(child(pr, "color")!, "val");
        const font = pr && child(pr, "rFonts") && attr(child(pr, "rFonts")!, "ascii");
        let t = "";
        for (const x of kids(c)) {
          const xn = local(x.name);
          if (xn === "t") t += textOf(x);
          else if (xn === "tab") t += "\t";
          else if (xn === "br" && attr(x, "type") !== "page") t += "\n";
        }
        if (!t) continue;
        const run: Run = { text: t };
        if (on("b")) run.b = true;
        if (on("i")) run.i = true;
        if (u && attr(u, "val") !== "none" && !href) run.u = true;
        if (on("strike")) run.s = true;
        if (font && /consolas|courier|mono/i.test(font)) run.code = true;
        if (href) run.href = href;
        if (color && /^[0-9A-F]{6}$/i.test(color) && color.toUpperCase() !== "000000" && !href) run.color = `#${color.toLowerCase()}`;
        if (open.size) { run.cm = [...open].map((id) => `c${id}`); for (const id of open) placed.add(id); }
        out.push(run);
      }
    };
    visit(p);
    return out;
  };

  /** A relationship's target as a path in the package. */
  const inWord = (target: string) => `word/${target.replace(/^\/?word\//, "")}`;
  /** Every picture under a node. The model holds pictures as blocks of their own. */
  const picturesOf = (n: XNode): Block[] =>
    all(n, "drawing").flatMap((d) => {
      const px = (name: string) => { const e = all(d, "extent")[0]; return e ? Math.round(Number(attr(e, name) ?? 0) / 9525) : 0; };
      const alt = attr(all(d, "docPr")[0] ?? d, "descr") ?? "";
      return all(d, "blip").flatMap((b) => {
        return pictureBlock(files, inWord(relMap.get(attr(b, "embed") ?? "") ?? ""), alt, px("cx"), px("cy")) ?? [];
      });
    });

  const blocks: Block[] = [];
  const body = all(parseXml(docXml), "body")[0];
  if (!body) return { title, blocks };
  /** The numIds of the list being read: a new one at the top level is a new list. */
  let listNums = new Set<string>();
  const paragraph = (node: XNode) => {
    const pr = child(node, "pPr");
    const styleId = valOf(pr, "pStyle") ?? "";
    const style = valOf(styles.get(styleId), "name") ?? styleId;
    const jcv = valOf(pr, "jc");
    const align: Align | undefined = jcv === "center" ? "center" : jcv === "right" || jcv === "end" ? "right" : jcv === "both" ? "justify" : undefined;
    const runs = runsOf(node);
    if (!runs.length && all(node, "drawing").length) return;
    const h = /^heading\s?([1-6])$/i.exec(style);
    if (h) { blocks.push({ t: "h", level: Math.min(4, Number(h[1])) as 1 | 2 | 3 | 4, runs, ...(align ? { align } : {}) }); return; }
    if (/^title$/i.test(style)) { blocks.push({ t: "h", level: 1, runs, ...(align ? { align } : {}) }); return; }
    // The paragraph's own list wins (numId 0 takes it out of one), then the style's. Word's
    // "List Bullet 2" and "List Number 3" hold their depth in the name.
    const named = /^list\s?(bullet|number)\s?([2-5])?$/i.exec(style);
    const own = pr && child(pr, "numPr");
    const numPr = own ?? styleNum(styleId);
    const numId = valOf(numPr, "numId") ?? (named ? style : "0");
    if (numId !== "0") {
      const level = named && !own ? Number(named[2] ?? 1) - 1 : Number(valOf(numPr, "ilvl") ?? 0) || 0;
      const ordered = orderedNum.has(numId) || (!!named && !own && named[1].toLowerCase() === "number");
      const last = blocks[blocks.length - 1];
      if (last?.t === "list" && (level > 0 || (last.ordered === ordered && listNums.has(numId)))) last.items.push({ runs, level });
      else { blocks.push({ t: "list", ordered, items: [{ runs, level }] }); listNums = new Set(); }
      listNums.add(numId);
      return;
    }
    if (/quote/i.test(style)) { blocks.push({ t: "quote", runs }); return; }
    if (/^code$/i.test(style)) {
      const last = blocks[blocks.length - 1];
      const line = plain(runs);
      if (last?.t === "code") last.text += `\n${line}`;
      else blocks.push({ t: "code", text: line });
      return;
    }
    if (!runs.length && all(node, "pBdr").length) { blocks.push({ t: "hr" }); return; }
    blocks.push({ t: "p", runs, ...(align ? { align } : {}) });
  };
  for (const node of content(body)) {
    const ln = local(node.name);
    if (ln === "tbl") {
      // A table inside a cell has no place in the model; its text stays in the cell.
      const cellParas = (tc: XNode): XNode[] => content(tc).flatMap((c) => (local(c.name) === "p" ? [c] : local(c.name) === "tbl" ? all(c, "p") : []));
      const rows = content(node, "tr").map((tr) => content(tr, "tc").map((tc) => cellParas(tc).flatMap((p, k) => (k ? [{ text: "\n" }, ...runsOf(p)] : runsOf(p)))));
      blocks.push({ t: "table", rows }, ...picturesOf(node));
    } else if (ln === "p") {
      // A page break sits in a run, before or after the paragraph's own words.
      const marks = all(node, "r").flatMap((r) => kids(r)).filter((x) => local(x.name) === "t" || (local(x.name) === "br" && attr(x, "type") === "page")).map((x) => local(x.name));
      if (marks[0] === "br") blocks.push({ t: "pagebreak" });
      if (!marks.includes("br") || marks.includes("t")) paragraph(node);
      if (marks[0] === "t" && marks.includes("br")) blocks.push({ t: "pagebreak" });
      blocks.push(...picturesOf(node));
    } else markRange(node);
  }
  const comments = [...placed].map((id) => notes.get(id)!);
  const page = docxPage(body, (id) => text(inWord(relMap.get(id) ?? "")));
  return { title, blocks, ...(page ? { page } : {}), ...(comments.length ? { comments } : {}) };
}

/* ── .odt (OpenDocument text) ───────────────────────────────────────────── */

const ODF_NS = `xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:loext="urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0" office:version="1.3"`;

export function odfManifest(mime: string, parts: Array<{ path: string; type: string }>): string {
  return `<?xml version="1.0" encoding="UTF-8"?><manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3"><manifest:file-entry manifest:full-path="/" manifest:version="1.3" manifest:media-type="${mime}"/>${parts.map((p) => `<manifest:file-entry manifest:full-path="${p.path}" manifest:media-type="${p.type}"/>`).join("")}</manifest:manifest>`;
}

export function odfMeta(title: string, when: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><office:document-meta ${ODF_NS}><office:meta><dc:title>${escapeXml(title)}</dc:title><meta:generator>Web-AIOS</meta:generator><meta:creation-date>${when.replace(/Z$/, "")}</meta:creation-date></office:meta></office:document-meta>`;
}

export { ODF_NS };

export function toOdt(doc: Doc, opts: { when?: string } = {}): ZipEntry[] {
  // Automatic text styles: one per distinct combination of run formatting.
  const spanStyles = new Map<string, string>();
  const spanName = (r: Run) => {
    const key = [r.b, r.i, r.u, r.s, r.code, r.color].map((x) => (x ? String(x) : "")).join("|");
    if (key === "|||||") return null;
    if (!spanStyles.has(key)) spanStyles.set(key, `T${spanStyles.size + 1}`);
    return spanStyles.get(key)!;
  };
  const spanProps = (key: string) => {
    const [b, i, u, s, code, color] = key.split("|");
    return [b && `fo:font-weight="bold"`, i && `fo:font-style="italic"`, u && `style:text-underline-style="solid" style:text-underline-width="auto" style:text-underline-color="font-color"`, s && `style:text-line-through-style="solid"`, code && `style:font-name="Liberation Mono" fo:font-family="'Liberation Mono'"`, color && `fo:color="${color}"`].filter(Boolean).join(" ");
  };
  const marks = commentMarks(doc);
  const runsXml = (runs: Run[]) =>
    runs
      .map((r) => (marks.before.get(r) ?? []).map((i) => odtAnnotation(marks.list[i], i)).join("") + textXml(r) + (marks.after.get(r) ?? []).map((i) => `<office:annotation-end office:name="c${i}"/>`).join(""))
      .join("");
  const textXml = (r: Run) => {
    const inner = r.text.split("\n").map((t) => escapeXml(t).replace(/ {2,}/g, (m) => ` <text:s text:c="${m.length - 1}"/>`).replace(/\t/g, "<text:tab/>")).join("<text:line-break/>");
    const st = spanName(r);
    const span = st ? `<text:span text:style-name="${st}">${inner}</text:span>` : inner;
    return r.href ? `<text:a xlink:type="simple" xlink:href="${escapeXml(r.href)}">${span}</text:a>` : span;
  };
  const paraStyle = (a?: Align) => (a && a !== "left" ? `P_${a}` : "Standard");
  const media: ZipEntry[] = [];
  const mediaParts: Array<{ path: string; type: string }> = [];
  let imgN = 0;
  const body: string[] = [];
  for (const b of doc.blocks) {
    switch (b.t) {
      case "h": body.push(`<text:h text:style-name="${b.align && b.align !== "left" ? `H${b.level}_${b.align}` : `Heading_20_${b.level}`}" text:outline-level="${b.level}">${runsXml(b.runs)}</text:h>`); break;
      case "p": body.push(`<text:p text:style-name="${paraStyle(b.align)}">${runsXml(b.runs)}</text:p>`); break;
      case "quote": body.push(`<text:p text:style-name="Quotations">${runsXml(b.runs)}</text:p>`); break;
      case "code": body.push(...b.text.split("\n").map((l) => `<text:p text:style-name="Preformatted_20_Text">${runsXml([{ text: l }])}</text:p>`)); break;
      case "list": {
        // Nesting in ODF is structural: a deeper item lives in a list inside the previous item.
        const style = b.ordered ? "L_num" : "L_bullet";
        let xml = `<text:list text:style-name="${style}">`;
        let depth = 0;
        b.items.forEach((it, idx) => {
          const lvl = Math.min(it.level, depth + (idx === 0 ? 0 : 1));
          while (depth < lvl) { xml = xml.replace(/<\/text:list-item>$/, ""); xml += `<text:list>`; depth++; }
          while (depth > lvl) { xml += `</text:list></text:list-item>`; depth--; }
          xml += `<text:list-item><text:p text:style-name="Standard">${runsXml(it.runs)}</text:p></text:list-item>`;
        });
        while (depth > 0) { xml += `</text:list></text:list-item>`; depth--; }
        body.push(xml + `</text:list>`);
        break;
      }
      case "table": {
        const w = Math.max(1, ...b.rows.map((r) => r.length));
        body.push(`<table:table table:name="Table${body.length + 1}"><table:table-column table:number-columns-repeated="${w}"/>${b.rows.map((r) => `<table:table-row>${Array.from({ length: w }, (_, j) => `<table:table-cell table:style-name="Cell" office:value-type="string"><text:p>${runsXml(r[j] ?? [])}</text:p></table:table-cell>`).join("")}</table:table-row>`).join("")}</table:table>`);
        break;
      }
      case "img": {
        const d = parseDataUrl(b.src);
        if (!d) break;
        const n = ++imgN, path = `Pictures/image${n}.${EXT[d.mime]}`;
        media.push({ path, content: d.bytes });
        mediaParts.push({ path, type: d.mime });
        const [iw, ih] = imgSize(b);
        const wIn = (iw / 96).toFixed(2), hIn = (ih / 96).toFixed(2);
        body.push(`<text:p text:style-name="Standard"><draw:frame draw:name="Image${n}" text:anchor-type="as-char" svg:width="${wIn}in" svg:height="${hIn}in"><draw:image xlink:href="${path}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/><svg:desc>${escapeXml(b.alt)}</svg:desc></draw:frame></text:p>`);
        break;
      }
      case "hr": body.push(`<text:p text:style-name="Horizontal_20_Line"/>`); break;
      case "pagebreak": body.push(`<text:p text:style-name="PageBreak"/>`); break;
    }
  }
  const auto = [...spanStyles.entries()].map(([k, n]) => `<style:style style:name="${n}" style:family="text"><style:text-properties ${spanProps(k)}/></style:style>`).join("")
    + (["center", "right", "justify"] as const).map((a) => [["P", "Standard"], ...[1, 2, 3, 4].map((l) => [`H${l}`, `Heading_20_${l}`])].map(([n, parent]) => `<style:style style:name="${n}_${a}" style:family="paragraph" style:parent-style-name="${parent}"><style:paragraph-properties fo:text-align="${a === "right" ? "end" : a}"/></style:style>`).join("")).join("")
    + `<style:style style:name="PageBreak" style:family="paragraph" style:parent-style-name="Standard"><style:paragraph-properties fo:break-after="page"/></style:style>`
    + `<style:style style:name="Cell" style:family="table-cell"><style:table-cell-properties fo:padding="0.04in" fo:border="0.5pt solid #999999"/></style:style>`
    + `<text:list-style style:name="L_bullet">${Array.from({ length: 5 }, (_, l) => `<text:list-level-style-bullet text:level="${l + 1}" text:bullet-char="${l % 2 ? "◦" : "•"}"><style:list-level-properties text:list-level-position-and-space-mode="label-alignment"><style:list-level-label-alignment text:label-followed-by="listtab" fo:text-indent="-0.25in" fo:margin-left="${(0.5 * (l + 1)).toFixed(2)}in"/></style:list-level-properties></text:list-level-style-bullet>`).join("")}</text:list-style>`
    + `<text:list-style style:name="L_num">${Array.from({ length: 5 }, (_, l) => `<text:list-level-style-number text:level="${l + 1}" style:num-suffix="." style:num-format="${l % 3 === 1 ? "a" : l % 3 === 2 ? "i" : "1"}"><style:list-level-properties text:list-level-position-and-space-mode="label-alignment"><style:list-level-label-alignment text:label-followed-by="listtab" fo:text-indent="-0.25in" fo:margin-left="${(0.5 * (l + 1)).toFixed(2)}in"/></style:list-level-properties></text:list-level-style-number>`).join("")}</text:list-style>`;
  const content = `<?xml version="1.0" encoding="UTF-8"?><office:document-content ${ODF_NS}><office:font-face-decls><style:font-face style:name="Liberation Mono" svg:font-family="'Liberation Mono'" style:font-pitch="fixed"/></office:font-face-decls><office:automatic-styles>${auto}</office:automatic-styles><office:body><office:text>${body.join("")}</office:text></office:body></office:document-content>`;
  const page = doc.page && odtPageStyles(doc.page);
  const hStyle = (l: number, size: string) => `<style:style style:name="Heading_20_${l}" style:display-name="Heading ${l}" style:family="paragraph" style:parent-style-name="Standard" style:default-outline-level="${l}"><style:paragraph-properties fo:margin-top="0.17in" fo:margin-bottom="0.08in" fo:keep-with-next="always"/><style:text-properties fo:font-size="${size}" fo:font-weight="bold"/></style:style>`;
  const styles = `<?xml version="1.0" encoding="UTF-8"?><office:document-styles ${ODF_NS}><office:styles><style:default-style style:family="paragraph"><style:text-properties fo:font-size="11pt"/></style:default-style><style:style style:name="Standard" style:family="paragraph"><style:paragraph-properties fo:margin-bottom="0.08in"/></style:style>${hStyle(1, "20pt")}${hStyle(2, "16pt")}${hStyle(3, "13pt")}${hStyle(4, "12pt")}<style:style style:name="Quotations" style:family="paragraph" style:parent-style-name="Standard"><style:paragraph-properties fo:margin-left="0.4in"/><style:text-properties fo:font-style="italic" fo:color="#555555"/></style:style><style:style style:name="Preformatted_20_Text" style:display-name="Preformatted Text" style:family="paragraph" style:parent-style-name="Standard"><style:paragraph-properties fo:margin-bottom="0in"/><style:text-properties style:font-name="Liberation Mono" fo:font-size="10pt"/></style:style><style:style style:name="Horizontal_20_Line" style:display-name="Horizontal Line" style:family="paragraph"><style:paragraph-properties fo:border-bottom="0.5pt solid #999999"/></style:style></office:styles>${page ? `<office:automatic-styles>${page.automatic}</office:automatic-styles><office:master-styles>${page.master}</office:master-styles>` : ""}</office:document-styles>`;
  return [
    { path: "mimetype", content: "application/vnd.oasis.opendocument.text" },
    { path: "META-INF/manifest.xml", content: odfManifest("application/vnd.oasis.opendocument.text", [{ path: "content.xml", type: "text/xml" }, { path: "styles.xml", type: "text/xml" }, { path: "meta.xml", type: "text/xml" }, ...mediaParts]) },
    { path: "content.xml", content },
    { path: "styles.xml", content: styles },
    { path: "meta.xml", content: odfMeta(doc.title, opts.when ?? "2026-01-01T00:00:00Z") },
    ...media,
  ];
}

/** An ODF length ("3.33in", "8.5cm", "40mm", "120pt") in CSS px; 0 if unreadable. */
export function lengthPx(v: string | undefined): number {
  const m = /^([\d.]+)(in|cm|mm|pt|px)$/.exec((v ?? "").trim());
  if (!m) return 0;
  const k = { in: 96, cm: 96 / 2.54, mm: 96 / 25.4, pt: 96 / 72, px: 1 }[m[2] as "in"];
  return Math.round(Number(m[1]) * k);
}

/** Read an unzipped .odt's content.xml (styles resolved from its automatic styles). */
export function fromOdt(files: Map<string, string | Uint8Array>, title = "Imported document"): Doc {
  const get = (p: string) => { const v = files.get(p); return v === undefined ? "" : typeof v === "string" ? v : new TextDecoder().decode(v); };
  const content = parseXml(get("content.xml"));
  const fmt = new Map<string, Omit<Run, "text">>();
  for (const st of all(content, "style")) {
    const tp = child(st, "text-properties");
    if (!tp) continue;
    const f: Omit<Run, "text"> = {};
    if (attr(tp, "font-weight") === "bold") f.b = true;
    if (attr(tp, "font-style") === "italic") f.i = true;
    const ul = attr(tp, "text-underline-style");
    if (ul && ul !== "none") f.u = true;
    const lt = attr(tp, "text-line-through-style");
    if (lt && lt !== "none") f.s = true;
    if (/mono|courier/i.test(attr(tp, "font-name") ?? "")) f.code = true;
    const c = attr(tp, "color");
    if (c && /^#[0-9a-f]{6}$/i.test(c) && c.toLowerCase() !== "#000000") f.color = c.toLowerCase();
    fmt.set(attr(st, "name") ?? "", f);
  }
  // LibreOffice names a paragraph's style P1, P2, ... and says what it is through its parent.
  const shared = parseXml(get("styles.xml"));
  const paraStyles = new Map([...all(shared, "style"), ...all(content, "style")].filter((st) => attr(st, "family") === "paragraph").map((st) => [attr(st, "name") ?? "", st]));
  const chain = (name: string | undefined): XNode[] => {
    const out: XNode[] = [];
    for (let st = paraStyles.get(name ?? ""); st && out.length < 20; st = paraStyles.get(attr(st, "parent-style-name") ?? "")) out.push(st);
    return out;
  };
  const paraProp = (styles: XNode[], name: string): string | undefined => {
    for (const st of styles) { const pp = child(st, "paragraph-properties"), v = pp && attr(pp, name); if (v) return v; }
    return undefined;
  };
  const alignOf = (n: XNode): { align?: Align } => {
    const a = paraProp(chain(attr(n, "style-name")), "text-align");
    return a === "center" || a === "justify" ? { align: a } : a === "end" || a === "right" ? { align: "right" } : {};
  };
  const numbered = new Map([...all(shared, "list-style"), ...all(content, "list-style")].map((l) => [attr(l, "name") ?? "", kids(l, "list-level-style-number").some((v) => attr(v, "level") === "1")]));
  const comments: Comment[] = [];
  /** Comments open where we are: the name that ends each, and its id here. */
  const open = new Map<string, string>();
  const ends = new Set(all(content, "annotation-end").map((e) => attr(e, "name")));
  const runsOf = (n: XNode, format: Omit<Run, "text"> = {}): Run[] => {
    const out: Run[] = [];
    for (const c of n.children) {
      const base = open.size ? { ...format, cm: [...open.values()] } : format;
      if (typeof c === "string") { if (c) out.push({ text: c, ...base }); continue; }
      const ln = local(c.name);
      if (ln === "annotation") {
        const id = `c${comments.length}`, name = attr(c, "name");
        comments.push(odtComment(c, id));
        if (name !== undefined && ends.has(name)) open.set(name, id);
        // A comment on a point goes on the words before it.
        else if (out.length) out[out.length - 1] = { ...out[out.length - 1], cm: [...(out[out.length - 1].cm ?? []), id] };
        continue;
      }
      if (ln === "annotation-end") { open.delete(attr(c, "name") ?? ""); continue; }
      if (ln === "span") out.push(...runsOf(c, { ...format, ...(fmt.get(attr(c, "style-name") ?? "") ?? {}) }));
      else if (ln === "a") out.push(...runsOf(c, { ...format, href: attr(c, "href") }));
      else if (ln === "s") out.push({ text: " ".repeat(Number(attr(c, "c") ?? 1)), ...base });
      else if (ln === "tab") out.push({ text: "\t", ...base });
      else if (ln === "line-break") out.push({ text: "\n", ...base });
    }
    return out;
  };
  const blocks: Block[] = [];
  const textRoot = all(content, "text").find((n) => n.name === "office:text") ?? all(content, "text")[0];
  if (!textRoot) return { title, blocks };
  const listItems = (list: XNode, level: number, items: ListItem[]) => {
    for (const li of kids(list, "list-item")) {
      for (const c of kids(li)) {
        if (local(c.name) === "p" || local(c.name) === "h") items.push({ runs: runsOf(c), level });
        else if (local(c.name) === "list") listItems(c, level + 1, items);
      }
    }
  };
  const picturesOf = (n: XNode): Block[] =>
    all(n, "frame").flatMap((fr) => {
      // A frame can hold the same picture twice, as a fallback; the first is the one to show.
      const image = child(fr, "image");
      return (image && pictureBlock(files, (attr(image, "href") ?? "").replace(/^\.\//, ""), textOf(child(fr, "desc") ?? { name: "", attrs: {}, children: [] }), lengthPx(attr(fr, "width")), lengthPx(attr(fr, "height")))) ?? [];
    });
  const read = (parent: XNode) => {
    for (const n of kids(parent)) {
      const ln = local(n.name);
      if (ln === "section" || ln === "index-body") { read(n); continue; }
      if (/^(table-of-content|illustration-index|table-index|user-index|alphabetical-index|bibliography)$/.test(ln)) { const b = child(n, "index-body"); if (b) read(b); continue; }
      if (ln === "h") blocks.push({ t: "h", level: Math.min(4, Math.max(1, Number(attr(n, "outline-level") ?? 1))) as 1 | 2 | 3 | 4, runs: runsOf(n), ...alignOf(n) }, ...picturesOf(n));
      else if (ln === "p") {
        const styles = chain(attr(n, "style-name"));
        const is = (re: RegExp) => re.test(attr(n, "style-name") ?? "") || styles.some((st) => re.test(attr(st, "parent-style-name") ?? ""));
        const runs = runsOf(n), pictures = picturesOf(n);
        const after = paraProp(styles, "break-after") === "page";
        if (paraProp(styles, "break-before") === "page") blocks.push({ t: "pagebreak" });
        if (!runs.length && (pictures.length || after)) { /* only a picture, or only a break */ }
        else if (is(/quotation/i)) blocks.push({ t: "quote", runs });
        else if (is(/preformatted/i)) {
          const last = blocks[blocks.length - 1];
          // runsOf, not textOf: repeated spaces are <text:s> elements, not text.
          const line = plain(runs);
          if (last?.t === "code") last.text += `\n${line}`;
          else blocks.push({ t: "code", text: line });
        } else if (is(/horizontal/i)) blocks.push({ t: "hr" });
        else blocks.push({ t: "p", runs, ...alignOf(n) });
        blocks.push(...pictures);
        if (after) blocks.push({ t: "pagebreak" });
      } else if (ln === "list") {
        const items: ListItem[] = [];
        listItems(n, 0, items);
        const style = attr(n, "style-name") ?? "";
        blocks.push({ t: "list", ordered: numbered.get(style) ?? /num/i.test(style), items }, ...picturesOf(n));
      } else if (ln === "table") {
        const rows = (t: XNode): XNode[] => kids(t).flatMap((c) => (local(c.name) === "table-row" ? [c] : /^table-(header-rows|rows|row-group)$/.test(local(c.name)) ? rows(c) : []));
        blocks.push({ t: "table", rows: rows(n).map((tr) => kids(tr, "table-cell").map((tc) => kids(tc, "p").flatMap((p, k) => (k ? [{ text: "\n" }, ...runsOf(p)] : runsOf(p))))) }, ...picturesOf(n));
      }
    }
  };
  read(textRoot);
  const page = odtPage(shared);
  return { title, blocks, ...(page ? { page } : {}), ...(comments.length ? { comments } : {}) };
}
