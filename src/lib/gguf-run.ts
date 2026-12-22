/* The three calls this app makes on the engine, written against a small interface so a fake
   engine can stand in for the real one in tests: load a model, stream a chat reply, and run a
   short fixed prompt to measure speed.

   PURE: the engine and the clock are passed in. kernel/gguf-engine.ts hands it the real wllama
   object and performance.now. The arguments come from engineArgs() in gguf-settings.ts. */

import type { ChatArgs, LoadArgs } from "./gguf-settings";

/** What the engine reports about a finished reply (wllama's ResultTimings, the parts used here). */
export interface Timings {
  prompt_n?: number;
  prompt_per_second?: number;
  predicted_n?: number;
  predicted_per_second?: number;
}
export interface ChunkLike { choices?: { delta?: { content?: string | null } }[]; timings?: Timings }
export interface EngineLike {
  loadModel(blobs: unknown[], params: LoadArgs): Promise<unknown>;
  createChatCompletion(params: Record<string, unknown>): Promise<AsyncIterable<ChunkLike>>;
}
export interface TurnLike { role: "system" | "user" | "assistant"; content: string }

/** Load a model with the arguments engineArgs() made. ms is the page's clock around the call: the engine reports no load time. */
export async function loadWith(w: EngineLike, blob: unknown, load: LoadArgs, now: () => number): Promise<{ ms: number }> {
  const t0 = now();
  await w.loadModel([blob], load);
  return { ms: Math.max(0, now() - t0) };
}

/** Stream a reply: the text pieces as they come. The engine's last timing report, if it sent one, goes to onTimings. */
export async function* chatWith(
  w: EngineLike, chat: ChatArgs, messages: TurnLike[], signal?: AbortSignal, onTimings?: (t: Timings) => void,
): AsyncGenerator<string> {
  const stream = await w.createChatCompletion({ messages, abortSignal: signal, ...chat });
  let last: Timings | undefined;
  try {
    for await (const chunk of stream) {
      if (chunk.timings) last = chunk.timings;
      const delta = chunk.choices?.[0]?.delta?.content;
      if (delta) yield delta;
    }
  } catch (e) {
    if (signal?.aborted) return; // the user pressed stop
    throw e;
  }
  if (last) onTimings?.(last);
}

/* ------------------------------------------------------------------ test run */

/** The fixed prompt and length of the Test run, so two runs can be compared. Shown on screen. */
export const TEST_PROMPT = "Reply with one short sentence about the sea.";
export const TEST_TOKENS = 32;

export interface TestRunResult {
  ok: boolean;
  /** The reply text. */
  text: string;
  promptTokens?: number;
  promptPerSecond?: number;
  replyTokens?: number;
  replyPerSecond?: number;
  /** True when the speed came from the engine's own timing fields. */
  engineTiming: boolean;
  /** The whole run by the page's clock. */
  ms: number;
  error?: string;
}

const good = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined);

/** Run TEST_PROMPT for at most TEST_TOKENS tokens at temperature 0 and report the engine's own speed fields.
 *  Without timing fields in the stream it says so and invents nothing. */
export async function testRunWith(w: EngineLike, now: () => number, signal?: AbortSignal): Promise<TestRunResult> {
  const t0 = now();
  let text = "";
  let timings: Timings | undefined;
  try {
    const chat: ChatArgs = { stream: true, max_tokens: TEST_TOKENS, temperature: 0 };
    for await (const piece of chatWith(w, chat, [{ role: "user", content: TEST_PROMPT }], signal, (t) => { timings = t; })) text += piece;
  } catch (e) {
    return { ok: false, text, engineTiming: false, ms: Math.max(0, now() - t0), error: e instanceof Error ? e.message : String(e) };
  }
  const ms = Math.max(0, now() - t0);
  if (signal?.aborted) return { ok: false, text, engineTiming: false, ms, error: "The test run was stopped." };
  const replyPerSecond = good(timings?.predicted_per_second);
  return {
    ok: true, text: text.trim(), ms,
    promptTokens: good(timings?.prompt_n), promptPerSecond: good(timings?.prompt_per_second),
    replyTokens: good(timings?.predicted_n), replyPerSecond,
    engineTiming: replyPerSecond !== undefined,
  };
}

/** One plain sentence for the screen. loadMs is the page-clock load time of the loaded model, when known. */
export function describeTestRun(r: TestRunResult, loadMs?: number): string {
  if (!r.ok) return `The test run did not finish: ${r.error ?? "unknown error"}`;
  const parts: string[] = [];
  if (loadMs !== undefined) parts.push(`loaded in ${(loadMs / 1000).toFixed(1)} s (timed by this page)`);
  if (r.replyPerSecond !== undefined) parts.push(`reply ${r.replyPerSecond.toFixed(1)} tokens per second${r.replyTokens ? ` (${r.replyTokens} tokens)` : ""}`);
  else parts.push("the engine reported no speed for this run");
  if (r.promptPerSecond !== undefined) parts.push(`reading the prompt ${r.promptPerSecond.toFixed(1)} tokens per second${r.promptTokens ? ` (${r.promptTokens} tokens)` : ""}`);
  return `${parts.join("; ")}. Speeds are the engine's own figures.`;
}
