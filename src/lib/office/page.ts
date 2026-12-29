/* ────────────────────────────────────────────────────────────────────────────
   Writer's page setup: paper, orientation, margins, a header and a footer.

   One setup covers the whole document. Lengths are in inches, which every
   format here can state exactly enough (Word counts in 1/1440 inch). A header
   or footer is one centred line of text in which {page} and {pages} stand for
   the page number and the page count; each format has a field for both.

   Each format's side of it is here too, so reading and writing one sit next to
   each other: sectPr and header/footer parts for .docx, a page layout and a
   master page for .odt, @page rules for print.

   PURE.
   ──────────────────────────────────────────────────────────────────────────── */

import { all, attr, child, escapeXml, kids, local, parseXml, type XNode } from "./xml";

export type Paper = "letter" | "a4" | "legal";
export const SIDES = ["top", "right", "bottom", "left"] as const;
export type Margins = Record<(typeof SIDES)[number], number>;
export interface PageSetup { paper: Paper; landscape: boolean; margins: Margins; header: string; footer: string }

/** Upright width and height in inches. */
export const PAPERS: Record<Paper, { name: string; w: number; h: number }> = {
  letter: { name: "Letter", w: 8.5, h: 11 },
  a4: { name: "A4", w: 8.268, h: 11.693 },
  legal: { name: "Legal", w: 8.5, h: 14 },
};
export const MAX_MARGIN = 3;
export const DEFAULT_PAGE: PageSetup = { paper: "letter", landscape: false, margins: { top: 1, right: 1, bottom: 1, left: 1 }, header: "", footer: "" };

/** Width and height as the page is turned. */
export function pageSize(p: PageSetup): [number, number] {
  const { w, h } = PAPERS[p.paper];
  return p.landscape ? [h, w] : [w, h];
}

const round = (n: number) => Math.round(n * 1000) / 1000;
const inches = (n: unknown): number => (typeof n === "number" && Number.isFinite(n) ? round(Math.min(MAX_MARGIN, Math.max(0, n))) : 1);
const line = (s: unknown): string => (typeof s === "string" ? s.replace(/\s+/g, " ").trim().slice(0, 300) : "");

/** A stored setup, checked. Undefined when there is none, as in documents saved before it existed. */
export function parsePage(v: unknown): PageSetup | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  const m = (typeof o.margins === "object" && o.margins !== null ? o.margins : {}) as Record<string, unknown>;
  return {
    paper: typeof o.paper === "string" && Object.hasOwn(PAPERS, o.paper) ? (o.paper as Paper) : "letter",
    landscape: o.landscape === true,
    margins: { top: inches(m.top), right: inches(m.right), bottom: inches(m.bottom), left: inches(m.left) },
    header: line(o.header), footer: line(o.footer),
  };
}

/** What a file says about its page, or undefined when that is only the default. Paper sizes
 *  Writer does not offer become the nearest one it does. */
function fromFile(w: number, h: number, margins: Margins, header: string, footer: string): PageSetup | undefined {
  const landscape = w > h, short = Math.min(w, h), long = Math.max(w, h);
  const off = (p: Paper) => Math.abs(PAPERS[p].w - short) + Math.abs(PAPERS[p].h - long);
  const paper = short > 0 ? (Object.keys(PAPERS) as Paper[]).reduce((a, b) => (off(b) < off(a) ? b : a)) : "letter";
  const page = parsePage({ paper, landscape, margins, header, footer });
  return JSON.stringify(page) === JSON.stringify(DEFAULT_PAGE) ? undefined : page;
}

/** A header's text cut at its fields. */
export function headerParts(text: string): Array<{ text: string } | { field: "page" | "pages" }> {
  return text.split(/(\{pages?\})/).filter(Boolean).map((t) => (t === "{page}" ? { field: "page" } : t === "{pages}" ? { field: "pages" } : { text: t }));
}

/* ── print ───────────────────────────────────────────────────────────────── */

/** @page rules. The browser draws the header and footer in the margins, if it knows how
 *  (Chrome and Edge do), and leaves them out if not. */
export function pageCss(p: PageSetup): string {
  const [w, h] = pageSize(p);
  // Everything but plain characters as an escape: this text ends up inside a <style> element.
  const quote = (s: string) => `"${s.replace(/[^A-Za-z0-9 .,:;()-]/gu, (c) => `\\${c.codePointAt(0)!.toString(16)} `)}"`;
  const box = (where: string, text: string) =>
    text ? `@${where}-center{font:9pt Georgia,serif;content:${headerParts(text).map((x) => ("field" in x ? `counter(${x.field})` : quote(x.text))).join(" ")}}` : "";
  return `@page{size:${w}in ${h}in;margin:${SIDES.map((s) => `${p.margins[s]}in`).join(" ")};${box("top", p.header)}${box("bottom", p.footer)}}@media print{body{margin:0;padding:0;max-width:none}}`;
}

/* ── .docx ───────────────────────────────────────────────────────────────── */

const twips = (n: number) => Math.round(n * 1440);

/** The section properties that end a document's body. */
export function docxSection(p: PageSetup): string {
  const [w, h] = pageSize(p), m = p.margins;
  const ref = (kind: "header" | "footer") => (p[kind] ? `<w:${kind}Reference w:type="default" r:id="rId${kind}"/>` : "");
  // The header sits halfway into a margin too small for Word's usual half inch.
  const inset = (margin: number) => twips(Math.min(0.5, margin / 2));
  return `<w:sectPr>${ref("header")}${ref("footer")}<w:pgSz w:w="${twips(w)}" w:h="${twips(h)}"${p.landscape ? ` w:orient="landscape"` : ""}/><w:pgMar w:top="${twips(m.top)}" w:right="${twips(m.right)}" w:bottom="${twips(m.bottom)}" w:left="${twips(m.left)}" w:header="${inset(m.top)}" w:footer="${inset(m.bottom)}" w:gutter="0"/></w:sectPr>`;
}

/** The content of header1.xml or footer1.xml. */
export function docxHeaderPart(kind: "header" | "footer", text: string, ns: string): string {
  const run = (t: string) => `<w:r><w:t xml:space="preserve">${escapeXml(t)}</w:t></w:r>`;
  const body = headerParts(text).map((x) => ("field" in x ? `<w:fldSimple w:instr=" ${x.field === "page" ? "PAGE" : "NUMPAGES"} ">${run("1")}</w:fldSimple>` : run(x.text))).join("");
  const tag = kind === "header" ? "w:hdr" : "w:ftr";
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><${tag} ${ns}><w:p><w:pPr><w:jc w:val="center"/></w:pPr>${body}</w:p></${tag}>`;
}

const fieldToken = (instr: string): string | null => (/^\s*PAGE\b/i.test(instr) ? "{page}" : /^\s*(NUMPAGES|SECTIONPAGES)\b/i.test(instr) ? "{pages}" : null);

/** A header part's text, with its page fields as {page} and {pages}. */
function docxHeaderText(xml: string): string {
  let out = "";
  /** Fields still open: what they say, and whether their last result is being read. */
  const fields: Array<{ instr: string; result: boolean; token: string | null }> = [];
  const hidden = () => fields.some((f) => !f.result || f.token !== null);
  const walk = (n: XNode) => {
    for (const c of kids(n)) {
      const ln = local(c.name);
      if (ln === "fldSimple") { const t = fieldToken(attr(c, "instr") ?? ""); if (t === null) walk(c); else if (!hidden()) out += t; }
      else if (ln === "fldChar") {
        const type = attr(c, "fldCharType"), f = fields[fields.length - 1];
        if (type === "begin") fields.push({ instr: "", result: false, token: null });
        else if (type === "separate" && f) { f.result = true; f.token = fieldToken(f.instr); }
        else if (type === "end" && f) { fields.pop(); const t = f.token ?? fieldToken(f.instr); if (t !== null && !hidden()) out += t; }
      } else if (ln === "instrText") { if (fields.length) fields[fields.length - 1].instr += c.children.filter((x) => typeof x === "string").join(""); }
      else if (ln === "t") { if (!hidden()) out += c.children.filter((x) => typeof x === "string").join(""); }
      else if (ln === "tab" || ln === "br") out += " ";
      else if (ln === "pPr" || ln === "rPr" || ln === "del" || ln === "Fallback") continue;
      else { walk(c); if (ln === "p") out += " "; }
    }
  };
  walk(parseXml(xml));
  return line(out);
}

/** The page of a .docx body. A document can change page between sections; the last one speaks
 *  for all, and a section without a header of its own uses the one before it, as in Word. */
export function docxPage(body: XNode, part: (relId: string) => string): PageSetup | undefined {
  const sections = all(body, "sectPr"), last = sections[sections.length - 1];
  if (!last) return undefined;
  const num = (n: XNode | undefined, name: string, d: number) => { const v = Number(n && attr(n, name)); return n && attr(n, name) !== undefined && Number.isFinite(v) ? Math.abs(v) / 1440 : d; };
  const size = child(last, "pgSz"), mar = child(last, "pgMar");
  const text = (kind: string) => {
    const refs = sections.flatMap((s) => kids(s, `${kind}Reference`)).filter((r) => (attr(r, "type") ?? "default") === "default");
    const id = refs.length ? attr(refs[refs.length - 1], "id") : undefined;
    return id ? docxHeaderText(part(id)) : "";
  };
  const margins = Object.fromEntries(SIDES.map((s) => [s, num(mar, s, 1)])) as Margins;
  return fromFile(num(size, "w", 8.5), num(size, "h", 11), margins, text("header"), text("footer"));
}

/* ── .odt ────────────────────────────────────────────────────────────────── */

/** OpenDocument measures its margin to the header, then the header, then the text. This much of
 *  Writer's margin goes to the header, so the text starts where it does everywhere else. */
const band = (text: string, margin: number) => (text ? round(Math.min(0.5, margin / 2)) : 0);

/** The page layout (automatic styles) and master page of an .odt's styles.xml. */
export function odtPageStyles(p: PageSetup): { automatic: string; master: string } {
  const [w, h] = pageSize(p), m = p.margins;
  const top = band(p.header, m.top), bottom = band(p.footer, m.bottom);
  const area = (kind: "header" | "footer", size: number) => (p[kind] ? `<style:${kind}-style><style:header-footer-properties fo:min-height="${size}in" fo:margin-${kind === "header" ? "bottom" : "top"}="0in" fo:margin-left="0in" fo:margin-right="0in"/></style:${kind}-style>` : "");
  const text = (kind: "header" | "footer") => (p[kind]
    ? `<style:${kind}><text:p text:style-name="PageLine">${headerParts(p[kind]).map((x) => ("text" in x ? escapeXml(x.text) : x.field === "page" ? `<text:page-number text:select-page="current">1</text:page-number>` : "<text:page-count>1</text:page-count>")).join("")}</text:p></style:${kind}>`
    : "");
  return {
    automatic: `<style:style style:name="PageLine" style:family="paragraph"><style:paragraph-properties fo:text-align="center"/></style:style><style:page-layout style:name="Page1"><style:page-layout-properties fo:page-width="${w}in" fo:page-height="${h}in" style:print-orientation="${p.landscape ? "landscape" : "portrait"}" fo:margin-top="${round(m.top - top)}in" fo:margin-right="${m.right}in" fo:margin-bottom="${round(m.bottom - bottom)}in" fo:margin-left="${m.left}in"/>${area("header", top)}${area("footer", bottom)}</style:page-layout>`,
    master: `<style:master-page style:name="Standard" style:page-layout-name="Page1">${text("header")}${text("footer")}</style:master-page>`,
  };
}

const UNIT: Record<string, number> = { in: 1, cm: 1 / 2.54, mm: 1 / 25.4, pt: 1 / 72, pc: 1 / 6, px: 1 / 96 };
const inch = (v: string | undefined): number | undefined => {
  const m = /^(-?[\d.]+)(in|cm|mm|pt|pc|px)$/.exec((v ?? "").trim());
  return m && Number.isFinite(Number(m[1])) ? Number(m[1]) * UNIT[m[2]] : undefined;
};

/** The page of an .odt, from its parsed styles.xml. */
export function odtPage(styles: XNode): PageSetup | undefined {
  const masters = all(styles, "master-page");
  const master = masters.find((m) => attr(m, "name") === "Standard") ?? masters[0];
  const layout = master && all(styles, "page-layout").find((l) => attr(l, "name") === attr(master, "page-layout-name"));
  const props = layout && child(layout, "page-layout-properties");
  if (!props) return undefined;
  const text = (kind: string) => {
    let out = "";
    const walk = (n: XNode) => {
      for (const c of n.children) {
        if (typeof c === "string") { out += c; continue; }
        const ln = local(c.name);
        if (ln === "page-number") out += "{page}";
        else if (ln === "page-count") out += "{pages}";
        else if (ln === "s" || ln === "tab" || ln === "line-break") out += " ";
        else { walk(c); if (ln === "p") out += " "; }
      }
    };
    const part = child(master, kind);
    if (part && attr(part, "display") !== "false") walk(part);
    return line(out);
  };
  const header = text("header"), footer = text("footer");
  const base = inch(attr(props, "margin")) ?? 1;
  const taken = (kind: string, used: string) => {
    const st = used && child(layout, `${kind}-style`), hf = st && child(st, "header-footer-properties");
    return hf ? inch(attr(hf, "min-height")) ?? inch(attr(hf, "height")) ?? 0 : 0;
  };
  const margins: Margins = {
    top: (inch(attr(props, "margin-top")) ?? base) + taken("header", header), right: inch(attr(props, "margin-right")) ?? base,
    bottom: (inch(attr(props, "margin-bottom")) ?? base) + taken("footer", footer), left: inch(attr(props, "margin-left")) ?? base,
  };
  return fromFile(inch(attr(props, "page-width")) ?? 8.5, inch(attr(props, "page-height")) ?? 11, margins, header, footer);
}
