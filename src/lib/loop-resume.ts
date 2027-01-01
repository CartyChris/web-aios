/* ────────────────────────────────────────────────────────────────────────────
   Resuming an Agent Loop run that was cut off by a reload, a crash, Stop or a
   provider error.

   After every round the run saves a checkpoint: the inputs it began with, the
   finished rounds and what they cost. Between rounds a much smaller "beat"
   says which tab is running it, that the tab is still alive, and what has been
   spent since. They are separate because the checkpoint can be over a megabyte
   and the beat is written every few seconds.

   Both come from localStorage, so both are validated like any other untrusted
   input: a checkpoint is either entirely sound or it is null.

   PURE.
   ──────────────────────────────────────────────────────────────────────────── */

import { extractFiles, pickResult, type Defect, type JudgeVote, type LoopIteration, type LoopPhase } from "./loop-policy";

/** What the person asked for, fixed when the run began: the settings on screen may change later. */
export interface LoopInputs {
  objective: string;
  /** The definition of done; empty means the objective itself. */
  dod: string;
  maxIters: number;
  /** What was looked up before the first round. Kept, so that a resumed run reads the same. */
  material?: string;
  priceCapUsd: number;
  stopOnPass: boolean;
  gauntlet: boolean;
  /** Never a key: the run reads those from Settings each time. */
  judge: {
    provider: string;
    model: string;
    plansFirst: boolean;
    finalPass: boolean;
    llm: boolean;
    jev: boolean;
    jevThreshold: number;
  };
}

export interface LoopCheckpoint {
  v: 1;
  id: string;
  /** The tab that runs it, and when that tab last said so. 0 when it let go. */
  owner: string;
  beatAt: number;
  savedAt: number;
  inputs: LoopInputs;
  iterations: LoopIteration[];
  spent: number;
  phase: LoopPhase;
  /** A paid call was under way, so its cost is in nobody's total. */
  busy: boolean;
}

export interface LoopBeat {
  id: string;
  owner: string;
  at: number;
  spent: number;
  busy: boolean;
}

export const MAX_ROUNDS = 8;
export const MAX_LOOP_CHECKPOINT = 1_500_000;
export const MAX_LOOP_AGE = 7 * 24 * 3_600_000;
export const LOOP_BEAT_STALE = 15_000;
/** Clocks are adjusted, but not by much. */
const FUTURE = 60_000;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isAmount = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
const isId = (v: unknown): v is string => typeof v === "string" && /^[\w-]{1,64}$/.test(v);
const isBool = (v: unknown): v is boolean => typeof v === "boolean";
const isText = (v: unknown, max = MAX_LOOP_CHECKPOINT): v is string => typeof v === "string" && v.length <= max;
const optional = (v: unknown, ok: (v: unknown) => boolean) => v === undefined || ok(v);

/** The text to store, or null when even the best round does not fit under `max`
 *  characters. Middle rounds lose their output first, oldest first: a resumed
 *  run builds on the best one and reports on the last. */
export function packLoopCheckpoint(cp: LoopCheckpoint, max = MAX_LOOP_CHECKPOINT): string | null {
  // The files are copies of what is in `action`; parsing rebuilds them.
  const iterations: LoopIteration[] = cp.iterations.map((i) => ({ ...i, files: undefined }));
  const best = pickResult(iterations)?.n;
  const last = iterations.length;
  const droppable = iterations.filter((i) => i.n !== best && i.n !== last && i.action).map((i) => i.n);
  if (last !== best) droppable.push(last);
  for (;;) {
    const text = JSON.stringify({ ...cp, iterations });
    if (text.length <= max) return text;
    const n = droppable.shift();
    if (n === undefined) return null;
    iterations[n - 1] = { ...iterations[n - 1], action: "", dropped: true };
  }
}

function parseInputs(v: unknown): LoopInputs | null {
  if (!isObj(v) || !isObj(v.judge)) return null;
  const j = v.judge;
  if (!isText(v.objective) || !v.objective.trim() || !isText(v.dod)) return null;
  if (!isAmount(v.maxIters) || !Number.isInteger(v.maxIters) || v.maxIters < 1 || v.maxIters > MAX_ROUNDS) return null;
  if (!isAmount(v.priceCapUsd) || !isBool(v.stopOnPass) || !isBool(v.gauntlet)) return null;
  if (!isText(j.provider, 100) || !isText(j.model, 300) || !isBool(j.plansFirst) || !isBool(j.finalPass) || !isBool(j.llm) || !isBool(j.jev)) return null;
  if (!isAmount(j.jevThreshold) || j.jevThreshold > 1 || !optional(v.material, (m) => isText(m, 40_000))) return null;
  return {
    objective: v.objective, dod: v.dod, maxIters: v.maxIters, priceCapUsd: v.priceCapUsd, stopOnPass: v.stopOnPass, gauntlet: v.gauntlet,
    ...(typeof v.material === "string" ? { material: v.material } : {}),
    judge: { provider: j.provider, model: j.model, plansFirst: j.plansFirst, finalPass: j.finalPass, llm: j.llm, jev: j.jev, jevThreshold: j.jevThreshold },
  };
}

const isVote = (v: unknown): v is JudgeVote => isObj(v) && isText(v.name) && isBool(v.pass) && isText(v.detail) && optional(v.p, (p) => isAmount(p) && p <= 1);
const isDefect = (v: unknown): v is Defect => isObj(v) && isText(v.issue) && (v.severity === "high" || v.severity === "medium" || v.severity === "low");

function parseIteration(v: unknown, n: number): LoopIteration | null {
  if (!isObj(v) || v.n !== n || !isText(v.plan) || !isText(v.action) || !isText(v.learning) || !isAmount(v.ms) || !isAmount(v.costUsd)) return null;
  const verdict = v.verdict;
  if (!isObj(verdict) || !isBool(verdict.pass) || !isText(verdict.reason)) return null;
  if (!optional(v.planner, isText) || !optional(v.actor, isText) || !optional(v.bar, isText) || !optional(v.rescued, isBool)) return null;
  if (!optional(v.dropped, (d) => d === true) || (v.dropped && v.action)) return null;
  if (!optional(v.votes, (a) => Array.isArray(a) && a.length <= 10 && a.every(isVote))) return null;
  if (!optional(v.defects, (a) => Array.isArray(a) && a.length <= 200 && a.every(isDefect))) return null;
  return {
    n, plan: v.plan, action: v.action, verdict: { pass: verdict.pass, reason: verdict.reason }, learning: v.learning, ms: v.ms, costUsd: v.costUsd,
    planner: v.planner as string | undefined, actor: v.actor as string | undefined, bar: v.bar as string | undefined, rescued: v.rescued as boolean | undefined,
    votes: (v.votes as JudgeVote[] | undefined)?.map((x) => ({ name: x.name, pass: x.pass, detail: x.detail, ...(x.p === undefined ? {} : { p: x.p }) })),
    defects: (v.defects as Defect[] | undefined)?.map((x) => ({ severity: x.severity, issue: x.issue })),
    files: extractFiles(v.action),
    ...(v.priceUnknown === true ? { priceUnknown: true as const } : {}),
    ...(v.dropped ? { dropped: true as const } : {}),
  };
}

/** `raw` is the stored text. */
export function parseLoopCheckpoint(raw: unknown, now: number): LoopCheckpoint | null {
  if (typeof raw !== "string" || raw.length > MAX_LOOP_CHECKPOINT) return null;
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return null; }
  if (!isObj(v) || v.v !== 1 || !isId(v.id) || !isId(v.owner) || !isAmount(v.beatAt) || !isBool(v.busy)) return null;
  if (!isAmount(v.savedAt) || now - v.savedAt > MAX_LOOP_AGE || v.savedAt > now + FUTURE) return null;
  const inputs = parseInputs(v.inputs);
  if (!inputs || !Array.isArray(v.iterations) || !v.iterations.length || v.iterations.length > inputs.maxIters) return null;
  if (v.phase !== "final" && (v.phase !== "round" || v.iterations.length >= inputs.maxIters)) return null;
  const iterations: LoopIteration[] = [];
  for (const [i, raw] of v.iterations.entries()) {
    const it = parseIteration(raw, i + 1);
    if (!it) return null;
    iterations.push(it);
  }
  // Less than the rounds add up to would quietly raise the price cap.
  if (!isAmount(v.spent) || v.spent + 1e-6 < iterations.reduce((a, i) => a + i.costUsd, 0)) return null;
  return { v: 1, id: v.id, owner: v.owner, beatAt: v.beatAt, savedAt: v.savedAt, inputs, iterations, spent: v.spent, phase: v.phase, busy: v.busy };
}

export function parseLoopBeat(raw: unknown): LoopBeat | null {
  if (typeof raw !== "string" || raw.length > 1000) return null;
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return null; }
  if (!isObj(v) || !isId(v.id) || !isId(v.owner) || !isAmount(v.at) || !isAmount(v.spent) || !isBool(v.busy)) return null;
  return { id: v.id, owner: v.owner, at: v.at, spent: v.spent, busy: v.busy };
}

/** The checkpoint with what its tab said later: spending only ever goes up. */
export function withBeat(cp: LoopCheckpoint, beat: LoopBeat | null): LoopCheckpoint {
  if (beat?.id !== cp.id) return cp;
  return { ...cp, owner: beat.owner, beatAt: beat.at, spent: Math.max(cp.spent, beat.spent), busy: beat.busy };
}

/** Whether another tab has this run in hand. A beat from the future is a changed clock, not a sign of life. */
export const heldElsewhere = (b: { owner: string; at: number }, me: string, now: number): boolean =>
  b.owner !== me && now - b.at <= LOOP_BEAT_STALE && b.at <= now + FUTURE;

const money = (usd: number) => `$${usd.toFixed(usd > 0 && usd < 0.01 ? 4 : 2)}`;

/** What the resume offer says. */
export function describeStopped(cp: LoopCheckpoint): { text: string; note: string | null; action: string } {
  const n = cp.iterations.length;
  const final = cp.phase === "final";
  return {
    text: `This loop stopped ${final ? "before its final pass, " : ""}after round ${n} of ${cp.inputs.maxIters}. ${money(cp.spent)} spent${cp.iterations.some((i) => i.priceUnknown) ? ", part of it at a price that is not known" : ""}.`,
    note: cp.busy ? `${final ? "The final pass" : `Round ${n + 1}`} was cut off while the model was working. What that cost is not known, so it is not counted here.` : null,
    action: final ? "Resume the final pass" : `Resume from round ${n + 1}`,
  };
}
