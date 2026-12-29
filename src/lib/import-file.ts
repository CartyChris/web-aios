/* Files coming in from the computer and going back out.

   In: a file is kept as text only if it is text. Reading a PDF or a zip as text replaces every
   byte that is not UTF-8, and nothing can bring those back.
   Out: what is stored as a data: URL leaves as its bytes.

   PURE. */

import { dataUrlToBytes } from "./data-url";
import { dirOf, baseName, joinPath, normPath } from "./vfsops";

/** The largest file kept as text or as a picture, and the largest other binary. Storage holds a
 *  few megabytes in all, and a binary takes a third more room there than on disk. */
export const MAX_IMPORT = 2 * 1024 * 1024;
export const MAX_BINARY = 1.5 * 1024 * 1024;

/** "a.md" -> "a 2.md", then "a 3.md": the first name nothing uses, a folder's included. */
export function freeName(existing: string[], path: string): string {
  const p = normPath(path);
  const taken = (q: string) => existing.some((x) => x === q || x.startsWith(q + "/"));
  if (!taken(p)) return p;
  const name = baseName(p);
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let i = 2; ; i++) {
    const q = joinPath(dirOf(p), `${stem} ${i}${ext}`);
    if (!taken(q)) return q;
  }
}

const startsWith = (b: Uint8Array, sig: number[]) => sig.every((x, i) => b[i] === x);

/** The text in a file, or null when it is not a text file. */
export function decodeText(b: Uint8Array): string | null {
  if (startsWith(b, [0x25, 0x50, 0x44, 0x46, 0x2d])) return null; // %PDF-, which can be all ASCII
  if (startsWith(b, [0xff, 0xfe])) return new TextDecoder("utf-16le").decode(b);
  if (startsWith(b, [0xfe, 0xff])) return new TextDecoder("utf-16be").decode(b);
  // Control characters other than backspace, tab, line breaks and escape do not occur in text.
  if (b.some((c) => c < 8 || (c > 13 && c < 32 && c !== 27))) return null;
  try { return new TextDecoder("utf-8", { fatal: true }).decode(b); }
  // An older text file (a CSV from Excel, say): one byte per letter.
  catch { return new TextDecoder("windows-1252").decode(b); }
}

const TEXT_EXT = new Set("txt md markdown html htm css js mjs cjs jsx ts tsx mts cts json csv tsv xml yml yaml toml ini py sh log ics".split(" "));

/** What to put in a download or an archive. A text file that merely contains a data: URL stays text. */
export function fileContent(name: string, content: string): string | Uint8Array {
  if (TEXT_EXT.has((name.split(".").pop() ?? "").toLowerCase())) return content;
  return dataUrlToBytes(content)?.bytes ?? content;
}
