/* ────────────────────────────────────────────────────────────────────────────
   Names inside formulas: sheets that were renamed, and functions whose names
   differ from one file format to another.

   Everything goes through the engine's own tokenizer, so text in quotes that
   happens to look like a name is left alone.

   PURE.
   ──────────────────────────────────────────────────────────────────────────── */

import { parseAddr, rewriteTokens, type Workbook } from "./formula";

/** A sheet name as a formula writes it: quoted when it has a space, or could be read as a cell. */
export function quoteSheet(name: string): string {
  return /^[A-Za-z_][\w.]*$/.test(name) && !parseAddr(name) && !/^(R|C|RC|R\d+C\d*|TRUE|FALSE)$/i.test(name) ? name : `'${name.replace(/'/g, "''")}'`;
}

/** Point a formula at sheets' new names. `to` gives the new name, or undefined for no change. */
export function renameSheetRefs(src: string, to: (name: string) => string | undefined): string {
  return rewriteTokens(src, (t, _all, _i, body) => {
    if ((t.t !== "ref" && t.t !== "lines") || t.sheet === undefined) return null;
    const next = to(t.sheet);
    return next === undefined || next === t.sheet ? null : `${quoteSheet(next)}!${body.slice(t.e - t.ref.length, t.e)}`;
  });
}

/** The workbook with its sheets renamed by position, formulas following. Two sheets that had the
 *  same name cannot be told apart in a formula, so such a formula keeps meaning the first. */
export function renameSheets(wb: Workbook, names: string[]): Workbook {
  const map = new Map<string, string>();
  wb.sheets.forEach((s, i) => { const k = s.name.toLowerCase(); if (!map.has(k)) map.set(k, names[i]); });
  if (wb.sheets.every((s, i) => s.name === names[i])) return wb;
  return {
    sheets: wb.sheets.map((s, i) => ({
      ...s,
      name: names[i],
      cells: Object.fromEntries(Object.entries(s.cells).map(([a, raw]) => [a, raw.startsWith("=") && raw.includes("!") ? renameSheetRefs(raw, (n) => map.get(n.toLowerCase())) : raw])),
    })),
  };
}

/** Names that a format accepts: cleaned, at most `max` long, and still different from each other. */
export function uniqueNames(names: string[], max: number, clean: (n: string) => string): string[] {
  const seen = new Set<string>();
  return names.map((n, i) => {
    const base = clean(n) || `Sheet${i + 1}`;
    let name = base.slice(0, max);
    for (let k = 2; seen.has(name.toLowerCase()); k++) name = `${base.slice(0, max - String(k).length - 1)} ${k}`;
    seen.add(name.toLowerCase());
    return name;
  });
}

/** Functions younger than the .xlsx and OpenDocument standards: both formats store them under a longer name. */
const NEWER = new Set(["IFS", "CONCAT", "TEXTJOIN", "XLOOKUP", "MAXIFS", "MINIFS"]);

export function prefixNewer(src: string, prefix: string): string {
  return rewriteTokens(src, (t, all, i) => (t.t === "ident" && NEWER.has(t.v) && all[i + 1]?.t === "(" ? `${prefix}${t.v}` : null));
}

/** Take the prefixes off again, whichever program wrote them. */
export function unprefix(src: string): string {
  return src.split(/("(?:[^"]|"")*")/).map((part, i) => (i % 2 ? part : part.replace(/_xlfn\.(_xlws\.)?|\bCOM\.MICROSOFT\./gi, ""))).join("");
}
