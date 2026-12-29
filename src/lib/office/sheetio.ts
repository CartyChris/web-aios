/* ────────────────────────────────────────────────────────────────────────────
   Calc's files: .xlsx, .ods and .csv, in and out, formulas kept.

   A workbook's cells hold what the person typed ("=SUM(A1:A3)", "12%", text);
   the evaluated values travel alongside as the cached results every
   spreadsheet stores, so a file opened in Excel or LibreOffice shows numbers
   before it recalculates.

   Formulas are translated, not re-typed: OpenDocument writes references as
   [.A1] and [$Sheet2.A1:.B3] with ";" between arguments, which is converted
   through the same tokenizer the engine uses (lib/office/formula.ts), so text
   inside quotes is never touched.

   PURE.
   ──────────────────────────────────────────────────────────────────────────── */

import { escapeXml, parseXml, all, kids, child, attr, textOf, local, type XNode } from "./xml";
import { tokenize, parseAddr, addr, colToIndex, indexToCol, isErr, shiftFormula, literal, literalPattern, textRaw, type Workbook, type Scalar } from "./formula";
import { isDateFormat, isElapsedFormat, isPercentFormat, serialToIso, formatWithPattern } from "./numfmt";
import { prefixNewer, quoteSheet, renameSheets, uniqueNames, unprefix } from "./sheetrefs";
import { xlsxStyles, readXlsxStyles, colorReader } from "./xlsxstyle";
import { odsStyles, readOdsStyles, SHEET_NS } from "./odsstyle";
import type { CondRule } from "./sheetcond";
import type { CellFormat, SheetFile } from "./files";
import { odfManifest, odfMeta, ODF_NS } from "./doc";
import type { ZipEntry } from "../zip";

type Files = Map<string, string | Uint8Array>;
const str = (files: Files, p: string) => { const v = files.get(p); return v === undefined ? "" : typeof v === "string" ? v : new TextDecoder().decode(v); };

/* ── CSV ─────────────────────────────────────────────────────────────────── */

export function detectDelimiter(text: string): string {
  const first = text.split(/\r?\n/).slice(0, 5).join("\n");
  const count = (d: string) => first.split("\n").map((l) => l.split(d).length - 1);
  let best = ",", bestScore = -1;
  for (const d of [",", ";", "\t", "|"]) {
    const c = count(d);
    // Consistent across lines beats merely frequent.
    const score = c[0] > 0 && c.every((x) => x === c[0]) ? 1000 + c[0] : Math.max(...c);
    if (score > bestScore) { best = d; bestScore = score; }
  }
  return best;
}

export function parseCsv(text: string, delimiter = detectDelimiter(text)): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = "", q = false;
  const s = text.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += c;
      continue;
    }
    if (c === '"' && field === "") q = true;
    else if (c === delimiter) { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows;
}

export function toCsv(grid: string[][], delimiter = ","): string {
  const cell = (v: string) => (/[",\n\r]/.test(v) || v.includes(delimiter) || /^\s|\s$/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return grid.map((r) => r.map(cell).join(delimiter)).join("\r\n") + "\r\n";
}

/** Cells as a dense grid of raw input, trimmed to the used area, or to the first `rows` and `cols` of it. */
export function cellsToGrid(cells: Record<string, string>, rows = Infinity, cols = Infinity): string[][] {
  let maxR = -1, maxC = -1;
  for (const a of Object.keys(cells)) { const p = parseAddr(a); if (p && cells[a] !== "") { maxR = Math.max(maxR, p.r); maxC = Math.max(maxC, p.c); } }
  maxR = Math.min(maxR, rows - 1);
  maxC = Math.min(maxC, cols - 1);
  const grid = Array.from({ length: maxR + 1 }, () => Array.from({ length: maxC + 1 }, () => ""));
  for (const [a, v] of Object.entries(cells)) { const p = parseAddr(a); if (p && p.r <= maxR && p.c <= maxC) grid[p.r][p.c] = v; }
  return grid;
}

export function gridToCells(grid: string[][]): Record<string, string> {
  const out: Record<string, string> = {};
  grid.forEach((row, r) => row.forEach((v, c) => { if (v !== "") out[addr(c, r)] = v; }));
  return out;
}

/** CSV has no types, so guess the way that loses nothing: a number that would not read back the
 *  same (01234, a phone number, a 20-digit id) stays text. Formulas and dates are taken as typed. */
export function csvRaw(field: string): string {
  if (field.startsWith("'")) return textRaw(field);
  const s = field.trim();
  return /^[+-]?0\d/.test(s) && !/^\d+[-:]/.test(s) || /^\+\d{7,}$/.test(s) || (/^[+-]?\d+$/.test(s) && s.replace(/\D/g, "").length > 15) ? textRaw(field) : field;
}

/* ── formula dialects ────────────────────────────────────────────────────── */

/** "=SUM(A1:B2, Data!C3)" -> "of:=SUM([.A1:.B2]; [$Data.C3])" */
export function toOdfFormula(f: string): string {
  const body = prefixNewer(f, "COM.MICROSOFT.").replace(/^=/, "");
  let toks;
  try { toks = tokenize(body); } catch { return `of:=${body}`; }
  let out = "", last = 0;
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k];
    if (t.t === "," ) { out += body.slice(last, t.s) + ";"; last = t.e; continue; }
    if (t.t !== "ref" && t.t !== "lines") continue;
    const sheet = t.sheet ? `$${quoteSheet(t.sheet)}` : "";
    if (t.t === "lines") { out += body.slice(last, t.s) + `[${sheet}.${t.a}:.${t.b}]`; last = t.e; continue; }
    const nx = toks[k + 1], nr = toks[k + 2];
    if (nx?.t === ":" && nr?.t === "ref") {
      out += body.slice(last, t.s) + `[${sheet}.${t.ref}:.${nr.ref}]`;
      last = nr.e;
      k += 2;
      continue;
    }
    out += body.slice(last, t.s) + `[${sheet}.${t.ref}]`;
    last = t.e;
  }
  return `of:=${out}${body.slice(last)}`;
}

/** The inverse, for .ods import: "of:=SUM([.A1:.B2];[$Data.C3])" -> "=SUM(A1:B2,Data!C3)" */
export function fromOdfFormula(f: string): string {
  const s = f.replace(/^(of:|oooc:)?=?/, "");
  const REF = /"(?:[^"]|"")*"|;|\[(?:\$?('(?:[^']|'')+'|[^.\]:']*))?\.(\$?[A-Z]+\$?\d+|\$?[A-Z]+|\$?\d+|#REF!)(?::(?:\$?(?:'(?:[^']|'')+'|[^.\]']*))?\.(\$?[A-Z]+\$?\d+|\$?[A-Z]+|\$?\d+|#REF!))?\]/g;
  return unprefix(`=${s.replace(REF, (m, sh: string | undefined, a: string | undefined, b: string | undefined) => {
    if (m === ";") return ",";
    if (a === undefined) return m; // text in quotes
    if (a === "#REF!" || b === "#REF!") return "#REF!";
    const sheet = sh ? `${sh.startsWith("'") ? sh : quoteSheet(sh)}!` : "";
    // A whole column is A:A here, and [.A1:.A1048576] in files from older programs.
    const col = b && /^(\$?[A-Z]+)\$?1$/.exec(a), end = b && /^(\$?[A-Z]+)\$?1048576$/.exec(b);
    return col && end ? `${sheet}${col[1]}:${end[1]}` : b ? `${sheet}${a}:${b}` : `${sheet}${a}`;
  })}`);
}

/* ── what both formats share ─────────────────────────────────────────────── */

/** Everything a file says about a sheet besides its cells. */
type SheetLook = Partial<Pick<SheetFile, "formats" | "colWidths" | "freeze" | "cond">>;
export interface ExportOptions extends SheetLook {
  when?: string;
  title?: string;
  /** What values bring with them (TODAY() is a date), from evaluateWorkbook. */
  patterns?: Record<string, Record<string, string>>;
}
/** What an importer gives back: a workbook, with its looks beside it. */
export type ImportedBook = Workbook & Required<SheetLook>;

/** One sheet's cells in reading order, with the pattern each shows in. */
function layOut(cells: Record<string, string>, vals: Record<string, Scalar>, formats: Record<string, CellFormat>, patterns: Record<string, string>) {
  const names = new Set([...Object.keys(cells).filter((a) => cells[a] !== ""), ...Object.keys(formats).filter((a) => Object.keys(formats[a]).length)]);
  return [...names].flatMap((a) => {
    const p = parseAddr(a), raw = cells[a] ?? "";
    if (!p) return [];
    const v = raw === "" ? null : vals[a] !== undefined ? vals[a] : raw.startsWith("=") ? null : literal(raw);
    return [{ a, c: p.c, r: p.r, raw, v, f: formats[a] as CellFormat | undefined, nf: formats[a]?.nf ?? patterns[a] ?? literalPattern(raw) }];
  }).sort((x, y) => x.r - y.r || x.c - y.c);
}

/** What to keep in a cell for an imported number, and the format to keep beside it: a date
 *  reads as 2026-12-29 and a share as 12%, as if it had been typed. */
function numberRaw(v: number, text: string, nf: string | undefined): { raw: string; nf?: string } {
  let raw = text;
  if (nf && isPercentFormat(nf)) { const s = `${Number((v * 100).toPrecision(15))}%`; if (literal(s) === v) raw = s; }
  else if (nf && isDateFormat(nf) && !isElapsedFormat(nf)) raw = serialToIso(v) ?? text;
  return nf && nf !== literalPattern(raw) ? { raw, nf } : { raw };
}

/** Styled empty cells are kept only up to here: a file can style a million of them. */
const MAX_BLANK_STYLED = 20_000;
const MAX_ROW = 1_048_576, MAX_COL = 16_384;
/** Nodes in one part. 10,000 rows of 26 text columns need about a million. */
const MAX_NODES = 3_000_000;

/* ── .xlsx ───────────────────────────────────────────────────────────────── */

/** A width in screen pixels as the count of characters .xlsx keeps, and back (Calibri 11: 7 pixels a digit). */
const toChars = (px: number) => Number(((px - 5) / 7).toFixed(4));
const toPx = (chars: number) => Math.round(chars * 7 + 5);
const DEFAULT_CHARS = 13;

const ref = (q: { c1: number; r1: number; c2: number; r2: number }) => {
  const a = addr(q.c1, q.r1), b = addr(Math.min(q.c2, MAX_COL - 1), Math.min(q.r2, MAX_ROW - 1));
  return a === b ? a : `${a}:${b}`;
};

function rulesXml(rules: CondRule[], styles: ReturnType<typeof xlsxStyles>): string {
  const hex = (c: string) => `FF${c.slice(1).toUpperCase()}`;
  return rules.map((q, i) => {
    const pr = `priority="${i + 1}"`;
    let rule: string;
    if (q.kind === "scale") {
      const stops: Array<[string, string]> = [[`type="min"`, q.lo], ...(q.mid ? [[`type="percent" val="50"`, q.mid] as [string, string]] : []), [`type="max"`, q.hi]];
      rule = `<cfRule type="colorScale" ${pr}><colorScale>${stops.map(([t]) => `<cfvo ${t}/>`).join("")}${stops.map(([, c]) => `<color rgb="${hex(c)}"/>`).join("")}</colorScale></cfRule>`;
    } else {
      const dxf = `dxfId="${styles.rule({ bg: q.bg, color: q.color })}"`;
      if (q.kind === "text") {
        const t = escapeXml(q.text), inFormula = escapeXml(q.text.replace(/[~*?]/g, "~$&").replace(/"/g, '""'));
        rule = `<cfRule type="containsText" ${dxf} ${pr} operator="containsText" text="${t}"><formula>NOT(ISERROR(SEARCH("${inFormula}",${addr(q.c1, q.r1)})))</formula></cfRule>`;
      } else rule = `<cfRule type="cellIs" ${dxf} ${pr} operator="${{ gt: "greaterThan", lt: "lessThan", between: "between" }[q.kind]}"><formula>${q.a}</formula>${q.kind === "between" ? `<formula>${q.b}</formula>` : ""}</cfRule>`;
    }
    return `<conditionalFormatting sqref="${ref(q)}">${rule}</conditionalFormatting>`;
  }).join("");
}

export function toXlsx(book: Workbook, values: Record<string, Record<string, Scalar>>, opts: ExportOptions = {}): ZipEntry[] {
  // Excel allows 31 characters; formulas follow a name that has to be cut.
  const wb = renameSheets(book, uniqueNames(book.sheets.map((s) => s.name), 31, (n) => n.replace(/[\\/?*[\]:]/g, "_").replace(/^'+|'+$/g, "")));
  const styles = xlsxStyles();
  const sheetXml = (cells: Record<string, string>, name: string) => {
    const rows = new Map<number, string[]>();
    for (const { a, r, raw, v, f, nf } of layOut(cells, values[name] ?? {}, opts.formats?.[name] ?? {}, opts.patterns?.[name] ?? {})) {
      const id = styles.cell(f, nf, raw.startsWith("'")), at = `<c r="${a}"${id ? ` s="${id}"` : ""}`;
      let xml: string;
      if (raw === "") xml = `${at}/>`;
      else if (raw.startsWith("=")) {
        const fx = `<f>${escapeXml(prefixNewer(raw, "_xlfn.").slice(1))}</f>`;
        if (typeof v === "number") xml = `${at}>${fx}<v>${v}</v></c>`;
        else if (typeof v === "boolean") xml = `${at} t="b">${fx}<v>${v ? 1 : 0}</v></c>`;
        else if (isErr(v)) xml = `${at} t="e">${fx}<v>${escapeXml(v.error === "#CYCLE!" ? "#REF!" : v.error === "#ERROR!" ? "#NAME?" : v.error)}</v></c>`;
        else xml = `${at} t="str">${fx}<v>${escapeXml(v === null ? "" : String(v))}</v></c>`;
      } else if (typeof v === "number") xml = `${at}><v>${v}</v></c>`;
      else if (typeof v === "boolean") xml = `${at} t="b"><v>${v ? 1 : 0}</v></c>`;
      else xml = `${at} t="inlineStr"><is><t xml:space="preserve">${escapeXml(typeof v === "string" ? v : raw)}</t></is></c>`;
      if (!rows.has(r)) rows.set(r, []);
      rows.get(r)!.push(xml);
    }
    const fz = opts.freeze?.[name];
    const pane = fz && (fz.cols || fz.rows) ? `<pane${fz.cols ? ` xSplit="${fz.cols}"` : ""}${fz.rows ? ` ySplit="${fz.rows}"` : ""} topLeftCell="${addr(fz.cols, fz.rows)}" activePane="${fz.cols && fz.rows ? "bottomRight" : fz.rows ? "bottomLeft" : "topRight"}" state="frozen"/>` : "";
    const cols = Object.entries(opts.colWidths?.[name] ?? {}).map(([c, w]) => [colToIndex(c) + 1, w]).sort((x, y) => x[0] - y[0]);
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetViews><sheetView workbookViewId="0">${pane}</sheetView></sheetViews><sheetFormatPr defaultColWidth="${DEFAULT_CHARS}" defaultRowHeight="15"/>${cols.length ? `<cols>${cols.map(([c, w]) => `<col min="${c}" max="${c}" width="${toChars(w)}" customWidth="1"/>`).join("")}</cols>` : ""}<sheetData>${[...rows.entries()].map(([r, cs]) => `<row r="${r + 1}">${cs.join("")}</row>`).join("")}</sheetData>${rulesXml(opts.cond?.[name] ?? [], styles)}</worksheet>`;
  };
  const sheets = wb.sheets.map((s, i) => ({ name: s.name, path: `xl/worksheets/sheet${i + 1}.xml`, xml: sheetXml(s.cells, book.sheets[i].name) }));
  return [
    { path: "[Content_Types].xml", content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((s) => `<Override PartName="/${s.path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>` },
    { path: "_rels/.rels", content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>` },
    { path: "docProps/core.xml", content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:creator>Web-AIOS Calc</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${opts.when ?? "2026-01-01T00:00:00Z"}</dcterms:created></cp:coreProperties>` },
    { path: "xl/workbook.xml", content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets>${sheets.map((s, i) => `<sheet name="${escapeXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets><calcPr fullCalcOnLoad="1"/></workbook>` },
    { path: "xl/_rels/workbook.xml.rels", content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((s, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rIdS" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
    { path: "xl/styles.xml", content: styles.xml() },
    ...sheets.map((s) => ({ path: s.path, content: s.xml })),
  ];
}

const HOUSE = { bg: "#fff3bf" };

function readRules(doc: XNode, looks: Array<{ bg?: string; color?: string }>, color: ReturnType<typeof colorReader>): CondRule[] {
  const out: Array<{ at: number; q: CondRule }> = [];
  for (const block of all(doc, "conditionalFormatting")) for (const area of (attr(block, "sqref") ?? "").split(/\s+/)) {
    const [p, q = p] = area.split(":").map((x) => parseAddr(x));
    if (!p || !q) continue;
    const box = { c1: Math.min(p.c, q.c), r1: Math.min(p.r, q.r), c2: Math.max(p.c, q.c), r2: Math.max(p.r, q.r) };
    for (const rule of kids(block, "cfRule")) {
      const at = Number(attr(rule, "priority") ?? 0), type = attr(rule, "type"), op = attr(rule, "operator");
      const look = looks[Number(attr(rule, "dxfId") ?? -1)];
      // A rule that only changes a border or a font still marks its cells here.
      const paint = { ...HOUSE, ...look };
      const nums = kids(rule, "formula").map((f) => literal(textOf(f)));
      if (type === "colorScale") {
        const c = all(rule, "color").map(color);
        if (c.length >= 2 && c.every(Boolean)) out.push({ at, q: { ...box, kind: "scale", lo: c[0]!, hi: c[c.length - 1]!, ...(c.length > 2 ? { mid: c[1]! } : {}) } });
      } else if (type === "containsText" && attr(rule, "text")) out.push({ at, q: { ...box, kind: "text", text: attr(rule, "text")!, ...paint } });
      else if (type === "cellIs" && typeof nums[0] === "number") {
        if (op === "greaterThan" || op === "lessThan") out.push({ at, q: { ...box, kind: op === "greaterThan" ? "gt" : "lt", a: nums[0], ...paint } });
        else if (op === "between" && typeof nums[1] === "number") out.push({ at, q: { ...box, kind: "between", a: nums[0], b: nums[1], ...paint } });
      }
    }
  }
  return out.sort((x, y) => x.at - y.at).map((x) => x.q);
}

export function fromXlsx(files: Files): ImportedBook {
  const wbXml = parseXml(str(files, "xl/workbook.xml"));
  const rels = new Map(all(parseXml(str(files, "xl/_rels/workbook.xml.rels")), "Relationship").map((r) => [attr(r, "Id") ?? "", attr(r, "Target") ?? ""]));
  // <rPh> is a reading aid beside Japanese text, not part of it.
  const plain = (n: XNode) => kids(n).flatMap((k) => (local(k.name) === "t" ? [k] : local(k.name) === "r" ? kids(k, "t") : [])).map(textOf).join("");
  const shared = all(parseXml(str(files, "xl/sharedStrings.xml"), MAX_NODES), "si").map(plain);
  const color = colorReader(str(files, "xl/theme/theme1.xml"));
  const styles = readXlsxStyles(str(files, "xl/styles.xml"), color);
  // Old Mac workbooks count days from 1904.
  const epoch = /^(1|true)$/.test(attr(all(wbXml, "workbookPr")[0] ?? wbXml, "date1904") ?? "") ? 1462 : 0;
  const out: ImportedBook = { sheets: [], formats: {}, colWidths: {}, freeze: {}, cond: {} };
  all(wbXml, "sheet").forEach((sh, i) => {
    const target = rels.get(attr(sh, "id") ?? "") ?? `worksheets/sheet${i + 1}.xml`;
    const path = target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`;
    const doc = parseXml(str(files, path), MAX_NODES);
    const name = attr(sh, "name") ?? `Sheet${i + 1}`;
    const cells: Record<string, string> = {}, formats: Record<string, CellFormat> = {};
    const sharedF = new Map<string, { a: string; f: string }>();
    let blanks = 0, maxC = 0;
    for (const c of all(doc, "c")) {
      const a = attr(c, "r"), p = a ? parseAddr(a) : null;
      if (!a || !p) continue;
      const t = attr(c, "t");
      const { nf, ...look } = styles.cells[Number(attr(c, "s") ?? 0)] ?? {};
      const f = child(c, "f"), v = child(c, "v");
      let keep = nf;
      if (f) {
        const si = attr(f, "si");
        const ftext = unprefix(`=${textOf(f)}`);
        if (ftext !== "=") { cells[a] = ftext; if (si !== undefined) sharedF.set(si, { a, f: ftext }); }
        else if (si !== undefined && sharedF.has(si)) {
          // A shared formula: the master's formula, shifted to this cell.
          const m = sharedF.get(si)!, from = parseAddr(m.a)!;
          cells[a] = shiftFormula(m.f, p.r - from.r, p.c - from.c);
        }
      } else {
        const text = v ? textOf(v) : "";
        let raw = "";
        if (t === "s") raw = textRaw(shared[Number(v ? text : -1)] ?? "");
        else if (t === "inlineStr") raw = textRaw(plain(child(c, "is") ?? c));
        else if (t === "b") raw = text === "1" ? "TRUE" : "FALSE";
        else if (t === "str" || t === "e") raw = textRaw(text);
        else if (t === "d") raw = text.replace(/T00:00(:00)?(\.0+)?Z?$/, "").replace(/\.\d+Z?$|Z$/, "");
        else if (text !== "") {
          const n0 = Number(text), late = epoch && n0 >= 1 && nf && isDateFormat(nf) && !isElapsedFormat(nf), n = late ? n0 + epoch : n0;
          const got = Number.isFinite(n) ? numberRaw(n, late ? String(n) : text, nf) : { raw: textRaw(text), nf };
          raw = got.raw;
          keep = got.nf;
        }
        if (raw !== "") cells[a] = raw;
      }
      if (cells[a] !== undefined) maxC = Math.max(maxC, p.c);
      const format: CellFormat = keep ? { ...look, nf: keep } : look;
      if (Object.keys(format).length && (cells[a] !== undefined || blanks++ < MAX_BLANK_STYLED)) formats[a] = format;
    }
    out.sheets.push({ name, cells });
    if (Object.keys(formats).length) out.formats[name] = formats;
    const widths: Record<string, number> = {};
    for (const col of all(doc, "col")) {
      const w = Number(attr(col, "width"));
      if (!w || !/^(1|true)$/.test(attr(col, "customWidth") ?? "")) continue;
      for (let c = Number(attr(col, "min")) - 1; c >= 0 && c < Math.min(Number(attr(col, "max")), maxC + 1); c++) widths[indexToCol(c)] = Math.max(30, Math.min(800, toPx(w)));
    }
    if (Object.keys(widths).length) out.colWidths[name] = widths;
    const pane = all(doc, "pane")[0];
    if (pane && /^frozen/.test(attr(pane, "state") ?? "")) out.freeze[name] = { rows: Number(attr(pane, "ySplit") ?? 0) || 0, cols: Number(attr(pane, "xSplit") ?? 0) || 0 };
    const rules = readRules(doc, styles.rules, color);
    if (rules.length) out.cond[name] = rules;
  });
  if (!out.sheets.length) out.sheets.push({ name: "Sheet1", cells: {} });
  return out;
}

/* ── .ods ────────────────────────────────────────────────────────────────── */

/** Text as OpenDocument paragraphs: runs of spaces, tabs and line breaks each have their own element. */
const odfParas = (s: string) => s.split("\n").map((line) => `<text:p>${escapeXml(line).replace(/\t/g, "<text:tab/>").replace(/^ +| {2,}/g, (m) => `<text:s text:c="${m.length}"/>`)}</text:p>`).join("");

function odfText(n: XNode): string {
  return n.children.map((k) => {
    if (typeof k === "string") return k;
    switch (local(k.name)) {
      case "s": return " ".repeat(Math.min(1000, Number(attr(k, "c") ?? 1) || 1));
      case "tab": return "\t";
      case "line-break": return "\n";
      case "annotation": return "";
      default: return odfText(k);
    }
  }).join("");
}

const isoTime = (n: number) => { const s = Math.round(n * 86_400), two = (x: number) => String(x).padStart(2, "0"); return `PT${two(Math.floor(s / 3600))}H${two(Math.floor(s / 60) % 60)}M${two(s % 60)}S`; };

export function toOds(book: Workbook, values: Record<string, Record<string, Scalar>>, opts: ExportOptions = {}): ZipEntry[] {
  const wb = renameSheets(book, uniqueNames(book.sheets.map((s) => s.name), 200, (n) => n.replace(/[\\/?*[\]:]/g, "_").replace(/^'+|'+$/g, "")));
  const styles = odsStyles();
  const tables = wb.sheets.map((s, si) => {
    const name = book.sheets[si].name;
    const widths = opts.colWidths?.[name] ?? {};
    const cells = layOut(s.cells, values[name] ?? {}, opts.formats?.[name] ?? {}, opts.patterns?.[name] ?? {});
    let body = "", open = false, atR = 0, atC = 0, maxC = 0;
    for (const { c, r, raw, v, f, nf } of cells) {
      if (open && r >= atR) { body += "</table:table-row>"; open = false; }
      if (!open) {
        if (r > atR) body += `<table:table-row${r - atR > 1 ? ` table:number-rows-repeated="${r - atR}"` : ""}><table:table-cell/></table:table-row>`;
        body += "<table:table-row>";
        open = true;
        atR = r + 1;
        atC = 0;
      }
      if (c > atC) body += `<table:table-cell${c - atC > 1 ? ` table:number-columns-repeated="${c - atC}"` : ""}/>`;
      atC = c + 1;
      maxC = Math.max(maxC, c);
      const style = styles.cell(f, nf), look = style ? ` table:style-name="${style}"` : "";
      if (raw === "") { body += `<table:table-cell${look}/>`; continue; }
      const head = `<table:table-cell${look}${raw.startsWith("=") ? ` table:formula="${escapeXml(toOdfFormula(raw))}"` : ""}`;
      if (typeof v === "number") {
        const iso = nf && isDateFormat(nf) && !isElapsedFormat(nf) ? serialToIso(v) : null;
        const type = nf && isPercentFormat(nf) ? `"percentage" office:value="${v}"`
          : iso && v >= 1 ? `"date" office:date-value="${iso.replace(" ", "T").replace(/(T\d\d:\d\d)$/, "$1:00")}"`
          : nf && isDateFormat(nf) && v >= 0 && (iso || isElapsedFormat(nf)) ? `"time" office:time-value="${isoTime(v)}"`
          : `"float" office:value="${v}"`;
        body += `${head} office:value-type=${type}>${odfParas(nf ? formatWithPattern(v, nf) : String(v))}</table:table-cell>`;
      } else if (typeof v === "boolean") body += `${head} office:value-type="boolean" office:boolean-value="${v}"><text:p>${v ? "TRUE" : "FALSE"}</text:p></table:table-cell>`;
      else body += `${head} office:value-type="string">${odfParas(isErr(v) ? v.error : v === null ? "" : v)}</table:table-cell>`;
    }
    if (open) body += "</table:table-row>";
    let cols = "";
    const last = Math.max(maxC, ...Object.keys(widths).map(colToIndex));
    for (let c = 0; c <= last;) {
      const w = widths[indexToCol(c)];
      let n = 1;
      while (c + n <= last && widths[indexToCol(c + n)] === w) n++;
      cols += `<table:table-column${w ? ` table:style-name="${styles.column(w)}"` : ""}${n > 1 ? ` table:number-columns-repeated="${n}"` : ""}/>`;
      c += n;
    }
    return `<table:table table:name="${escapeXml(s.name)}">${cols}${body || "<table:table-row><table:table-cell/></table:table-row>"}</table:table>`;
  });
  const content = `<?xml version="1.0" encoding="UTF-8"?><office:document-content ${ODF_NS} ${SHEET_NS}>${styles.xml()}<office:body><office:spreadsheet>${tables.join("")}</office:spreadsheet></office:body></office:document-content>`;
  // Frozen panes are a view setting in this format, kept apart from the sheet.
  const item = (name: string, type: string, v: string | number) => `<config:config-item config:name="${name}" config:type="${type}">${v}</config:config-item>`;
  const views = wb.sheets.map((s, i) => {
    const fz = opts.freeze?.[book.sheets[i].name];
    if (!fz || !(fz.cols || fz.rows)) return "";
    const side = (way: string, n: number) => (n ? item(`${way}SplitMode`, "short", 2) + item(`${way}SplitPosition`, "int", n) : "");
    return `<config:config-item-map-entry config:name="${escapeXml(s.name)}">${side("Horizontal", fz.cols)}${side("Vertical", fz.rows)}${item("ActiveSplitRange", "short", fz.cols && fz.rows ? 3 : fz.rows ? 2 : 1)}${item("PositionRight", "int", fz.cols)}${item("PositionBottom", "int", fz.rows)}</config:config-item-map-entry>`;
  }).join("");
  const settings = views && `<?xml version="1.0" encoding="UTF-8"?><office:document-settings xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0" xmlns:ooo="http://openoffice.org/2004/office" office:version="1.3"><office:settings><config:config-item-set config:name="ooo:view-settings"><config:config-item-map-indexed config:name="Views"><config:config-item-map-entry>${item("ViewId", "string", "view1")}<config:config-item-map-named config:name="Tables">${views}</config:config-item-map-named></config:config-item-map-entry></config:config-item-map-indexed></config:config-item-set></office:settings></office:document-settings>`;
  const mime = "application/vnd.oasis.opendocument.spreadsheet";
  return [
    { path: "mimetype", content: mime },
    { path: "META-INF/manifest.xml", content: odfManifest(mime, ["content.xml", "styles.xml", "meta.xml", ...(settings ? ["settings.xml"] : [])].map((path) => ({ path, type: "text/xml" }))) },
    { path: "content.xml", content },
    { path: "styles.xml", content: `<?xml version="1.0" encoding="UTF-8"?><office:document-styles ${ODF_NS}><office:styles><style:style style:name="Default" style:family="table-cell"/></office:styles></office:document-styles>` },
    { path: "meta.xml", content: odfMeta(opts.title ?? "Spreadsheet", opts.when ?? "2026-01-01T00:00:00Z") },
    ...(settings ? [{ path: "settings.xml", content: settings }] : []),
  ];
}

/** Cells a file may ask for by repeating one of them. */
const MAX_REPEATED = 500_000;

export function fromOds(files: Files): ImportedBook {
  const content = parseXml(str(files, "content.xml"), MAX_NODES);
  const styles = readOdsStyles([content, parseXml(str(files, "styles.xml"))]);
  const out: ImportedBook = { sheets: [], formats: {}, colWidths: {}, freeze: {}, cond: {} };
  const count = (n: XNode, name: string, max: number) => Math.max(1, Math.min(max, Math.floor(Number(attr(n, name) ?? 1)) || 1));
  // Rows and columns can sit inside header and outline groups, to any depth.
  const inside = (n: XNode, item: string): XNode[] => kids(n).flatMap((k) => (local(k.name) === item ? [k] : new RegExp(`^${item}s$|^${item.replace("table-", "table-header-")}s$|^${item}-group$`).test(local(k.name)) ? inside(k, item) : []));
  let budget = MAX_REPEATED;
  all(content, "table").forEach((tbl, i) => {
    const name = attr(tbl, "name") ?? `Sheet${i + 1}`;
    const cells: Record<string, string> = {}, formats: Record<string, CellFormat> = {};
    const cols = inside(tbl, "table-column").map((n) => ({ n: count(n, "number-columns-repeated", MAX_COL), w: styles.width(attr(n, "style-name")) }));
    let r = 0, blanks = 0, maxC = 0;
    for (const row of inside(tbl, "table-row")) {
      const rowRep = count(row, "number-rows-repeated", MAX_ROW);
      const rowCells: Array<{ c: number; raw: string; f: CellFormat }> = [];
      let c = 0;
      for (const cell of kids(row).filter((k) => /^(covered-)?table-cell$/.test(local(k.name)))) {
        const rep = count(cell, "number-columns-repeated", MAX_COL);
        const fx = attr(cell, "formula"), type = attr(cell, "value-type");
        const { nf, ...look } = styles.cell(attr(cell, "style-name"));
        let raw = "", keep = nf;
        if (fx) raw = fromOdfFormula(fx);
        else if (type === "float" || type === "currency" || type === "percentage") {
          const v = attr(cell, "value") ?? "";
          const got = numberRaw(Number(v), v, nf ?? (type === "percentage" ? "0%" : undefined));
          raw = got.raw;
          // A share with no format of its own shows the digits it has.
          keep = nf ? got.nf : undefined;
        } else if (type === "date") raw = (attr(cell, "date-value") ?? "").replace(/T00:00(:00)?(\.0+)?$/, "").replace(/(T\d\d:\d\d:\d\d)\.\d+$/, "$1").replace(/(T\d\d:\d\d):00$/, "$1").replace("T", " ");
        else if (type === "time") {
          const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)(?:[.,]\d+)?S)?$/.exec(attr(cell, "time-value") ?? "");
          const v = m ? (Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0)) / 86_400 : NaN;
          raw = v < 1 ? serialToIso(v) ?? String(v) : Number.isFinite(v) ? String(v) : "";
          if (v >= 1 && !keep) keep = "[h]:mm:ss";
        } else if (type === "boolean") raw = attr(cell, "boolean-value") === "true" ? "TRUE" : "FALSE";
        else raw = textRaw(kids(cell, "p").map(odfText).join("\n"));
        if (keep && keep === literalPattern(raw)) keep = undefined;
        const f: CellFormat = keep ? { ...look, nf: keep } : look, styled = Object.keys(f).length > 0;
        if (raw !== "" || (styled && rep < 1000 && rowRep < 1000)) for (let k = 0; k < rep && budget > 0; k++) { if (k) budget--; rowCells.push({ c: c + k, raw, f }); }
        c += rep;
      }
      for (let k = 0; k < rowRep && rowCells.length && budget > 0; k++) {
        if (k) budget -= rowCells.length;
        for (const { c: cc, raw, f } of rowCells) {
          const a = addr(cc, r + k);
          if (raw !== "") { cells[a] = raw; maxC = Math.max(maxC, cc); }
          if (Object.keys(f).length && (raw !== "" || blanks++ < MAX_BLANK_STYLED)) formats[a] = f;
        }
      }
      r += rowRep;
    }
    out.sheets.push({ name, cells });
    if (Object.keys(formats).length) out.formats[name] = formats;
    const widths: Record<string, number> = {};
    let c = 0;
    for (const col of cols) { if (col.w) for (let k = c; k < Math.min(c + col.n, maxC + 1); k++) widths[indexToCol(k)] = Math.max(30, Math.min(800, col.w)); c += col.n; }
    if (Object.keys(widths).length) out.colWidths[name] = widths;
  });
  for (const t of all(parseXml(str(files, "settings.xml")), "config-item-map-named").filter((n) => attr(n, "name") === "Tables")) for (const e of kids(t)) {
    const items = new Map(kids(e, "config-item").map((k) => [attr(k, "name"), Number(textOf(k)) || 0]));
    const held = (way: string) => (items.get(`${way}SplitMode`) === 2 ? items.get(`${way}SplitPosition`) ?? 0 : 0);
    const rows = held("Vertical"), n = held("Horizontal"), name = attr(e, "name");
    if (name && (rows || n)) out.freeze[name] = { rows, cols: n };
  }
  if (!out.sheets.length) out.sheets.push({ name: "Sheet1", cells: {} });
  return out;
}
