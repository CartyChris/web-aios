/* A data: URL as the bytes it stands for.

   The file system stores text, so pictures, PDFs and archives live in it as data: URLs. A
   download has to hand over the real bytes: written out as it is stored, a .png holds text and
   nothing opens it.

   PURE. The header is matched strictly, because a YAML file may well start with "data:". */

const HEADER = /^data:(?:([\w.+-]+\/[\w.+-]+)((?:;[\w-]+=[^;,\s]*)*))?(;base64)?$/i;

export function dataUrlToBytes(s: string): { mime: string; bytes: Uint8Array } | null {
  const from = s.search(/\S/);
  if (from < 0 || s.slice(from, from + 5).toLowerCase() !== "data:") return null;
  const comma = s.indexOf(",", from);
  if (comma < 0 || comma - from > 300) return null;
  const m = HEADER.exec(s.slice(from, comma));
  if (!m) return null;
  const mime = (m[1] ?? "text/plain").toLowerCase();
  const body = s.slice(comma + 1).trim();
  if (m[3]) {
    let bin: string;
    try { bin = atob(body); } catch { return null; }
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return { mime, bytes };
  }
  // Percent-encoded: %XX is one byte, whatever it means as text.
  const raw = new TextEncoder().encode(body);
  const out = new Uint8Array(raw.length);
  let n = 0;
  for (let i = 0; i < raw.length; i++) {
    const hex = raw[i] === 37 ? String.fromCharCode(raw[i + 1] ?? 0, raw[i + 2] ?? 0) : "";
    if (/^[0-9a-f]{2}$/i.test(hex)) { out[n++] = parseInt(hex, 16); i += 2; }
    else out[n++] = raw[i];
  }
  return { mime, bytes: out.slice(0, n) };
}
