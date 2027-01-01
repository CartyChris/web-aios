"use client";

import { parseBridgeModel, transcriptPrompt } from "./bridge-cli";
import { useCallback, useRef, useState } from "react";
import { useSettings } from "@/kernel/settings";
import { assistantSteeringLine } from "@/lib/petmind";
import { bus } from "@/kernel/bus";
import { getProvider } from "./providers";
import { chargeFor, mergeUsage, overBudget, type Charge } from "./ai-cost";
import { streamChat, messageText, ToolCallAccumulator, type ChatMessage, type ToolCall, type ToolSpec } from "./ai-transport";
import { brokeOff, holdIfLeaving } from "./leaving";
import { promptOnDevice } from "./ondevice";
import { promptGguf } from "@/kernel/gguf-engine";
import { localModelFetch } from "@/kernel/bridge";
import { recordSpend } from "@/kernel/ai-spend";
import { modelPrice } from "@/kernel/modelcatalog";
import { asksAnother, backupsFor, troubleOf, waitFor, whyWords, type BackupModel } from "./ai-recover";

export interface AskOptions {
  messages: ChatMessage[];
  model?: string;
  provider?: string;
  temperature?: number;
  maxTokens?: number;
  system?: string;
  onDelta?: (delta: string, full: string) => void;
  signal?: AbortSignal;
  /** Force live web access on or off for this one call. Defaults to the
   *  Settings preference. */
  web?: boolean;
  /** Where this call belongs in a trace. Optional everywhere: an app that
   *  knows nothing about the harness still gets a span, just an unparented
   *  one. */
  trace?: { parentId?: string; runId?: string; role?: string; name?: string };
  /** Set false to send the system prompt exactly as given.
   *
   *  Everything the user talks to should sound like the same assistant, so the
   *  chosen voice and the "about you" note are prepended by default. The pet
   *  opts out: it has a personality of its own, and blending "deadpan" with
   *  "thorough" produces something that is neither. */
  persona?: boolean;
  /** Streams a reasoning model's thinking, which is not part of `text`. */
  onReasoning?: (delta: string, full: string) => void;
  reasoningEffort?: "low" | "medium" | "high";
  /** Default true: an empty answer is retried once with more room and less
   *  thinking. Set false where an empty reply is itself the signal. */
  rescueEmpty?: boolean;
  /** Native tool calling. When the model calls tools, `AskResult.toolCalls`
   *  carries the complete calls; running them is the caller's job. */
  tools?: ToolSpec[];
  /** Fires once per complete tool call after the stream settles. */
  onToolCall?: (call: ToolCall) => void;
  /** What the call was charged, however it ended. A stopped or failed call
   *  throws, so this is the only way to learn what it used. Fires twice when an
   *  empty answer is retried. */
  onCharge?: (charge: Charge) => void;
  /** Whether the backup models in Settings may answer when this one cannot. By default they may
   *  for the model of the whole desktop, and not for one that this call names: a comparison or a
   *  judge wants that model's answer or none. */
  backup?: boolean;
}

export interface AskResult {
  text: string;
  costUsd: number;
  /** False when the model has no known price and `costUsd` is a stand-in. */
  priceKnown: boolean;
  tokensIn: number;
  tokensOut: number;
  ms: number;
  /** The model's thinking, when it streamed any. */
  reasoning?: string;
  /** "length" means the token cap cut the reply off. */
  finish?: "stop" | "length";
  /** True when the first attempt came back empty and this is the retry. */
  rescued?: boolean;
  /** Native tool calls the model made (only when `tools` was passed). */
  toolCalls?: ToolCall[];
  /** Set when a backup model answered: which one. */
  answeredBy?: BackupModel;
}

/* ────────────────────────────────────────────────────────────────────────────
   Tracing.

   Every model call in this OS goes through ask(), which is the only reason
   the runtime layer is affordable: one function to instrument instead of
   twenty call sites, and no app has to know tracing exists. Observatory has
   subscribed to the "span" event since it was written and, until now, nothing
   in the codebase ever published one — a viewer with no producer.

   Two events per call, the same id both times. The first is emitted before the
   request so a call that hangs or throws is still visible as an open span;
   Observatory upserts by id, so the second replaces it. A span only written on
   success would make exactly the runs you need to debug the ones that leave no
   trace.
   ──────────────────────────────────────────────────────────────────────────── */

/** Parent for calls made by code that cannot pass `trace` down — a swarm
 *  worker deep inside a helper, say. The harness sets it around a run. */
let ambientParent: { parentId?: string; runId?: string } | null = null;

export function withTraceParent<T>(ctx: { parentId?: string; runId?: string } | null, fn: () => T): T {
  const previous = ambientParent;
  ambientParent = ctx;
  try {
    return fn();
  } finally {
    ambientParent = previous;
  }
}

let spanSeq = 0;
const nextSpanId = () => `sp_${(spanSeq++).toString(36)}_${Math.floor(performance.now()).toString(36)}`;

/** Route one chat call to the right place.
 *
 *  A local provider is fetched straight from the browser — a serverless
 *  function has no path to the user's localhost. Everything else goes through
 *  /api/ai/chat, which lets the deployment supply a key so a visitor without
 *  one still gets a working desktop. */
/** Providers cap output differently (DeepSeek's chat model stops at 8192),
 *  and a request above the cap is rejected outright rather than clamped. One
 *  step down to a size every current provider accepts, then give up. */
const TOKEN_LIMIT_ERROR = /max[_ ]?(?:completion[_ ]?)?tokens|maximum.{0,40}tokens|tokens.{0,40}(?:exceed|too large|must be|less than)/i;
async function askSized(opts: AskOptions): Promise<AskResult> {
  try {
    return await askOnce(opts);
  } catch (e) {
    const wanted = opts.maxTokens ?? 0;
    if (wanted > 8192 && TOKEN_LIMIT_ERROR.test((e as Error)?.message ?? "")) return askOnce({ ...opts, maxTokens: 8192 });
    throw e;
  }
}

/** Wait, or be stopped while waiting. */
const rest = (ms: number, signal?: AbortSignal) => new Promise<void>((ok, no) => {
  const stop = () => { clearTimeout(t); no(new DOMException("Stopped.", "AbortError")); };
  const t = setTimeout(() => { signal?.removeEventListener("abort", stop); ok(); }, ms);
  signal?.addEventListener("abort", stop, { once: true });
});

const told = new Map<string, number>();
/** Say which model answered and why, once in a while: a run of twenty calls is one piece of news. */
function tellBackup(own: BackupModel, by: BackupModel, why: string) {
  const key = `${own.provider} ${own.model} ${by.provider} ${by.model}`, now = Date.now();
  if (now - (told.get(key) ?? -Infinity) < 600_000) return;
  told.set(key, now);
  bus.emit("notify", { title: `${by.model} answered instead`, body: `${getProvider(own.provider)?.name ?? own.provider} ${why}. Backup models are in Settings, under AI.`, kind: "info" });
}

/** The call, tried again when the provider is only busy, and then asked of the backup models.
 *  Once a word has arrived neither happens: it is on the screen, and a second answer would
 *  start over underneath it. */
async function askSteady(opts: AskOptions): Promise<AskResult> {
  const s = useSettings.getState();
  const own = { provider: opts.provider ?? s.ai.provider, model: opts.model ?? s.ai.model };
  const others = (opts.backup ?? (!opts.provider && !opts.model)) ? backupsFor(s.ai.backups, own) : [];
  let heard = false, firstError: unknown, why = "";
  const listening: AskOptions = {
    ...opts,
    onDelta: (d, full) => { heard = true; opts.onDelta?.(d, full); },
    onReasoning: (d, full) => { heard = true; opts.onReasoning?.(d, full); },
  };
  for (const m of [own, ...others]) {
    // A model on this computer that does not answer is not running: a second try finds the same.
    const here = Boolean(getProvider(m.provider)?.local) || ["bridge", "browser", "gguf"].includes(m.provider);
    for (let tried = 1; ; tried++) {
      try {
        const r = await askSized(m === own ? listening : { ...listening, ...m });
        if (m === own) return r;
        tellBackup(own, m, why);
        return { ...r, answeredBy: m };
      } catch (e) {
        firstError ??= e;
        if (heard || opts.signal?.aborted || (e as Error)?.name === "AbortError") throw e;
        const trouble = troubleOf((e as Error)?.message ?? "");
        // Broken off on the way, not refused: worth another try only where the browser says it is online.
        const lost = brokeOff(e) && !(typeof navigator !== "undefined" && navigator.onLine === true);
        const wait = here || lost ? null : waitFor(trouble, tried);
        if (wait !== null) { await rest(wait, opts.signal); continue; }
        if (m === own) why = here ? "did not answer on this computer" : whyWords(trouble);
        // What a backup says about itself is no news: the error to show is the chosen model's.
        if (m === own && !here && !asksAnother(trouble)) throw e;
        break;
      }
    }
  }
  throw firstError;
}

export async function ask(opts: AskOptions): Promise<AskResult> {
  const first = await askSteady(opts);
  // A reply that is only tool calls is not empty: the calls are the answer.
  if (first.text.trim() || first.toolCalls?.length || opts.rescueEmpty === false || opts.signal?.aborted) return first;
  // Empty answer. With a reasoning model this is almost always the whole
  // max_tokens budget spent thinking, so the fix is room plus an instruction to
  // stop deliberating, not the same request again.
  const s = useSettings.getState();
  const base = opts.maxTokens ?? s.ai.maxTokens;
  const second = await askSteady({
    ...opts,
    // The model that was asked first, so that the two attempts are one answer.
    ...(first.answeredBy ? { ...first.answeredBy, backup: false } : {}),
    maxTokens: Math.min(32000, Math.max(base * 2, 8000)),
    reasoningEffort: "low",
    system: `${opts.system ?? s.ai.systemPrompt ?? ""}\n\nYour previous attempt produced no answer text${first.finish === "length" ? " because it ran out of tokens while thinking" : ""}. Think briefly, then write the final answer itself in full.`.trim(),
  });
  return { ...second, costUsd: first.costUsd + second.costUsd, tokensIn: first.tokensIn + second.tokensIn, tokensOut: first.tokensOut + second.tokensOut, ms: first.ms + second.ms, rescued: true, ...(first.answeredBy ? { answeredBy: first.answeredBy } : {}) };
}

/** What the Memory Vault holds that helps with this question, when the person lets assistants use it. */
async function known(messages: ChatMessage[]): Promise<string> {
  if (!useSettings.getState().ai.useMemories) return "";
  const last = messages.filter((m) => m.role === "user").at(-1);
  try { return (await import("@/kernel/memory-note")).noteFor(last ? messageText(last).slice(0, 4000) : ""); } catch { return ""; }
}

async function askOnce(opts: AskOptions): Promise<AskResult> {
  const s = useSettings.getState();
  const providerId = opts.provider ?? s.ai.provider;
  const provider = getProvider(providerId);
  if (!provider) throw new Error(`Unknown provider "${providerId}".`);

  const model = opts.model ?? s.ai.model;
  const baseSystem = opts.system ?? s.ai.systemPrompt;
  const spoken = opts.persona === false ? baseSystem : withPersona(baseSystem, s);
  const system = [spoken, opts.persona === false ? "" : await known(opts.messages)].filter(Boolean).join("\n\n");
  const messages: ChatMessage[] = [
    ...(system ? [{ role: "system" as const, content: system }] : []),
    ...opts.messages.filter((m) => m.role !== "system"),
  ];

  const price = modelPrice(providerId, model);
  // A model on this computer costs nothing, so an empty budget is no reason to refuse it.
  if (price.source !== "local" && s.ai.budgetUsd > 0 && s.ai.spentUsd >= s.ai.budgetUsd) {
    throw new Error(`AI budget of $${s.ai.budgetUsd.toFixed(2)} reached. Raise it in Settings → AI to continue.`);
  }

  const sent = messages.map(messageText).join(" ");
  const over = overBudget({ price, sent, spentUsd: s.ai.spentUsd, budgetUsd: s.ai.budgetUsd });
  if (over) {
    throw new Error(`AI budget of $${s.ai.budgetUsd.toFixed(2)} is nearly used: $${over.leftUsd.toFixed(4)} is left, and sending this alone costs about $${over.costUsd.toFixed(4)}. Raise it in Settings → AI, or send less.`);
  }

  const started = performance.now();
  const startedAt = Date.now();
  let text = "";
  let reasoning = "";
  let finish: AskResult["finish"];
  let usage = { inputTokens: 0, outputTokens: 0 };
  const calls = new ToolCallAccumulator();

  // Stopped before it began: nothing will leave this page, so nothing is charged.
  const unsent = Boolean(opts.signal?.aborted);
  const spanId = nextSpanId();
  const spanParent = opts.trace?.parentId ?? ambientParent?.parentId ?? null;
  const spanName = opts.trace?.name ?? `${providerId} · ${model}`;
  const emitSpan = (fields: Record<string, unknown>) =>
    bus.emit("span", {
      id: spanId,
      parentId: spanParent,
      name: spanName,
      kind: "model",
      startedAt,
      runId: opts.trace?.runId ?? ambientParent?.runId,
      role: opts.trace?.role ?? "llm",
      ...fields,
    });
  emitSpan({});

  // Every way out of the call goes through here once, so a stopped or failed
  // one is still charged for what it used and its span is still closed.
  const settle = (outcome: "done" | "stopped" | "failed", error?: string): Charge => {
    const charge = chargeFor({
      price, usage, outcome,
      sent,
      // Thinking is billed as output, so an estimate that ignores it undercounts
      // exactly the calls that cost the most.
      received: text + reasoning + calls.result().map((c) => c.args).join(""),
    });
    recordSpend(charge);
    // Truncated: a span is a receipt, and a receipt that carries every token of
    // every reply will exhaust the origin's storage quota and take unrelated
    // stores down with it.
    emitSpan({
      endedAt: Date.now(), tokensIn: charge.tokensIn, tokensOut: charge.tokensOut, costUsd: charge.costUsd, text: text.slice(0, 4000),
      ...(charge.priceKnown ? {} : { priceUnknown: true }), ...(charge.estimated ? { estimated: true } : {}), ...(error ? { error } : {}),
    });
    opts.onCharge?.(charge);
    return charge;
  };

  try {
    const baseUrl = s.ai.baseUrls[providerId] || provider.baseUrl;
    const apiKey = s.ai.keys[providerId] ?? "";

    if (providerId === "bridge") {
      // A local CLI through the Bridge daemon: one request, one answer (the CLI
      // prints its reply when it finishes, so there is nothing to stream).
      const which = parseBridgeModel(model);
      if (!which) throw new Error(`"${model}" is not a Bridge CLI. Use claude, claude:<model> or codex.`);
      if (!apiKey) throw new Error("Paste the Bridge pairing token as the key for the Bridge provider (Settings > Providers). Start the daemon from the Bridge app first.");
      const res = await fetch(`${baseUrl.replace(/\/+$/, "")}/ai`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-aurora-token": apiKey },
        body: JSON.stringify({ cli: which.cli, model: which.model, system: system ?? "", prompt: transcriptPrompt(messages) }),
        signal: opts.signal,
      }).catch((e: unknown) => { throw new Error(`Could not reach the Bridge at ${baseUrl} (${(e as Error).message}). Is the daemon running? From an https page some browsers block localhost; see the Bridge app.`, { cause: e }); });
      const body = (await res.json().catch((e: unknown) => { if (brokeOff(e)) throw e; return {}; })) as { text?: string; error?: string; stderr?: string };
      if (!res.ok) throw new Error(`Bridge ${which.cli}: ${body.error ?? res.status}${body.stderr ? ` -- ${body.stderr.slice(-300)}` : ""}`);
      text = body.text ?? "";
      opts.onDelta?.(text, text);
    } else if (providerId === "browser") {
      // The on-device model. Usage is estimated below from text length; it costs nothing.
      for await (const delta of promptOnDevice(system ?? "", messages, opts.signal)) {
        text += delta;
        opts.onDelta?.(delta, text);
      }
    } else if (providerId === "gguf") {
      // The user's own GGUF file, run in this page. Costs nothing; usage is estimated below.
      for await (const delta of promptGguf(model, system ?? "", messages, { signal: opts.signal, temperature: opts.temperature ?? s.ai.temperature, maxTokens: opts.maxTokens ?? s.ai.maxTokens })) {
        text += delta;
        opts.onDelta?.(delta, text);
      }
    } else if (provider.local) {
      for await (const chunk of streamChat({
        dialect: provider.dialect, baseUrl, apiKey, model, messages,
        // Ollama / LM Studio through the paired bridge, past their CORS allowlist.
        fetchImpl: localModelFetch(providerId, baseUrl),
        temperature: opts.temperature ?? s.ai.temperature,
        maxTokens: opts.maxTokens ?? s.ai.maxTokens,
        web: opts.web ?? s.ai.webAccess,
        reasoningEffort: opts.reasoningEffort,
        ...(opts.tools?.length ? { tools: opts.tools } : {}),
        signal: opts.signal,
      })) {
        if (chunk.delta) { text += chunk.delta; opts.onDelta?.(chunk.delta, text); }
        if (chunk.toolCalls) calls.add(chunk.toolCalls);
        if (chunk.reasoning) { reasoning += chunk.reasoning; opts.onReasoning?.(chunk.reasoning, reasoning); }
        if (chunk.finish) finish = chunk.finish;
        if (chunk.usage) usage = mergeUsage(usage, chunk.usage);
        if (chunk.done) break;
      }
    } else {
      const res = await fetch("/api/ai/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          provider: providerId, model, messages,
          temperature: opts.temperature ?? s.ai.temperature,
          maxTokens: opts.maxTokens ?? s.ai.maxTokens,
          apiKey: apiKey || undefined,
          baseUrl: s.ai.baseUrls[providerId] || undefined,
          web: opts.web ?? s.ai.webAccess,
          reasoningEffort: opts.reasoningEffort,
          ...(opts.tools?.length ? { tools: opts.tools } : {}),
        }),
        signal: opts.signal,
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: `${res.status} ${res.statusText}` }));
        throw new Error(err.error ?? "Request failed.");
      }
      if (!res.body) throw new Error("No response stream.");

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      outer: while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const frames = buf.split(/\n\n/);
        buf = frames.pop() ?? "";
        for (const frame of frames) {
          const line = frame.split("\n").find((l) => l.startsWith("data:"));
          if (!line) continue;
          const evt = JSON.parse(line.slice(5).trim()) as { delta?: string; reasoning?: string; finish?: AskResult["finish"]; usage?: typeof usage; error?: string; done?: boolean; toolCalls?: Parameters<ToolCallAccumulator["add"]>[0] };
          if (evt.error) throw new Error(evt.error);
          if (evt.toolCalls) calls.add(evt.toolCalls);
          if (evt.delta) { text += evt.delta; opts.onDelta?.(evt.delta, text); }
          if (evt.reasoning) { reasoning += evt.reasoning; opts.onReasoning?.(evt.reasoning, reasoning); }
          if (evt.finish) finish = evt.finish;
          if (evt.usage) usage = mergeUsage(usage, evt.usage);
          if (evt.done) break outer;
        }
      }
    }
  } catch (e) {
    // A page that is reloaded breaks its requests off while its code still runs. Every caller
    // would save that as a failure, over the "running" that the next start can resume from.
    if (!opts.signal?.aborted && brokeOff(e)) await holdIfLeaving();
    const stopped = (opts.signal?.aborted || (e as Error)?.name === "AbortError") && !unsent;
    settle(stopped ? "stopped" : "failed", stopped || unsent ? "Stopped before it finished." : e instanceof Error ? e.message : "Request failed.");
    throw e;
  }

  const charge = settle("done");
  const ms = Math.round(performance.now() - started);
  const toolCalls = calls.result();
  for (const c of toolCalls) opts.onToolCall?.(c);
  return { text, costUsd: charge.costUsd, priceKnown: charge.priceKnown, tokensIn: charge.tokensIn, tokensOut: charge.tokensOut, ms, ...(reasoning ? { reasoning } : {}), ...(finish ? { finish } : {}), ...(toolCalls.length ? { toolCalls } : {}) };
}

/** Layer the user's chosen voice and their "about you" note over a task
 *  prompt. The task comes first: a tone preference must not be able to talk a
 *  model out of the thing it was actually asked to do. */
export function withPersona(base: string, s = useSettings.getState()): string {
  const parts = [base].filter(Boolean);
  // One tone, from whichever source the user picked. Two would average into
  // neither — see assistantSteeringLine.
  const steer = assistantSteeringLine(s.assistantSteering, s.voice, s.petPersonality);
  if (steer) parts.push(steer);
  if (s.aboutMe.trim()) parts.push(`About the person you are helping: ${s.aboutMe.trim()}`);
  return parts.join("\n\n");
}

/** React wrapper with streaming text, in-flight state and cancellation. */
export function useAI() {
  const [streaming, setStreaming] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const run = useCallback(async (opts: Omit<AskOptions, "onDelta" | "signal">) => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setStreaming(true);
    setError(null);
    setText("");
    try {
      const result = await ask({ ...opts, signal: ctrl.signal, onDelta: (_d, full) => setText(full) });
      return result;
    } catch (e) {
      if ((e as Error).name === "AbortError") return null;
      const msg = e instanceof Error ? e.message : "Request failed.";
      setError(msg);
      throw e;
    } finally {
      setStreaming(false);
      abortRef.current = null;
    }
  }, []);

  const stop = useCallback(() => abortRef.current?.abort(), []);

  return { run, stop, streaming, text, error, setText };
}
