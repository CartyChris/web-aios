/* Settings for a GGUF model the person imported, and the one function that turns them into
   the arguments the engine (llama.cpp in WebAssembly, through wllama 4.0.0) really takes.

   PURE: no DOM, no clock, no @/ imports. The store that remembers them is kernel/gguf-state.ts,
   the engine is kernel/gguf-engine.ts, the screen is shell/GgufSetup.tsx.

   Rules this file keeps:
   - Every setting is `value | null`, and null means "do not send it": the engine (or the app's
     own Settings, for temperature and reply length) decides. The defaults are all null, so
     engineArgs() on defaults returns exactly what the engine got before this file existed
     (tests/gguf-settings.test.mjs pins that against a copy of the old code).
   - Nothing here throws. A string, NaN, a negative, a huge number, undefined or null all come
     out as a usable value (clampSetting, normaliseSettings, migrateStored).
   - A setting is offered only when the engine honours it. What was checked in node_modules
     (wllama.ts, cpp/wllama-context.h, the wasm itself) is written next to each field as `engine`.
     NOT offered, and why: a stop-sequence list (the typed chat API has no `stop`); a chat template
     or the jinja switch (what a template name does depends on the jinja mode of this llama.cpp
     build, and a wrong one turns the prompt into garbage without an error); a seed at load time
     (wllama would then override the per-reply seed); GPU settings (the engine is CPU-only here).
   - Threads reach the engine only when the page is cross-origin isolated. This page is not, so
     wllama runs one thread whatever n_threads says; the screen shows that as a plain note.
   - Settings belong to one device (they follow its memory), so they are stored per model
     (file name plus size) in this browser and are kept out of the exported profile and the backup.
     No system prompt is stored here at all: the app-wide one (Settings, AI) is the only one. */

import { contextFor, type GgufInfo } from "./gguf";

/* ------------------------------------------------------------------ the fields */

/** Cache precisions offered besides the default f16. The engine also accepts f32, q4_1 and q5_1
 *  (and throws "Invalid cache type" for anything else); they are not worth offering. */
export const KV_TYPES = ["q8_0", "q5_0", "q4_0"] as const;
export type KvType = (typeof KV_TYPES)[number];
/** Bytes per stored number in the attention cache (ggml block sizes: q8_0 34 bytes per 32, and so on). */
export const KV_BYTES: Record<KvType | "f16", number> = { f16: 2, q8_0: 34 / 32, q5_0: 22 / 32, q4_0: 18 / 32 };

export interface GgufSettings {
  // Applied when the model is loaded: changing one needs a reload, which the person starts.
  contextLength: number | null;
  batchSize: number | null;
  microBatchSize: number | null;
  flashAttention: "off" | null;
  cacheTypeK: KvType | null;
  cacheTypeV: KvType | null;
  threads: number | null;
  contextShift: "on" | "off" | null;
  // Applied to the next reply: no reload.
  temperature: number | null;
  topK: number | null;
  topP: number | null;
  minP: number | null;
  repeatPenalty: number | null;
  repeatLastN: number | null;
  presencePenalty: number | null;
  frequencyPenalty: number | null;
  seed: number | null;
  maxTokens: number | null;
}
export type SettingKey = keyof GgufSettings;

export interface FieldInfo {
  key: SettingKey;
  label: string;
  /** Plain words: what it does and when it applies. */
  help: string;
  /** The engine argument it becomes (the real name, checked against the engine). */
  engine: string;
  group: "basic" | "sampling" | "memory";
  /** True when it only applies after the model is loaded again. */
  reload: boolean;
  /** Labelled Experimental on screen: its effect was not verified against a real model here,
   *  or a bad combination can make the load fail. */
  experimental: boolean;
  kind: "int" | "float" | "choice";
  min?: number;
  max?: number;
  /** Float step (decimals follow it). */
  step?: number;
  /** Whole-number steps: values are rounded to a multiple of this. */
  multiple?: number;
  options?: readonly { value: string; label: string }[];
}

const RELOAD = "Applies after you reload the model.";
const NEXT = "Applies to the next reply.";

export const FIELDS: readonly FieldInfo[] = [
  { key: "contextLength", label: "Context length", engine: "n_ctx", group: "basic", reload: true, experimental: false, kind: "int", min: 256, max: 32768, multiple: 256,
    help: `How much text the model keeps in mind, your messages and its replies together. A longer one needs more memory (see the estimate). Empty picks a safe size for this device. ${RELOAD}` },
  { key: "maxTokens", label: "Reply length limit", engine: "max_tokens", group: "basic", reload: false, experimental: false, kind: "int", min: 16, max: 8192,
    help: `The longest reply, in tokens (a token is a few letters). Empty uses the Max tokens setting of the app, capped at 1024 on a phone and 4096 on a computer. ${NEXT}` },
  { key: "temperature", label: "Temperature", engine: "temperature", group: "basic", reload: false, experimental: false, kind: "float", min: 0, max: 2, step: 0.05,
    help: `Higher is more varied, lower is more predictable. Empty uses the Temperature setting of the app. ${NEXT}` },
  { key: "topK", label: "Top-K", engine: "top_k", group: "sampling", reload: false, experimental: false, kind: "int", min: 0, max: 1000,
    help: `Only the K most likely next tokens are considered. 0 turns it off. Empty uses the engine's own value. ${NEXT}` },
  { key: "topP", label: "Top-P", engine: "top_p", group: "sampling", reload: false, experimental: false, kind: "float", min: 0, max: 1, step: 0.01,
    help: `Only the most likely tokens whose chances add up to P are considered. 1 turns it off. ${NEXT}` },
  { key: "minP", label: "Min-P", engine: "min_p", group: "sampling", reload: false, experimental: false, kind: "float", min: 0, max: 1, step: 0.01,
    help: `Drops tokens far less likely than the best one. 0 turns it off. ${NEXT}` },
  { key: "repeatPenalty", label: "Repeat penalty", engine: "repeat_penalty", group: "sampling", reload: false, experimental: false, kind: "float", min: 1, max: 2, step: 0.01,
    help: `Higher repeats less. 1 turns it off. It looks at the last tokens counted by Repeat look-back. ${NEXT}` },
  { key: "repeatLastN", label: "Repeat look-back", engine: "repeat_last_n", group: "sampling", reload: false, experimental: true, kind: "int", min: 0, max: 4096,
    help: `How many recent tokens the repeat penalty looks at. 0 turns the penalty off. ${NEXT}` },
  { key: "presencePenalty", label: "Presence penalty", engine: "presence_penalty", group: "sampling", reload: false, experimental: true, kind: "float", min: 0, max: 2, step: 0.05,
    help: `Penalises any token that has already appeared, once. 0 turns it off. ${NEXT}` },
  { key: "frequencyPenalty", label: "Frequency penalty", engine: "frequency_penalty", group: "sampling", reload: false, experimental: true, kind: "float", min: 0, max: 2, step: 0.05,
    help: `Penalises a token more the more often it has appeared. 0 turns it off. ${NEXT}` },
  { key: "seed", label: "Seed", engine: "seed", group: "sampling", reload: false, experimental: false, kind: "int", min: 0, max: 2147483647,
    help: `A fixed number makes replies repeatable. Empty is random. ${NEXT}` },
  { key: "batchSize", label: "Batch size", engine: "n_batch", group: "memory", reload: true, experimental: true, kind: "int", min: 32, max: 4096, multiple: 32,
    help: `How many prompt tokens are read at once. Smaller uses less memory and reads a long prompt more slowly. Empty uses the engine's own value. ${RELOAD}` },
  { key: "microBatchSize", label: "Micro-batch size", engine: "n_ubatch", group: "memory", reload: true, experimental: true, kind: "int", min: 32, max: 2048, multiple: 32,
    help: `The size of the pieces a batch is computed in. Smaller can lower peak memory. It is never larger than the batch size. ${RELOAD}` },
  { key: "flashAttention", label: "Flash attention", engine: "flash_attn", group: "memory", reload: true, experimental: true, kind: "choice",
    options: [{ value: "", label: "Automatic" }, { value: "off", label: "Off" }],
    help: `Automatic lets the engine use it when it can. Off is for troubleshooting. A shortened value cache needs it, so Off is ignored then. ${RELOAD}` },
  { key: "cacheTypeK", label: "Key cache precision", engine: "cache_type_k", group: "memory", reload: true, experimental: true, kind: "choice",
    options: [{ value: "", label: "Default (16-bit)" }, { value: "q8_0", label: "8-bit" }, { value: "q5_0", label: "5-bit" }, { value: "q4_0", label: "4-bit" }],
    help: `Stores the attention cache in fewer bits to save memory, at some cost in quality. ${RELOAD}` },
  { key: "cacheTypeV", label: "Value cache precision", engine: "cache_type_v", group: "memory", reload: true, experimental: true, kind: "choice",
    options: [{ value: "", label: "Default (16-bit)" }, { value: "q8_0", label: "8-bit" }, { value: "q5_0", label: "5-bit" }, { value: "q4_0", label: "4-bit" }],
    help: `Same for the value half of the cache. It needs flash attention, which stays automatic then. ${RELOAD}` },
  { key: "threads", label: "Threads", engine: "n_threads", group: "memory", reload: true, experimental: true, kind: "int", min: 1, max: 64,
    help: `How many processor threads the engine uses. Only works when the page is cross-origin isolated. ${RELOAD}` },
  { key: "contextShift", label: "Context shift", engine: "ctx_shift", group: "memory", reload: true, experimental: true, kind: "choice",
    options: [{ value: "", label: "Engine default" }, { value: "on", label: "On" }, { value: "off", label: "Off" }],
    help: `When a chat grows past the context length: On drops the oldest text and carries on, Off does not. The engine default was not verified here. ${RELOAD}` },
];

const BY_KEY: Record<string, FieldInfo> = Object.fromEntries(FIELDS.map((f) => [f.key, f]));
export const fieldInfo = (key: SettingKey): FieldInfo => BY_KEY[key];

export const DEFAULT_SETTINGS: Readonly<GgufSettings> = Object.freeze(
  Object.fromEntries(FIELDS.map((f) => [f.key, null])) as unknown as GgufSettings,
);

/* ------------------------------------------------------------------ clamp and validate */

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const positive = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined);
const finite = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** A number out of anything a text box, a file or a script can hand over; null when it is not one.
 *  A decimal comma ("0,7", as typed on many phones) counts. */
export function toNumber(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== "string") return null;
  const t = raw.trim().replace(",", ".");
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

const decimals = (step: number) => { const s = String(step); const i = s.indexOf("."); return i < 0 ? 0 : s.length - i - 1; };

function clampNumber(f: FieldInfo, n: number): number {
  const lo = f.min ?? 0;
  const hi = f.max ?? Number.MAX_SAFE_INTEGER;
  let v = Math.min(hi, Math.max(lo, n));
  if (f.kind === "int") {
    const m = f.multiple ?? 1;
    v = Math.round(v / m) * m;
  } else {
    const st = f.step ?? 0.01;
    v = Number((Math.round(v / st) * st).toFixed(decimals(st)));
  }
  return Math.min(hi, Math.max(lo, v));
}

function pickChoice(f: FieldInfo, raw: unknown): string | null {
  let v: string | null = null;
  if (typeof raw === "boolean") v = raw ? "on" : "off";
  else if (typeof raw === "string") v = raw.trim().toLowerCase();
  if (!v) return null;
  return f.options?.some((o) => o.value === v) ? v : null;
}

/** One setting, made valid: a number is rounded into its range, a choice must be one of the
 *  offered ones, anything else (NaN, text, undefined, null, an object) becomes null, which
 *  means "use the default". Never throws. */
export function clampSetting<K extends SettingKey>(key: K, raw: unknown): GgufSettings[K] {
  try {
    const f = BY_KEY[key];
    if (!f) return null as GgufSettings[K];
    if (f.kind === "choice") return pickChoice(f, raw) as GgufSettings[K];
    const n = toNumber(raw);
    if (n === null) return null as GgufSettings[K];
    if (key === "seed" && n < 0) return null as GgufSettings[K]; // the engine reads -1 as "random"
    return clampNumber(f, n) as GgufSettings[K];
  } catch {
    return null as GgufSettings[K];
  }
}

/** A whole settings object made valid from anything (stored text, an older version, nothing). */
export function normaliseSettings(raw: unknown): GgufSettings {
  const out: Record<string, unknown> = {};
  let src: Record<string, unknown> = {};
  try { if (isObj(raw)) src = raw; } catch { /* a hostile object: use the defaults */ }
  for (const f of FIELDS) {
    let v: unknown = null;
    try { v = src[f.key]; } catch { /* a getter that throws */ }
    out[f.key] = clampSetting(f.key, v);
  }
  return out as unknown as GgufSettings;
}

export const isDefaultSettings = (s: GgufSettings): boolean => FIELDS.every((f) => s[f.key] === null);

/* ------------------------------------------------------------------ what is stored */

/** The most models whose settings are kept; the oldest go first. */
export const MAX_MODELS = 64;
const MAX_KEY_LENGTH = 200;

/** The storage key of one model: its file name and its size, so a different file with the same name starts fresh. */
export function modelKey(name: string, size: number): string {
  const n = typeof name === "string" ? name.slice(0, 120) : "";
  const sz = typeof size === "number" && Number.isFinite(size) && size > 0 ? Math.floor(size) : 0;
  return `${n}:${sz}`;
}
/** Whether a stored key belongs to the model of this name, at any size. */
export const keyIsForName = (key: string, name: string): boolean => key.startsWith(`${name}:`) && /^\d+$/.test(key.slice(name.length + 1));

/** Anything read back from storage (or a backup of it, or a newer version) made valid:
 *  unknown keys dropped, every value clamped, default-only entries left out, at most MAX_MODELS kept. */
export function migrateStored(raw: unknown): { byModel: Record<string, GgufSettings> } {
  const byModel: Record<string, GgufSettings> = {};
  try {
    const src = isObj(raw) && isObj(raw.byModel) ? raw.byModel : {};
    for (const key of Object.keys(src)) {
      if (key.length > MAX_KEY_LENGTH || !/:\d+$/.test(key)) continue;
      const s = normaliseSettings(src[key]);
      if (!isDefaultSettings(s)) byModel[key] = s;
    }
  } catch { /* unreadable: start empty */ }
  const keys = Object.keys(byModel);
  if (keys.length > MAX_MODELS) for (const k of keys.slice(0, keys.length - MAX_MODELS)) delete byModel[k];
  return { byModel };
}

/* ------------------------------------------------------------------ settings to engine arguments */

export interface DeviceFacts {
  /** A phone or tablet: a smaller context and shorter replies are the default. */
  phone: boolean;
  /** crossOriginIsolated: only then can the engine use more than one thread. */
  isolated: boolean;
  /** navigator.hardwareConcurrency. */
  cores?: number;
  /** navigator.deviceMemory, in GB (Chromium only, rounded down to 0.25 ... 8). */
  memoryGb?: number;
}
export interface ModelFacts { trainedContext?: number }

/** The second argument of loadModel(). Only n_ctx is always there. */
export interface LoadArgs {
  n_ctx: number;
  n_batch?: number;
  n_ubatch?: number;
  flash_attn?: false;
  cache_type_k?: KvType;
  cache_type_v?: KvType;
  n_threads?: number;
  ctx_shift?: boolean;
}
/** The options of createChatCompletion() except the messages and the abort signal. */
export interface ChatArgs {
  stream: true;
  max_tokens: number;
  temperature?: number;
  top_k?: number;
  top_p?: number;
  min_p?: number;
  /** The engine's own name. wllama's typed alias penalty_repeat is NOT read by the engine. */
  repeat_penalty?: number;
  repeat_last_n?: number;
  presence_penalty?: number;
  frequency_penalty?: number;
  seed?: number;
}
export interface EngineArgs { load: LoadArgs; chat: ChatArgs; /** What was adjusted on the way, in plain words. */ notes: string[] }

/** The one place settings become engine arguments. `request` carries the app's own temperature
 *  and reply length (Settings, AI); a per-model value, when set, replaces it. */
export function engineArgs(
  settingsIn: unknown,
  model: ModelFacts,
  device: DeviceFacts,
  request: { temperature?: number; maxTokens?: number } = {},
): EngineArgs {
  const s = normaliseSettings(settingsIn);
  const notes: string[] = [];

  // Load time.
  const trained = positive(model.trainedContext);
  let nCtx = s.contextLength ?? contextFor(trained, device.phone);
  if (trained !== undefined && nCtx > trained) {
    nCtx = trained;
    notes.push(`Context length lowered to ${trained}, the most this model was trained for.`);
  }
  const load: LoadArgs = { n_ctx: nCtx };
  if (s.batchSize !== null) load.n_batch = s.batchSize;
  if (s.microBatchSize !== null) {
    if (s.batchSize !== null && s.microBatchSize > s.batchSize) {
      load.n_ubatch = s.batchSize;
      notes.push("Micro-batch size lowered to the batch size.");
    } else load.n_ubatch = s.microBatchSize;
  }
  if (s.flashAttention === "off") {
    if (s.cacheTypeV !== null) notes.push("Flash attention stays automatic: a shortened value cache needs it.");
    else load.flash_attn = false;
  }
  if (s.cacheTypeK !== null) load.cache_type_k = s.cacheTypeK;
  if (s.cacheTypeV !== null) load.cache_type_v = s.cacheTypeV;
  if (s.threads !== null) {
    if (device.isolated) load.n_threads = Math.max(1, Math.min(s.threads, positive(device.cores) ?? s.threads));
    else notes.push("Threads are ignored: this page is not cross-origin isolated, so the engine runs on one thread.");
  }
  if (s.contextShift !== null) load.ctx_shift = s.contextShift === "on";

  // Each reply. Without a per-model value the old rules apply: the app's reply length (1024 when
  // it gives none), never more than 1024 on a phone or 4096 on a computer.
  const cap = device.phone ? 1024 : 4096;
  let maxTokens = s.maxTokens ?? Math.min(positive(request.maxTokens) ?? 1024, cap);
  if (s.maxTokens !== null && maxTokens > nCtx) {
    maxTokens = nCtx;
    notes.push("Reply length limit lowered to the context length.");
  }
  const chat: ChatArgs = { stream: true, max_tokens: maxTokens };
  const temperature = s.temperature ?? finite(request.temperature);
  if (temperature !== undefined) chat.temperature = temperature;
  if (s.topK !== null) chat.top_k = s.topK;
  if (s.topP !== null) chat.top_p = s.topP;
  if (s.minP !== null) chat.min_p = s.minP;
  if (s.repeatPenalty !== null) chat.repeat_penalty = s.repeatPenalty;
  if (s.repeatLastN !== null) chat.repeat_last_n = s.repeatLastN;
  if (s.presencePenalty !== null) chat.presence_penalty = s.presencePenalty;
  if (s.frequencyPenalty !== null) chat.frequency_penalty = s.frequencyPenalty;
  if (s.seed !== null) chat.seed = s.seed;
  return { load, chat, notes };
}

/** The allowed range of a number field in plain words, shown under the control. Empty for a list. */
export function rangeText(f: FieldInfo): string {
  if (f.kind === "choice" || f.min === undefined || f.max === undefined) return "";
  const step = f.multiple && f.multiple > 1 ? `, in steps of ${f.multiple}` : f.kind === "float" && f.step ? `, in steps of ${f.step}` : "";
  return `Range ${f.min} to ${f.max}${step}.`;
}

/** The load arguments in plain words, for "waiting for a reload": what differs between the model
 *  that is loaded and what the settings now ask for. Empty when nothing differs. */
const LOAD_LABELS: Record<string, string> = {
  n_ctx: "context length", n_batch: "batch size", n_ubatch: "micro-batch size", flash_attn: "flash attention",
  cache_type_k: "key cache", cache_type_v: "value cache", n_threads: "threads", ctx_shift: "context shift",
};
export function diffLoadArgs(applied: LoadArgs | undefined, wanted: LoadArgs): string[] {
  const a = (applied ?? {}) as unknown as Record<string, unknown>;
  const w = wanted as unknown as Record<string, unknown>;
  const show = (v: unknown) => (v === undefined ? "default" : v === false ? "off" : v === true ? "on" : String(v));
  const out: string[] = [];
  for (const k of Object.keys(LOAD_LABELS)) if (a[k] !== w[k]) out.push(`${LOAD_LABELS[k]} ${show(a[k])} to ${show(w[k])}`);
  return out;
}

/** The sentence added to a failed load when load settings were changed; empty when none were. */
export function loadFailureHint(settingsIn: unknown): string {
  const s = normaliseSettings(settingsIn);
  const changed = FIELDS.filter((f) => f.reload && s[f.key] !== null).map((f) => f.label.toLowerCase());
  return changed.length === 0 ? "" : ` You changed ${changed.join(", ")}; if that is the cause, open Advanced and press Reset to defaults.`;
}

/* ------------------------------------------------------------------ memory */

export const GIB = 1024 ** 3;
const MIB = 1024 ** 2;
/** Working buffers of the engine and the page itself. An assumption, not a measurement. */
export const OVERHEAD_BYTES = 300 * MIB;
/** Without the layer and head numbers the cache is guessed as the file size divided by this, per token (16-bit cache). */
export const ROUGH_CACHE_DIVISOR = 30000;
/** The most a browser tab can use in total (WebAssembly memory is at most 4 GB) minus room to breathe, and the phone figure memoryAdvice already uses. */
export const BUDGET_CAP = { phone: 1.8 * GIB, computer: 3.8 * GIB };
/** The share of reported device memory counted as safe to spend. */
export const BUDGET_SHARE = { phone: 0.4, computer: 0.5 };
/** Up to this share of the budget is "ok", up to all of it "tight", beyond it "over". */
export const OK_SHARE = 0.75;

export interface CacheEstimate { bytes: number; exact: boolean }

/** Bytes the attention cache takes for n_ctx tokens. Exact arithmetic from the model's own layer, head and
 *  width numbers when its header gave them; otherwise a rough guess from the file size (exact: false). */
export function cacheBytes(info: GgufInfo | undefined, sizeBytes: number, nCtx: number, typeK: KvType | null, typeV: KvType | null): CacheEstimate {
  const bK = KV_BYTES[typeK ?? "f16"];
  const bV = KV_BYTES[typeV ?? "f16"];
  const size = positive(sizeBytes) ?? 0;
  const tokens = Math.ceil((positive(nCtx) ?? 1) / 256) * 256; // the engine pads the cache to a multiple of 256
  if (info) {
    const heads = positive(info.headCount);
    const keyLen = positive(info.keyLength) ?? (positive(info.embeddingLength) && heads ? info.embeddingLength! / heads : undefined);
    const valLen = positive(info.valueLength) ?? keyLen;
    const layers = positive(info.blockCount);
    const kv = info.headCountKv;
    let kvHeads: number | undefined; // summed over all layers
    if (Array.isArray(kv)) kvHeads = kv.reduce((a, b) => a + b, 0) || undefined;
    else if (layers) kvHeads = layers * (positive(kv) ?? heads ?? 0) || undefined;
    if (keyLen && valLen && kvHeads) return { bytes: Math.round(kvHeads * (keyLen * bK + valLen * bV) * tokens), exact: true };
  }
  const per = (size / ROUGH_CACHE_DIVISOR) * ((bK + bV) / 4);
  return { bytes: Math.round(per * tokens), exact: false };
}

/** How much memory this device can safely spare for a model. */
export function memoryBudget(device: DeviceFacts): { bytes: number; basis: MemoryBasis } {
  const cap = device.phone ? BUDGET_CAP.phone : BUDGET_CAP.computer;
  const gb = positive(device.memoryGb);
  if (gb === undefined) return { bytes: cap, basis: "assumed" };
  const share = (device.phone ? BUDGET_SHARE.phone : BUDGET_SHARE.computer) * gb * GIB;
  return share < cap ? { bytes: share, basis: "reported" } : { bytes: cap, basis: "capped" };
}

/** Where the budget came from: a share of the memory the browser reports ("reported"), the fixed ceiling because that
 *  share is larger than the ceiling ("capped"), or the ceiling alone because the browser does not say ("assumed"). */
export type MemoryBasis = "reported" | "capped" | "assumed";

export interface MemoryEstimate {
  weights: number;
  cache: number;
  overhead: number;
  total: number;
  /** False when the cache size is a rough guess because the header lacked the numbers. */
  exact: boolean;
  budget: number;
  basis: MemoryBasis;
  level: "ok" | "tight" | "over";
  /** Ready to show, in plain words. */
  text: string;
}

const gb = (n: number) => `${(n / GIB).toFixed(2)} GB`;

/** What loading this file with these load arguments is expected to take, and whether the device can spare it. */
export function estimateMemory(info: GgufInfo | undefined, sizeBytes: number, load: LoadArgs, device: DeviceFacts): MemoryEstimate {
  const nCtx = Math.round(positive(load.n_ctx) ?? 0);
  const c = cacheBytes(info, sizeBytes, nCtx, load.cache_type_k ?? null, load.cache_type_v ?? null);
  const weights = positive(sizeBytes) ?? 0;
  const total = weights + c.bytes + OVERHEAD_BYTES;
  const b = memoryBudget(device);
  const level = total <= b.bytes * OK_SHARE ? "ok" : total <= b.bytes ? "tight" : "over";
  const parts = `model file ${gb(weights)}, context cache ${gb(c.bytes)} for ${nCtx} tokens${c.exact ? "" : " (a rough guess: the stored details for this file do not include its cache size)"}, working space ${gb(OVERHEAD_BYTES)} (assumed)`;
  const kind = device.phone ? "a phone" : "a computer";
  const pct = Math.round((device.phone ? BUDGET_SHARE.phone : BUDGET_SHARE.computer) * 100);
  const basis = b.basis === "reported" ? `${pct}% of the ${device.memoryGb} GB this browser reports`
    : b.basis === "capped" ? `the fixed safety limit for ${kind}, which is below ${pct}% of the ${device.memoryGb} GB this browser reports`
    : `this browser does not report its memory, so the safety limit for ${kind} is assumed`;
  const head = `About ${gb(total)} in all: ${parts}.`;
  const text =
    level === "ok" ? `${head} That fits within the ${gb(b.bytes)} this device can safely spare (${basis}).`
    : level === "tight" ? `${head} That is close to the ${gb(b.bytes)} this device can safely spare (${basis}). It may run slowly or the page may reload.`
    : `${head} That is more than the ${gb(b.bytes)} this device can safely spare (${basis}). The page may reload or be closed by the system. A smaller model, a shorter context length or a smaller cache precision uses less. You can still try.`;
  return { weights, cache: c.bytes, overhead: OVERHEAD_BYTES, total, exact: c.exact, budget: b.bytes, basis: b.basis, level, text };
}

/** A smaller context and smaller batches for a phone or a device with little memory, as one explicit
 *  choice the person makes (a button), never applied on its own. */
export function safePreset(device: DeviceFacts): Partial<GgufSettings> {
  const low = typeof device.memoryGb === "number" && device.memoryGb > 0 && device.memoryGb <= 4;
  if (device.phone) return { contextLength: 1024, batchSize: 256, microBatchSize: 128 };
  if (low) return { contextLength: 2048, batchSize: 256, microBatchSize: 128 };
  return { contextLength: 2048, batchSize: 512, microBatchSize: 256 };
}

/** The context sizes offered in the list: the usual ones up to what the model was trained for, plus the current one. */
export function contextChoices(trained?: number, current?: number | null): number[] {
  const max = positive(trained) ?? 32768;
  const out = [512, 1024, 2048, 4096, 8192, 16384, 32768].filter((n) => n <= max);
  if (out.length === 0) out.push(Math.max(256, Math.round(max / 256) * 256));
  if (typeof current === "number" && current > 0 && !out.includes(current)) out.push(current);
  return out.sort((a, b) => a - b);
}
