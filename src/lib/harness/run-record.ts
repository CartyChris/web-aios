import type { DefinitionOfDone, DodVerdict, EvalTask, RunFlag, RunResult, RunStatus } from "./types";

/* ────────────────────────────────────────────────────────────────────────────
   What the OS keeps about a run, and how it is read back.

   The head of every run, plus, for a run that did not pass, the few facts
   someone needs to act on it later: what it was held to, what was seen, and
   which steps it took. Without them a run that ended "waiting for a person"
   could only be read, never decided, once the window had closed.

   Loaded at startup with the store, so it imports types and nothing else. What
   is done with a record is in sign-off.ts.
   ──────────────────────────────────────────────────────────────────────────── */

export interface RunReview {
  dod: DefinitionOfDone;
  verdict: DodVerdict;
  steps: Array<{ index: number; thought: string; tool?: string }>;
  flags: RunFlag[];
  fingerprint: string;
}

export interface RunSummary {
  /** The run's id again, under the name two tabs merge a list by. */
  id: string;
  runId: string;
  objective: string;
  status: RunStatus;
  answer: string;
  pass: boolean | null;
  /** Criterion ids still waiting on a named person. */
  pendingHuman: string[];
  steps: number;
  costUsd: number;
  /** Part of `costUsd` is a stand-in for a model with no known price. */
  priceUnknown?: true;
  ms: number;
  flags: string[];
  startedAt: number;
  /** Where the full trace lives in the VFS. */
  tracePath: string;
  review?: RunReview;
}

export const RUN_CAP = 200;
/** A review is a few KB and the browser's storage is shared by every app. */
export const REVIEW_CAP = 60;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}...` : s);

export function summarise(r: RunResult, tracePath: string, dod?: DefinitionOfDone): RunSummary {
  return {
    id: r.runId,
    runId: r.runId,
    objective: r.objective,
    status: r.status,
    answer: r.answer,
    pass: r.verdict ? r.verdict.pass : null,
    pendingHuman: r.verdict?.pendingHuman ?? [],
    steps: r.totals.steps,
    costUsd: r.totals.costUsd,
    ...(r.totals.priceUnknown ? { priceUnknown: true as const } : {}),
    ms: r.totals.ms,
    flags: r.flags.map((f) => f.code),
    startedAt: r.startedAt,
    tracePath,
    ...(dod && r.verdict && !r.verdict.pass
      ? {
        review: {
          dod,
          verdict: { ...r.verdict, reason: clip(r.verdict.reason, 1200), outcomes: r.verdict.outcomes.map((o) => ({ ...o, observed: clip(o.observed, 400) })) },
          steps: r.steps.map((s) => ({ index: s.index, thought: clip(s.thought, 160), ...(s.tool ? { tool: s.tool.tool } : {}) })),
          flags: r.flags.slice(0, 40).map((f) => ({ ...f, detail: clip(f.detail, 200) })),
          fingerprint: r.fingerprint,
        },
      }
      : {}),
  };
}

/** Newest first. Both caps apply here, so no writer can forget one. */
export function addRun(runs: RunSummary[], r: RunSummary): RunSummary[] {
  let reviews = 0;
  return [r, ...runs.filter((x) => x.runId !== r.runId)].slice(0, RUN_CAP).map((x) => {
    if (!x.review || ++reviews <= REVIEW_CAP) return x;
    const { review: _old, ...head } = x;
    void _old;
    return head;
  });
}

/* ── reading it back ─────────────────────────────────────────────────────────
   Saved data can come from an older version, a backup or a hand edit, and one
   criterion without its fields throws inside the suite and in the window. */

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const has = (o: Obj, type: "string" | "number" | "boolean", ...keys: string[]) => keys.every((k) => typeof o[k] === type && (type !== "number" || Number.isFinite(o[k])));
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);

const CHECK_FIELDS: Record<string, { text?: string[]; num?: string[] }> = {
  contains: { text: ["value"] }, not_contains: { text: ["value"] }, regex: { text: ["pattern"] },
  number_within: { num: ["expected", "tolerance"] },
  tool_called: { text: ["tool"] }, tool_not_called: { text: ["tool"] }, tool_value_equals: { text: ["tool", "path"] },
  artifact_exists: { text: ["path"] }, max_steps: { num: ["value"] }, max_cost_usd: { num: ["value"] },
  no_flag: { text: ["code"] }, stable_across_repeats: { text: ["field"] },
  judge: { text: ["question"] }, human: { text: ["question"] },
};
const isBy = (v: unknown) => v === "fixed" || v === "model" || v === "human";

function isCriterion(c: unknown): boolean {
  if (!isObj(c) || !isObj(c.check) || !isBy(c.by)) return false;
  if (!has(c, "string", "id", "label", "expectation") || !has(c, "number", "weight") || !has(c, "boolean", "required")) return false;
  const kind = String(c.check.kind);
  const need = Object.prototype.hasOwnProperty.call(CHECK_FIELDS, kind) ? CHECK_FIELDS[kind] : undefined;
  return need !== undefined && has(c.check, "string", ...(need.text ?? [])) && has(c.check, "number", ...(need.num ?? []));
}

export function isDod(d: unknown): d is DefinitionOfDone {
  return isObj(d) && has(d, "string", "id", "label", "owner") && has(d, "number", "passThreshold") && Array.isArray(d.criteria) && d.criteria.every(isCriterion);
}

export function isTask(t: unknown): t is EvalTask {
  return isObj(t) && has(t, "string", "id", "title", "category", "objective") && isDod(t.dod) && isObj(t.anti) && has(t.anti, "string", "objective", "reason");
}

function isReview(r: unknown): r is RunReview {
  if (!isObj(r) || !isDod(r.dod) || !isObj(r.verdict) || typeof r.fingerprint !== "string") return false;
  const v = r.verdict;
  return has(v, "boolean", "pass") && has(v, "string", "dodId", "reason") && has(v, "number", "score", "decidedAt")
    && Array.isArray(v.pendingHuman) && v.pendingHuman.every((x) => typeof x === "string")
    && (v.decidedBy === null || typeof v.decidedBy === "string")
    && Array.isArray(v.outcomes) && v.outcomes.every((o) => isObj(o) && has(o, "string", "criterionId", "observed") && isBy(o.by) && (o.met === null || typeof o.met === "boolean"))
    && Array.isArray(r.steps) && r.steps.every((s) => isObj(s) && has(s, "number", "index") && has(s, "string", "thought") && (s.tool === undefined || typeof s.tool === "string"))
    && Array.isArray(r.flags) && r.flags.every((f) => isObj(f) && has(f, "string", "code", "detail") && has(f, "number", "stepIndex"));
}

function readRun(v: unknown): RunSummary | null {
  if (!isObj(v) || !has(v, "string", "runId", "objective", "status")) return null;
  const num = (k: string) => (has(v, "number", k) ? (v[k] as number) : 0);
  const review = isReview(v.review) ? v.review : undefined;
  return {
    id: v.runId as string, runId: v.runId as string, objective: v.objective as string, status: v.status as RunStatus,
    answer: typeof v.answer === "string" ? v.answer : "",
    // A review says what was decided, so the two can never disagree.
    pass: review ? review.verdict.pass : typeof v.pass === "boolean" ? v.pass : null,
    pendingHuman: review ? review.verdict.pendingHuman : strings(v.pendingHuman),
    steps: num("steps"), costUsd: num("costUsd"), ...(v.priceUnknown === true ? { priceUnknown: true as const } : {}), ms: num("ms"), flags: strings(v.flags), startedAt: num("startedAt"),
    tracePath: typeof v.tracePath === "string" ? v.tracePath : "",
    ...(review ? { review } : {}),
  };
}

export function readSaved(raw: unknown): { runs: RunSummary[]; dods: DefinitionOfDone[] | null; tasks: EvalTask[] } {
  const p = isObj(raw) ? raw : {};
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  return {
    runs: list(p.runs).map(readRun).filter((r) => r !== null).slice(0, RUN_CAP),
    dods: Array.isArray(p.dods) ? p.dods.filter(isDod) : null,
    tasks: list(p.tasks).filter(isTask),
  };
}
