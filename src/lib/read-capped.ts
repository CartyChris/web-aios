/* Read a body without ever holding more than `cap` bytes of it. PURE: a stream in, bytes out.
   The count is of the bytes as they arrive here, so after decompression: a few hundred KB of
   gzip can inflate to hundreds of MB, and checking the size after buffering is too late. */

/** The whole body, or null (with the stream cancelled) as soon as it passes `cap`. */
export async function readCapped(body: ReadableStream<Uint8Array> | null, cap: number): Promise<Uint8Array<ArrayBuffer> | null> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) { await reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return out;
}
