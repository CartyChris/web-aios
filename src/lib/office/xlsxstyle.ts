/* ────────────────────────────────────────────────────────────────────────────
   The styles part of an .xlsx file, both ways.

   Excel keeps each font, fill and number format once, and a cell points at a
   combination of them by number. Writing collects the combinations a workbook
   uses; reading turns each number back into the format Sheets keeps per cell.

   PURE.
   ──────────────────────────────────────────────────────────────────────────── */

import { escapeXml, parseXml, all, kids, child, attr, type XNode } from "./xml";
import type { CellFormat } from "./files";
import { readPattern } from "./numfmt";
import type { Look } from "./sheetcond";

/** Formats every program knows by number, so files do not spell them out. */
const BUILTIN: Record<number, string> = {
  1: "0", 2: "0.00", 3: "#,##0", 4: "#,##0.00", 9: "0%", 10: "0.00%", 11: "0.00E+00", 12: "# ?/?", 13: "# ??/??", 14: "m/d/yyyy", 15: "d-mmm-yy", 16: "d-mmm", 17: "mmm-yy",
  18: "h:mm AM/PM", 19: "h:mm:ss AM/PM", 20: "h:mm", 21: "h:mm:ss", 22: "m/d/yyyy h:mm", 37: "#,##0;(#,##0)", 38: "#,##0;[Red](#,##0)", 39: "#,##0.00;(#,##0.00)", 40: "#,##0.00;[Red](#,##0.00)",
  45: "mm:ss", 46: "[h]:mm:ss", 47: "mm:ss.0", 48: "##0.0E+0", 49: "@",
};
// Number 14 is "the short date of whoever opens the file", so a date is always written out.
const KNOWN = new Map([1, 2, 3, 4, 9, 10, 11, 49].map((id) => [BUILTIN[id], id]));

const NS = `xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"`;
const argb = (c: string) => `FF${c.slice(1).toUpperCase()}`;

/** Things kept once and pointed at by number. */
function pool(...first: string[]) {
  const at = new Map(first.map((x, i) => [x, i]));
  return { put(x: string) { if (!at.has(x)) at.set(x, at.size); return at.get(x)!; }, get size() { return at.size; }, xml: () => [...at.keys()].join("") };
}

export function xlsxStyles() {
  const fonts = pool(`<font><sz val="11"/><name val="Calibri"/><family val="2"/></font>`);
  const fills = pool(`<fill><patternFill patternType="none"/></fill>`, `<fill><patternFill patternType="gray125"/></fill>`);
  const nums = new Map<string, number>();
  const xfs = pool(`<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>`);
  const dxfs = pool();
  const numId = (nf: string | undefined) => {
    if (!nf || readPattern(nf).kind === "general") return 0;
    const known = KNOWN.get(nf);
    if (known !== undefined) return known;
    if (!nums.has(nf)) nums.set(nf, 164 + nums.size);
    return nums.get(nf)!;
  };
  return {
    /** The number a cell points at. `quote` is the apostrophe: it keeps "007" text when the cell is edited there. */
    cell(f: CellFormat | undefined, nf: string | undefined, quote: boolean): number {
      const num = numId(nf);
      const font = f?.b || f?.i || f?.color ? fonts.put(`<font>${f.b ? "<b/>" : ""}${f.i ? "<i/>" : ""}<sz val="11"/>${f.color ? `<color rgb="${argb(f.color)}"/>` : ""}<name val="Calibri"/><family val="2"/></font>`) : 0;
      const fill = f?.bg ? fills.put(`<fill><patternFill patternType="solid"><fgColor rgb="${argb(f.bg)}"/><bgColor indexed="64"/></patternFill></fill>`) : 0;
      if (!num && !font && !fill && !f?.align && !quote) return 0;
      const head = `<xf numFmtId="${num}" fontId="${font}" fillId="${fill}" borderId="0" xfId="0"${quote ? ` quotePrefix="1"` : ""}${num ? ` applyNumberFormat="1"` : ""}${font ? ` applyFont="1"` : ""}${fill ? ` applyFill="1"` : ""}`;
      return xfs.put(f?.align ? `${head} applyAlignment="1"><alignment horizontal="${f.align}"/></xf>` : `${head}/>`);
    },
    /** The look a conditional rule gives. */
    rule(l: Look): number {
      return dxfs.put(`<dxf>${l.color ? `<font><color rgb="${argb(l.color)}"/></font>` : ""}${l.bg ? `<fill><patternFill patternType="solid"><fgColor rgb="${argb(l.bg)}"/><bgColor rgb="${argb(l.bg)}"/></patternFill></fill>` : ""}</dxf>`);
    },
    xml(): string {
      return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet ${NS}>${nums.size ? `<numFmts count="${nums.size}">${[...nums].map(([nf, id]) => `<numFmt numFmtId="${id}" formatCode="${escapeXml(nf)}"/>`).join("")}</numFmts>` : ""}<fonts count="${fonts.size}">${fonts.xml()}</fonts><fills count="${fills.size}">${fills.xml()}</fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.size}">${xfs.xml()}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles><dxfs count="${dxfs.size}">${dxfs.xml()}</dxfs></styleSheet>`;
    },
  };
}

/* ── reading ─────────────────────────────────────────────────────────────── */

export type ReadColor = (n: XNode | undefined) => string | undefined;

/** Colours as #rrggbb. A file names one directly, or by its place in the workbook's theme. */
export function colorReader(themeXml: string): ReadColor {
  const scheme = all(parseXml(themeXml), "clrScheme")[0];
  const named = scheme ? kids(scheme).map((k) => { const c = kids(k)[0]; return c ? attr(c, "lastClr") ?? attr(c, "val") ?? "" : ""; }) : [];
  // Excel counts light before dark, the theme lists dark before light.
  const theme = [named[1], named[0], named[3], named[2], ...named.slice(4)];
  return (n) => {
    if (!n) return undefined;
    const rgb = attr(n, "rgb") ?? theme[Number(attr(n, "theme") ?? -1)];
    if (!rgb || !/^([0-9a-f]{2})?[0-9a-f]{6}$/i.test(rgb)) return undefined;
    const tint = Math.max(-1, Math.min(1, Number(attr(n, "tint") ?? 0) || 0));
    const hex = rgb.slice(-6).match(/../g)!.map((x) => { const v = parseInt(x, 16); return Math.round(tint < 0 ? v * (1 + tint) : v + (255 - v) * tint).toString(16).padStart(2, "0"); });
    return `#${hex.join("")}`;
  };
}

export interface ReadStyles { cells: CellFormat[]; rules: Look[] }

export function readXlsxStyles(stylesXml: string, color: ReadColor): ReadStyles {
  const root = child(parseXml(stylesXml), "styleSheet");
  if (!root) return { cells: [], rules: [] };
  const list = (name: string, item: string) => { const l = child(root, name); return l ? kids(l, item) : []; };
  const nums = new Map(list("numFmts", "numFmt").map((n) => [Number(attr(n, "numFmtId")), attr(n, "formatCode") ?? ""]));
  const on = (n: XNode, name: string) => { const c = child(n, name); return !!c && !/^(0|false|none)$/.test(attr(c, "val") ?? "1"); };
  // Black is the colour of ordinary text, which Sheets draws to suit the desktop's theme.
  const text = (n: XNode | undefined) => { const c = color(n); return c === "#000000" ? undefined : c; };
  const fonts = list("fonts", "font").map((n) => ({ b: on(n, "b"), i: on(n, "i"), color: text(child(n, "color")) }));
  const fills = list("fills", "fill").map((n) => { const p = child(n, "patternFill"); return p && attr(p, "patternType") !== "none" && attr(p, "patternType") !== "gray125" ? color(child(p, "fgColor")) : undefined; });
  const cells = list("cellXfs", "xf").map((x) => {
    const f: CellFormat = {};
    const id = Number(attr(x, "numFmtId") ?? 0), nf = nums.get(id) ?? BUILTIN[id];
    if (nf && readPattern(nf).kind !== "general") f.nf = nf;
    const font = fonts[Number(attr(x, "fontId") ?? 0)];
    if (font?.b) f.b = true;
    if (font?.i) f.i = true;
    if (font?.color) f.color = font.color;
    const bg = fills[Number(attr(x, "fillId") ?? 0)];
    if (bg) f.bg = bg;
    const al = child(x, "alignment"), h = al && attr(al, "horizontal");
    if (h === "left" || h === "center" || h === "right") f.align = h;
    return f;
  });
  const rules = list("dxfs", "dxf").map((d) => {
    const p = all(d, "patternFill")[0], font = child(d, "font");
    const bg = p && (color(child(p, "bgColor")) ?? color(child(p, "fgColor"))), c = font && color(child(font, "color"));
    return { ...(bg ? { bg } : {}), ...(c ? { color: c } : {}) };
  });
  return { cells, rules };
}
