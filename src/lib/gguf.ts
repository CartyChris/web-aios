/* GGUF files: read the header so a picked file can be checked before it is copied
   into the phone's storage, and describe it in plain words. Pure: bytes in, facts out.

   Layout (llama.cpp docs/gguf.md): "GGUF", u32 version, u64 tensor count, u64
   key/value count, then key/value pairs (u64-length string key, u32 type, value).
   The general.* and architecture keys come first, the big tokenizer arrays last, so
   the first megabyte is enough; a header cut short just yields fewer facts. */

export interface GgufInfo {
  version: number;
  tensors: number;
  kvCount: number;
  architecture?: string;
  name?: string;
  /** Context length the model was trained for. */
  contextLength?: number;
  /** Quantisation, for example "Q4_K_M". */
  quant?: string;
  /* The numbers that size the attention cache (the memory estimate in gguf-settings.ts
     needs them). Named after the GGUF keys; each is present only when the header had it. */
  /** Number of layers (`{arch}.block_count`). */
  blockCount?: number;
  /** Width of the model (`{arch}.embedding_length`). */
  embeddingLength?: number;
  /** Attention heads (`{arch}.attention.head_count`). */
  headCount?: number;
  /** Heads the cache keeps (`{arch}.attention.head_count_kv`): one number, or one per layer. */
  headCountKv?: number | number[];
  /** Size of one key head (`{arch}.attention.key_length`), when it is not width / heads. */
  keyLength?: number;
  /** Size of one value head (`{arch}.attention.value_length`). */
  valueLength?: number;
}
export type GgufResult = { ok: true; info: GgufInfo } | { ok: false; reason: string };

/** How many leading bytes readGgufHeader needs to see. */
export const GGUF_HEAD_BYTES = 1 << 20;

const FILE_TYPES: Record<number, string> = {
  0: "F32", 1: "F16", 2: "Q4_0", 3: "Q4_1", 7: "Q8_0", 8: "Q5_0", 9: "Q5_1", 10: "Q2_K", 11: "Q3_K_S", 12: "Q3_K_M",
  13: "Q3_K_L", 14: "Q4_K_S", 15: "Q4_K_M", 16: "Q5_K_S", 17: "Q5_K_M", 18: "Q6_K", 32: "BF16",
};
// Byte width of each fixed-size value type: u8 i8 u16 i16 u32 i32 f32 bool, u64 i64 f64.
const WIDTH: Record<number, number> = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };
const MAX_KEY = 256;
const MAX_STRING = 1 << 16;
/** Keys (by ending, because the architecture name comes first in them) read as whole numbers. */
const INT_KEYS = [".context_length", ".block_count", ".embedding_length", ".attention.head_count", ".attention.head_count_kv", ".attention.key_length", ".attention.value_length"];
const MAX_PER_LAYER = 1024;

class Short extends Error {}

export function readGgufHeader(bytes: Uint8Array): GgufResult {
  if (bytes.length < 24) return { ok: false, reason: "This file is too small to be a GGUF model." };
  if (bytes[0] !== 0x47 || bytes[1] !== 0x47 || bytes[2] !== 0x55 || bytes[3] !== 0x46) {
    return { ok: false, reason: "This is not a GGUF file (it does not start with GGUF). Pick a .gguf model." };
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 4;
  const need = (n: number) => { if (pos + n > bytes.length) throw new Short(); };
  const u32 = () => { need(4); const v = dv.getUint32(pos, true); pos += 4; return v; };
  const u64 = () => { need(8); const v = Number(dv.getBigUint64(pos, true)); pos += 8; return v; };
  const str = (cap: number) => {
    const n = u64();
    if (n > cap) throw new Short();
    need(n);
    const s = new TextDecoder().decode(bytes.subarray(pos, pos + n));
    pos += n;
    return s;
  };
  const version = u32();
  if (version < 2 || version > 3) return { ok: false, reason: `GGUF version ${version} is not supported (versions 2 and 3 are).` };
  const tensors = u64();
  const kvCount = u64();
  const info: GgufInfo = { version, tensors, kvCount };
  const skip = (type: number): void => {
    if (type === 8) { const n = u64(); need(n); pos += n; return; }
    if (type === 9) {
      const inner = u32();
      const count = u64();
      const w = WIDTH[inner];
      if (w) { need(count * w); pos += count * w; return; }
      for (let i = 0; i < count; i++) skip(inner);
      return;
    }
    const w = WIDTH[type];
    if (!w) throw new Short();
    need(w);
    pos += w;
  };
  const wanted: Record<string, number | string | number[]> = {};
  try {
    for (let i = 0; i < Math.min(kvCount, 4096); i++) {
      const key = str(MAX_KEY);
      const type = u32();
      const keep = key === "general.architecture" || key === "general.name" || key === "general.file_type" || INT_KEYS.some((k) => key.endsWith(k));
      if (keep && type === 8) wanted[key] = str(MAX_STRING);
      else if (keep && (type === 4 || type === 5)) wanted[key] = u32();
      else if (type === 9 && key.endsWith(".attention.head_count_kv")) {
        // A few models give the cache heads per layer. Read a short list of 32-bit numbers, skip anything else.
        const at = pos;
        const inner = u32();
        const count = u64();
        if ((inner === 4 || inner === 5) && count > 0 && count <= MAX_PER_LAYER) {
          need(count * 4);
          const list: number[] = [];
          for (let j = 0; j < count; j++) { list.push(dv.getUint32(pos, true)); pos += 4; }
          wanted[key] = list;
        } else { pos = at; skip(9); }
      } else skip(type);
    }
  } catch (e) {
    if (!(e instanceof Short)) throw e;
    // Cut short or odd: report what was read so far (the magic and version were fine).
  }
  gather(info, wanted);
  return { ok: true, info };
}

function gather(info: GgufInfo, w: Record<string, number | string | number[]>): void {
  const arch = w["general.architecture"];
  if (typeof arch === "string") info.architecture = arch;
  const name = w["general.name"];
  if (typeof name === "string" && name) info.name = name.slice(0, 120);
  const ft = w["general.file_type"];
  if (typeof ft === "number") info.quant = FILE_TYPES[ft] ?? `type ${ft}`;
  const ctx = info.architecture ? w[`${info.architecture}.context_length`] : undefined;
  if (typeof ctx === "number") info.contextLength = ctx;
  if (!info.architecture) return;
  const whole = (key: string): number | undefined => {
    const v = w[`${info.architecture}.${key}`];
    return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined;
  };
  const blocks = whole("block_count"); if (blocks) info.blockCount = blocks;
  const width = whole("embedding_length"); if (width) info.embeddingLength = width;
  const heads = whole("attention.head_count"); if (heads) info.headCount = heads;
  const keyLen = whole("attention.key_length"); if (keyLen) info.keyLength = keyLen;
  const valLen = whole("attention.value_length"); if (valLen) info.valueLength = valLen;
  const kv = w[`${info.architecture}.attention.head_count_kv`];
  if (typeof kv === "number" && Number.isFinite(kv) && kv > 0) info.headCountKv = kv;
  else if (Array.isArray(kv) && kv.length > 0 && kv.every((n) => Number.isFinite(n) && n >= 0)) info.headCountKv = kv;
}

/** A file name safe to show and to use as a storage key: no path, no control characters. */
export function safeModelName(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return (base || "model.gguf").slice(0, 120);
}

export interface MemoryAdvice { level: "ok" | "tight" | "too-big"; text: string }

const GB = 1024 ** 3;
/** Whether a file of this size is likely to load. A phone browser tab gets roughly 1 to 2 GB
 *  before the system closes it, and WebAssembly memory tops out at 4 GB everywhere; the
 *  numbers are deliberately cautious, and a model can be bigger than the advice on a
 *  newer phone. */
export function memoryAdvice(bytes: number, phone: boolean): MemoryAdvice {
  const ok = phone ? 1.0 * GB : 3.0 * GB;
  const tight = phone ? 1.8 * GB : 3.8 * GB;
  const size = `${(bytes / GB).toFixed(2)} GB`;
  if (bytes <= ok) return { level: "ok", text: `${size}: should fit.` };
  if (bytes <= tight) return { level: "tight", text: `${size}: close to what ${phone ? "a phone browser" : "this browser"} can hold. It may run slowly or the page may reload; a smaller or more compressed (Q4) file is safer.` };
  return { level: "too-big", text: `${size}: too big for ${phone ? "a phone browser" : "one browser tab"} (limit about ${(tight / GB).toFixed(1)} GB). Pick a smaller model, ideally a 1 GB or smaller Q4 file.` };
}

/** Context window to ask for: small on a phone, where the cache costs real memory. */
export function contextFor(trained: number | undefined, phone: boolean): number {
  const want = phone ? 2048 : 4096;
  return trained && trained > 0 ? Math.min(want, trained) : want;
}
