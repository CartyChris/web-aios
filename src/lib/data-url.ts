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

const MIME: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", bmp: "image/bmp", ico: "image/x-icon", heic: "image/heic", svg: "image/svg+xml",
  pdf: "application/pdf", zip: "application/zip", mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", mp4: "video/mp4", webm: "video/webm",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export function bytesToDataUrl(name: string, bytes: Uint8Array): string {
  let bin = "";
  // In slices: one call with a million arguments overflows the stack.
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${MIME[(name.split(".").pop() ?? "").toLowerCase()] ?? "application/octet-stream"};base64,${btoa(bin)}`;
}
