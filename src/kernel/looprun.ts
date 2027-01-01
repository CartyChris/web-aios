"use client";

import { create } from "zustand";
import { useJobs } from "./jobs";
import { bus } from "./bus";
import { useSettings } from "./settings";
import { runAgentLoop, type LoopIteration, type LoopResult } from "@/lib/agent-loop";
import { ask } from "@/lib/useAI";
import { jevDecider } from "@/lib/s1-os";
import { EMULATED_SYSTEM, buildEmulatedPrompt, parseEmulatedReply } from "@/lib/s1/emulated";
import type { Decider } from "@/lib/s1/types";
import {
  heldElsewhere, packLoopCheckpoint, parseLoopBeat, parseLoopCheckpoint, withBeat, MAX_LOOP_CHECKPOINT,
  type LoopBeat, type LoopCheckpoint, type LoopInputs,
} from "@/lib/loop-resume";
import { foundLine, readLooks } from "@/lib/gather";
import { uid } from "@/lib/format";
import { costLabel } from "@/lib/ai-cost";

/* The Agent Loop's run, kept here and not in its window: closing or minimizing
   the window used to leave the run spending with no Stop and its result lost.
   The app (apps/Loop.tsx) is a view over this store.

   Two keys in localStorage make a run survive the page as well: a checkpoint
   after every round and a small beat in between (lib/loop-resume.ts). One tab
   at a time holds them, by a web lock where the browser has them and by the
   beat where it does not. */

const RUN_KEY = "webaios.loop.run.v1";
const BEAT_KEY = "webaios.loop.beat.v1";
const LOCK = "webaios-loop-run";
const BEAT_MS = 5000;

/** Not saved: after a reload this is another page, and the old one let go on its way out. */
const TAB = uid("tab");

export const SOURCE_TEXT: Record<LoopResult["final"]["source"], { label: string; color: string; note: string }> = {
  verified: { label: "verified", color: "var(--os-ok)", note: "An attempt the judge passed." },
  "final-pass": { label: "final pass", color: "var(--accent-ink)", note: "Written by the final pass from everything the loop learned. Not separately verified." },
  "best-attempt": { label: "best attempt", color: "var(--os-warn)", note: "No attempt passed verification; this is the most substantial one." },
  fallback: { label: "fallback report", color: "var(--os-danger)", note: "No model produced an artifact. This report says what happened and how to get one." },
};

interface LoopRunState {
  running: boolean;
  /** What the run on screen was asked to do; null before the first one. */
  inputs: LoopInputs | null;
  iterations: LoopIteration[];
  result: LoopResult | null;
  phase: string;
  live: { text: string; reasoning: string };
  spent: number;
  /** Part of `spent` is a stand-in for a model with no known price. */
  priceUnknown: boolean;
  error: string | null;
  /** Something the person should know that is not a failure of the run. */
  note: string | null;
  /** A run that was cut off and can be carried on. */
  saved: LoopCheckpoint | null;
}

export const useLoopRun = create<LoopRunState>()(() => ({
  running: false, inputs: null, iterations: [], result: null, phase: "", live: { text: "", reasoning: "" }, spent: 0, priceUnknown: false, error: null, note: null, saved: null,
}));
const set = useLoopRun.setState;

/* ── What is saved ───────────────────────────────────────────────────────── */

const read = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const saveRun = (text: string) => { try { localStorage.setItem(RUN_KEY, text); return true; } catch { return false; } };
const saveBeat = (beat: LoopBeat) => { try { localStorage.setItem(BEAT_KEY, JSON.stringify(beat)); } catch { /* storage is full or blocked: other tabs go by the lock */ } };
const readBeat = () => parseLoopBeat(read(BEAT_KEY));
const forget = () => { try { localStorage.removeItem(RUN_KEY); localStorage.removeItem(BEAT_KEY); } catch { /* storage is blocked: nothing was saved */ } };

let parsed: { raw: string | null; cp: LoopCheckpoint | null } = { raw: null, cp: null };
function readSaved(): LoopCheckpoint | null {
  // Asked every few seconds while the app is open, and it can be over a megabyte.
  const raw = read(RUN_KEY);
  if (raw !== parsed.raw) parsed = { raw, cp: parseLoopCheckpoint(raw, Date.now()) };
  return parsed.cp && withBeat(parsed.cp, readBeat());
}

/* ── One tab at a time ───────────────────────────────────────────────────── */

// Missing in older browsers and on plain http, whatever the types say.
const locks = () => (typeof navigator === "undefined" ? undefined : (navigator.locks as LockManager | undefined));

/** Take the run for this tab. Null when another tab has it; otherwise call the result to let go. */
async function claim(beat: LoopBeat): Promise<(() => void) | null> {
  const manager = locks();
  if (manager) {
    try {
      return await new Promise<(() => void) | null>((got, failed) => {
        manager.request(LOCK, { ifAvailable: true }, (lock) => {
          if (!lock) { got(null); return; }
          return new Promise<void>((release) => got(() => release()));
        }).catch(failed);
      });
    } catch { /* not allowed here: the beat decides */ }
  }
  const held = readBeat();
  if (held && heldElsewhere(held, TAB, Date.now())) return null;
  saveBeat(beat);
  // Two tabs that asked at the same moment both got this far; the last to write has it.
  await new Promise((done) => setTimeout(done, 80));
  const now = readBeat();
  return now && now.owner !== TAB ? null : () => {};
}

/** A tab in the background may be alive and slow to say so; the lock knows. */
async function lockedElsewhere(): Promise<boolean> {
  try { return !!(await locks()?.query())?.held?.some((l) => l.name === LOCK); } catch { return false; }
}

/** Look for a run that was cut off. The app calls this while it is open and nothing is running. */
export async function refreshSaved(): Promise<void> {
  const elsewhere = await lockedElsewhere();
  if (useLoopRun.getState().running) return;
  const cp = elsewhere ? null : readSaved();
  const saved = cp && !heldElsewhere({ owner: cp.owner, at: cp.beatAt }, TAB, Date.now()) ? cp : null;
  const shown = useLoopRun.getState().saved;
  if (saved?.id !== shown?.id || saved?.savedAt !== shown?.savedAt || saved?.spent !== shown?.spent || saved?.busy !== shown?.busy) set({ saved });
}

export async function discardSaved(): Promise<void> {
  const cp = useLoopRun.getState().saved;
  set({ saved: null });
  if (!cp || useLoopRun.getState().running) return;
  const release = await claim({ id: cp.id, owner: TAB, at: Date.now(), spent: cp.spent, busy: cp.busy });
  if (!release) return;
  // A run started here meanwhile has the keys now.
  if (!useLoopRun.getState().running) forget();
  release();
}

/* ── Running ─────────────────────────────────────────────────────────────── */

/** The Jev judge: the real System One model when a TypeSafe key is saved,
 *  otherwise the judge model answering the same typed questions, labelled as
 *  an emulation so nobody mistakes self-reported probabilities for Jev's. */
function makeJevJudge(key: string, provider: string | undefined, model: string | undefined, signal?: AbortSignal): Decider {
  if (key) return jevDecider(key);
  return {
    kind: "emulated",
    label: `emulated by ${model || useSettings.getState().ai.model}`,
    decide: async ({ state, questions }) => {
      const r = await ask({ messages: [{ role: "user", content: buildEmulatedPrompt(state, questions) }], system: EMULATED_SYSTEM, persona: false, temperature: 0, web: false, provider, model, signal, trace: { name: "loop-jev-emulated", role: "judge" } });
      return { raw: parseEmulatedReply(r.text) ?? {}, costUsd: r.costUsd, priceUnknown: !r.priceKnown };
    },
  };
}

let controller: AbortController | null = null;
export const stopLoop = () => controller?.abort();

export const startLoop = (inputs: LoopInputs, windowId?: string) => run(inputs, null, windowId);
export async function resumeLoop(windowId?: string): Promise<void> {
  const cp = useLoopRun.getState().saved;
  if (cp) await run(cp.inputs, cp, windowId);
}

async function run(inputs: LoopInputs, offered: LoopCheckpoint | null, windowId?: string): Promise<void> {
  if (useLoopRun.getState().running || !inputs.objective.trim()) return;
  const ctrl = new AbortController();
  controller = ctrl;
  const id = offered?.id ?? uid("run");
  let spent = offered?.spent ?? 0;
  let busy = offered?.busy ?? false;
  set({ running: true, inputs, iterations: offered?.iterations ?? [], result: null, phase: "", live: { text: "", reasoning: "" }, spent, priceUnknown: !!offered?.iterations.some((i) => i.priceUnknown), error: null, note: null, saved: null });

  const release = await claim({ id, owner: TAB, at: Date.now(), spent, busy });
  let from = offered;
  if (offered) {
    // Read again now that no other tab can change it: one may have finished it,
    // discarded it or got further.
    const now = release ? readSaved() : null;
    if (!release || now?.id !== id || ctrl.signal.aborted) {
      release?.();
      controller = null;
      set({ running: false, inputs: null, iterations: [], spent: 0, note: ctrl.signal.aborted ? null : release ? "That loop was finished or discarded in another tab." : "That loop is running in another tab." });
      void refreshSaved();
      return;
    }
    from = now;
    spent = now.spent;
    set({ iterations: now.iterations, spent });
  } else if (release) forget();
  else set({ note: "Another tab is running a loop, so this one cannot be resumed if this page closes." });
  const mine = !!release;
  busy = false;

  // Only without web locks: this page was frozen long enough for another tab to take over.
  const taken = () => { const b = readBeat(); return !!b && heldElsewhere(b, TAB, Date.now()); };
  const beat = (at = Date.now()) => {
    if (!mine) return;
    if (taken()) { ctrl.abort(); return; }
    saveBeat({ id, owner: TAB, at, spent, busy });
  };
  const letGo = () => beat(0);
  beat();
  const timer = setInterval(() => beat(), BEAT_MS);
  window.addEventListener("pagehide", letGo);
  let kept = !!from;

  const { judge } = inputs;
  const provider = judge.model ? judge.provider || undefined : undefined;
  const target = { appId: "loop", ...(windowId ? { windowId } : {}) };
  const jobId = useJobs.getState().start({
    kind: "task", title: `Agent Loop: ${inputs.objective.slice(0, 60)}`, progress: (from?.iterations.length ?? 0) / inputs.maxIters, target,
    actions: [{ id: "stop", label: "Stop", run: () => ctrl.abort() }],
  });

  let stopped = false;
  try {
    const looks = offered ? [] : readLooks(useSettings.getState().ai.lookFirst);
    if (looks.length) {
      set({ phase: "Looking things up" });
      const { gather } = await import("./gather");
      const g = await gather(inputs.objective, looks, ctrl.signal);
      inputs = { ...inputs, material: g.text };
      set({ inputs, note: foundLine(g) });
    }
    const res = await runAgentLoop({
      objective: inputs.objective, material: inputs.material,
      maxIters: inputs.maxIters,
      priceCapUsd: inputs.priceCapUsd,
      judge: judge.model ? { provider, model: judge.model, plansFirst: judge.plansFirst, finalPass: judge.finalPass } : undefined,
      definitionOfDone: inputs.dod,
      stopOnPass: inputs.stopOnPass,
      gauntlet: inputs.gauntlet,
      llmJudge: judge.llm,
      jevJudge: judge.jev ? { decider: makeJevJudge(useSettings.getState().ai.keys.typesafe ?? "", provider, judge.model || undefined, ctrl.signal), threshold: judge.jevThreshold } : undefined,
      resume: from ? { iterations: from.iterations, spent, phase: from.phase } : undefined,
      signal: ctrl.signal,
      onEvent: (e) => {
        if (e.type === "phase") {
          // Every phase is one model call, and `cost` follows it when it is paid.
          busy = true;
          beat();
          // Keep what was on screen until the next phase actually says
          // something; clearing first is what made the panel look blank.
          set((s) => ({ phase: e.phase, live: { text: s.live.text, reasoning: "" } }));
          useJobs.getState().update(jobId, { detail: e.phase });
        } else if (e.type === "live") {
          set((s) => ({ live: e.reasoning !== undefined ? { ...s.live, reasoning: e.reasoning } : { text: e.text, reasoning: s.live.reasoning } }));
        } else if (e.type === "iteration") {
          set((s) => ({ iterations: [...s.iterations, e.iteration], live: { text: "", reasoning: "" } }));
          useJobs.getState().update(jobId, { progress: Math.min(0.95, e.iteration.n / inputs.maxIters) });
        } else if (e.type === "cost") {
          spent = e.costUsd;
          busy = false;
          beat();
          set({ spent, priceUnknown: e.priceUnknown });
        } else if (e.type === "checkpoint" && mine && e.iterations.length && !taken()) {
          const now = Date.now();
          const cp: LoopCheckpoint = { v: 1, id, owner: TAB, beatAt: now, savedAt: now, inputs, iterations: e.iterations, spent: e.spent, phase: e.phase, busy };
          // Storage may have less room left than the cap allows for, so try a smaller copy too.
          const ok = [MAX_LOOP_CHECKPOINT, MAX_LOOP_CHECKPOINT / 5].some((max) => { const text = packLoopCheckpoint(cp, max); return text !== null && saveRun(text); });
          if (ok) kept = true;
          else set({ note: "This loop could not be saved, so it cannot be resumed from here if the page closes. Free some space in Settings, Storage." });
        }
      },
    });
    // Finished means nothing is left to do. Anything else can be carried on.
    stopped = ctrl.signal.aborted || res.stopped === "aborted" || res.stopped === "budget" || res.stopped === "error";
    // The budget check comes before the request, so nothing was being paid for.
    if (res.stopped === "budget") busy = false;
    const label = SOURCE_TEXT[res.final.source].label;
    const files = `${res.final.files.length} file${res.final.files.length === 1 ? "" : "s"}`;
    const good = !stopped && (res.final.source === "verified" || res.final.source === "final-pass");
    set({ result: res, iterations: res.iterations, spent: res.costUsd, priceUnknown: res.priceUnknown, ...(res.error ? { error: `The loop stopped early: ${res.error}` } : {}) });
    useJobs.getState().finish(jobId, good ? "done" : "error", `${stopped ? "Stopped · " : ""}${label} · ${files}`);
    bus.emit("notify", {
      title: res.stopped === "converged" ? `Loop converged in ${res.iterations.length} iteration${res.iterations.length === 1 ? "" : "s"}` : `Loop ${stopped ? "stopped" : "finished"}: ${label}`,
      body: `${files} · ${costLabel({ costUsd: res.costUsd, priceKnown: !res.priceUnknown })}${res.stopped === "price-cap" ? " · stopped at your price cap" : res.stopped === "error" ? " · stopped by an error" : ""}`,
      kind: good ? "success" : "warn",
      target,
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Loop failed.";
    if ((e as Error).name !== "AbortError") set({ error: message });
    useJobs.getState().finish(jobId, "error", message);
  } finally {
    clearInterval(timer);
    window.removeEventListener("pagehide", letGo);
    if (mine) {
      if (stopped && kept) letGo();
      else if (!taken()) forget();
    }
    release?.();
    controller = null;
    set({ running: false, phase: "", live: { text: "", reasoning: "" } });
    // The browser lists a lock for a moment after it is let go.
    setTimeout(() => void refreshSaved(), 200);
  }
}
