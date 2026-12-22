/* Run a GGUF model the user picked from their own storage, inside the page.

   The engine is llama.cpp compiled to WebAssembly (wllama). It is loaded only when
   a GGUF model is imported or used, never at startup: two builds are served from
   /wllama/ (copied from node_modules by scripts/copy-linux-assets.mjs), and the
   "compat" build is the one iPhone Safari needs (no JSPI, no relaxed SIMD).
   wllama picks the build itself. This page is not cross-origin isolated, so it runs
   on one thread: slow but steady, fine for a model of 1 GB or less.

   Files are copied once into the browser's private storage (OPFS) so the model is
   there next time without picking it again, and so reading it does not need the
   whole file in memory. Nothing is uploaded anywhere.

   Not part of startup: kernel/gguf-engine.ts is the small door the shell imports, and it
   fetches this file the first time a GGUF reply is asked for.

   Every argument given to the engine comes from engineArgs() (lib/gguf-settings.ts), which
   on default settings returns what this file passed before settings existed. A model is only
   ever loaded or reloaded when a reply needs it or the person presses Load or Reload: changing
   a setting that needs a reload never reloads on its own. */

import type { Wllama as WllamaT, CacheManager as CacheManagerT } from "@wllama/wllama";
import type { ChatMessage } from "@/lib/ai-transport";
import { GGUF_HEAD_BYTES, readGgufHeader, safeModelName, type GgufInfo } from "@/lib/gguf";
import { engineArgs, loadFailureHint, type DeviceFacts } from "@/lib/gguf-settings";
import { chatWith, loadWith, testRunWith, type EngineLike, type TestRunResult } from "@/lib/gguf-run";
import { settingsFor, useGgufLive, useGgufSettings, type GgufLive } from "./gguf-state";

export interface GgufEntry { name: string; size: number; info?: GgufInfo }

const PREFIX = "local:";
type Lib = typeof import("@wllama/wllama");
let lib: Promise<Lib> | null = null;
let cache: CacheManagerT | null = null;
let live: (GgufLive & { w: WllamaT }) | null = null;
let loading: Promise<WllamaT> | null = null;
/** Replies (and test runs) being written: a reload must wait for them, the engine runs one thing at a time. */
let active = 0;

const load = () => (lib ??= import("@wllama/wllama"));
async function cm(): Promise<CacheManagerT> {
  if (!cache) { const { CacheManager } = await load(); cache = new CacheManager(); }
  return cache;
}

export const isPhone = () => typeof navigator !== "undefined" && (/iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || (navigator.maxTouchPoints ?? 0) > 1);

/** What this device gives the engine: the safe defaults, the memory estimate and the threads note follow it. */
export function deviceFacts(): DeviceFacts {
  const nav = typeof navigator === "undefined" ? undefined : (navigator as Navigator & { deviceMemory?: number });
  return {
    phone: isPhone(),
    isolated: typeof crossOriginIsolated !== "undefined" && crossOriginIsolated === true,
    cores: nav?.hardwareConcurrency || undefined,
    memoryGb: typeof nav?.deviceMemory === "number" ? nav.deviceMemory : undefined,
  };
}

/** Can this browser keep a model file at all? OPFS is in Safari 15.2+ and Chrome 86+. */
export function ggufSupported(): boolean {
  return typeof navigator !== "undefined" && !!navigator.storage?.getDirectory && typeof WebAssembly !== "undefined";
}

/** The models already imported on this device. */
export async function listGguf(): Promise<GgufEntry[]> {
  if (!ggufSupported()) return [];
  const all = await (await cm()).list();
  const out: GgufEntry[] = [];
  for (const e of all) {
    const url = e.metadata?.originalURL;
    if (typeof url !== "string" || !url.startsWith(PREFIX)) continue;
    if (e.metadata.originalSize !== e.size) continue; // a copy that did not finish
    out.push({ name: url.slice(PREFIX.length), size: e.size, info: (e.metadata as { gguf?: GgufInfo }).gguf });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Check a picked file and copy it into storage. Throws a readable message on a bad file. */
export async function importGguf(file: File, onProgress?: (fraction: number) => void): Promise<GgufEntry> {
  if (!ggufSupported()) throw new Error("This browser cannot keep a model file (it needs private file storage). Try a current Safari or Chrome.");
  const head = readGgufHeader(new Uint8Array(await file.slice(0, GGUF_HEAD_BYTES).arrayBuffer()));
  if (!head.ok) throw new Error(head.reason);
  const name = safeModelName(file.name);
  const url = PREFIX + name;
  const c = await cm();
  if (live?.name === name) await unloadGguf();
  let done = 0;
  const counted = file.stream().pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, ctl) { done += chunk.byteLength; onProgress?.(Math.min(1, done / file.size)); ctl.enqueue(chunk); },
  }));
  try {
    await c.write(await c.getNameFromURL(url), counted, { originalURL: url, originalSize: file.size, etag: "", gguf: head.info } as never);
  } catch (e) {
    await c.delete(url).catch(() => {});
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(/quota|full/i.test(msg) ? "There is not enough free storage on this device for this model." : `Could not copy the model into storage: ${msg}`);
  }
  return { name, size: file.size, info: head.info };
}

export async function removeGguf(name: string): Promise<void> {
  if (live?.name === name) await unloadGguf();
  await (await cm()).delete(PREFIX + name);
  useGgufSettings.getState().drop(name);
}

/** Free the memory a loaded model holds. */
export async function unloadGguf(): Promise<void> {
  const cur = live;
  live = null;
  useGgufLive.setState({ live: null });
  if (cur) await cur.w.exit().catch(() => {});
}

async function ensure(name: string, onStatus?: (s: string) => void): Promise<WllamaT> {
  if (live?.name === name) return live.w;
  if (loading) await loading.catch(() => {});
  if (live?.name === name) return live.w;
  const job = (async () => {
    await unloadGguf();
    const c = await cm();
    onStatus?.("Opening the model file...");
    const blob = await c.open(PREFIX + name);
    if (!blob) throw new Error(`The model "${name}" is not on this device. Import it again in Settings, AI, "Your own model file".`);
    const { Wllama, LoggerWithoutDebug } = await load();
    const w = new Wllama({ default: "/wllama/main/wllama.wasm" }, { suppressNativeLog: true, logger: LoggerWithoutDebug });
    w.setCompat({ wasm: "/wllama/compat/wllama.wasm" });
    onStatus?.("Loading the model into memory (first time is slow)...");
    const mine = settingsFor(name, blob.size);
    let loaded: GgufLive;
    try {
      const head = readGgufHeader(new Uint8Array(await blob.slice(0, GGUF_HEAD_BYTES).arrayBuffer()));
      const info = head.ok ? head.info : undefined;
      const args = engineArgs(mine, { trainedContext: info?.contextLength }, deviceFacts());
      const { ms } = await loadWith(w as unknown as EngineLike, blob, args.load, () => performance.now());
      // What the engine says it really did: shown next to what was asked for.
      const ask = <T,>(f: () => T): T | undefined => { try { return f(); } catch { return undefined; } };
      loaded = { name, size: blob.size, load: args.load, loadMs: ms, nCtx: ask(() => w.getLoadedContextInfo().n_ctx), threads: ask(() => w.getNumThreads()), info };
    } catch (e) {
      await w.exit().catch(() => {});
      const msg = e instanceof Error ? e.message : String(e);
      throw new Error((/memory|alloc|out of/i.test(msg)
        ? `The model is too big for this device's memory (${msg}). Try a smaller file, ideally a 1 GB or smaller Q4 model.`
        : `Could not load the model: ${msg}`) + loadFailureHint(mine));
    }
    live = { ...loaded, w };
    useGgufLive.setState({ live: loaded });
    return w;
  })();
  loading = job;
  try { return await job; } finally { if (loading === job) loading = null; }
}

const text = (m: ChatMessage) => (typeof m.content === "string" ? m.content : m.content.map((p) => ("text" in p ? p.text : "")).join(""));

/** Stream a reply from the imported model, in the same shape as the other providers. */
export async function* promptGguf(
  name: string, system: string, messages: ChatMessage[],
  opts: { signal?: AbortSignal; temperature?: number; maxTokens?: number; onStatus?: (s: string) => void } = {},
): AsyncGenerator<string> {
  if (!name) throw new Error("Pick an imported model first: Settings, AI, \"Your own model file\".");
  const w = await ensure(name, opts.onStatus);
  const cur = live?.name === name ? live : null;
  const args = engineArgs(
    cur ? settingsFor(cur.name, cur.size) : undefined, { trainedContext: cur?.info?.contextLength }, deviceFacts(),
    { temperature: opts.temperature, maxTokens: opts.maxTokens },
  );
  const chat = [
    ...(system ? [{ role: "system" as const, content: system }] : []),
    ...messages.filter((m) => m.role === "user" || m.role === "assistant").map((m) => ({ role: m.role as "user" | "assistant", content: text(m) })),
  ];
  // A phone model is slow: without a per-model value a reply is capped (1024 tokens on a phone, 4096 on a computer).
  active++;
  try {
    yield* chatWith(w as unknown as EngineLike, args.chat, chat, opts.signal);
  } finally {
    active--;
  }
}

/** Load a model now, because the person pressed Load. The settings of that model are read at this moment. */
export async function loadGguf(name: string): Promise<GgufLive> {
  if (active > 0) throw new Error("A reply is being written. Load when it has finished.");
  try {
    await ensure(name, (status) => useGgufLive.setState({ status }));
  } finally {
    useGgufLive.setState({ status: null });
  }
  if (!live || live.name !== name) throw new Error("The model was unloaded before it finished loading.");
  const { w: _w, ...shown } = live;
  void _w;
  return shown;
}

/** The Unload button. Refuses while a reply is being written: exit() would cut that reply off with an error. */
export async function unloadNow(): Promise<void> {
  if (active > 0) throw new Error("A reply is being written. Unload when it has finished.");
  await unloadGguf();
}

/** Unload, then load again with the settings as they are now: the explicit way to apply a changed load setting. */
export async function reloadGguf(name: string): Promise<GgufLive> {
  if (active > 0) throw new Error("A reply is being written. Reload when it has finished.");
  await unloadGguf();
  return loadGguf(name);
}

/** Run the short fixed prompt on the loaded model and report the engine's own speed figures. */
export async function testRunGguf(): Promise<TestRunResult> {
  const cur = live;
  const none = (error: string): TestRunResult => ({ ok: false, text: "", engineTiming: false, ms: 0, error });
  if (!cur) return none("Load the model first.");
  if (active > 0) return none("A reply is being written. Try again when it has finished.");
  active++;
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 180_000);
  try {
    return await testRunWith(cur.w as unknown as EngineLike, () => performance.now(), stop.signal);
  } finally {
    clearTimeout(timer);
    active--;
  }
}
