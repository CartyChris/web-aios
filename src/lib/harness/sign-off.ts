import type { DefinitionOfDone, EvalTask } from "./types";
import type { RunSummary } from "./run-record";
import { applyHumanDecision } from "./dod";
import { taskFromFailure } from "./evals";

/* ────────────────────────────────────────────────────────────────────────────
   What a person can do with a run that did not pass: sign it off, send it
   back, or make it a test so the same mistake is caught next time.

   PURE. The clock is passed in, and nothing here saves anything.
   ──────────────────────────────────────────────────────────────────────────── */

/** Finished, with something only a person can decide. A run that stopped early
 *  has the same criteria open, but no result to put a name to. */
export const needsSignOff = (r: RunSummary): boolean => r.status === "finished" && r.pendingHuman.length > 0 && r.review !== undefined;

/** Failed, or sent back, with enough kept to build a test from. */
export const canBecomeTest = (r: RunSummary): boolean => r.review !== undefined && r.pass === false && !needsSignOff(r);

/** What a signature would cover, in the words of the definition of done. */
export function toSign(r: RunSummary): Array<{ id: string; label: string; question: string }> {
  return (r.review?.dod.criteria ?? [])
    .filter((c) => r.pendingHuman.includes(c.id))
    .map((c) => ({ id: c.id, label: c.label, question: c.check.kind === "human" ? c.check.question : c.expectation }));
}

/** Checks that already said no. A signature cannot change them. */
export function alreadyFailed(r: RunSummary): string[] {
  const failed = new Set((r.review?.verdict.outcomes ?? []).filter((o) => o.met === false && o.by !== "human").map((o) => o.criterionId));
  return (r.review?.dod.criteria ?? []).filter((c) => failed.has(c.id)).map((c) => c.label);
}

/** Who decided it, and what they wrote. */
export function signedNote(r: RunSummary): string | null {
  return r.review?.verdict.decidedBy ? (r.review.verdict.outcomes.find((o) => o.by === "human" && o.met !== null)?.observed ?? null) : null;
}

export type Decision = { approve: boolean; name: string; note: string; at: number };

export function signOff(r: RunSummary, d: Decision): { ok: true; run: RunSummary } | { ok: false; reason: string } {
  if (!needsSignOff(r) || !r.review) return { ok: false, reason: "This run is not waiting for a signature." };
  if (!d.name.trim()) return { ok: false, reason: "Write your name first. A decision needs someone who made it." };
  const note = d.note.trim().slice(0, 1000);
  if (!d.approve && !note) return { ok: false, reason: "Say what is wrong with it before you send it back." };
  let verdict = r.review.verdict;
  for (const id of verdict.pendingHuman) {
    verdict = applyHumanDecision(verdict, id, d.approve, note || "approved", d.name.trim().slice(0, 80), { dod: r.review.dod, at: d.at });
  }
  return { ok: true, run: { ...r, pass: verdict.pass, pendingHuman: verdict.pendingHuman, review: { ...r.review, verdict } } };
}

export interface TestInput {
  wrongStepIndex: number;
  whatWasWrong: string;
  expected: string;
  correctedBy: string;
  at: number;
  /** A question the right answer must not satisfy, when none can be derived. */
  antiObjective?: string;
}

export function testFromRun(r: RunSummary, c: TestInput): { ok: true; task: EvalTask } | { ok: false; reason: string } {
  if (!r.review) return { ok: false, reason: "Too little was kept about this run to replay it." };
  if (!c.whatWasWrong.trim()) return { ok: false, reason: "Say what was wrong." };
  if (!c.expected.trim()) return { ok: false, reason: "Say what the right answer must contain." };
  if (!c.correctedBy.trim()) return { ok: false, reason: "Write your name first. An unsigned correction is refused." };
  // The suite runs without a judge, so a criterion a model decides would keep
  // the new test red however good the answer is.
  const dod: DefinitionOfDone = { ...r.review.dod, criteria: r.review.dod.criteria.filter((x) => x.by === "fixed") };
  const anti = c.antiObjective?.trim();
  try {
    const task = taskFromFailure(
      { runId: r.runId, objective: r.objective, fingerprint: r.review.fingerprint, startedAt: r.startedAt, totals: { steps: r.steps }, steps: r.review.steps, flags: r.review.flags },
      { runId: r.runId, wrongStepIndex: c.wrongStepIndex, whatWasWrong: c.whatWasWrong.trim(), expected: c.expected.trim(), correctedBy: c.correctedBy.trim(), at: c.at },
      dod,
      anti ? { objective: anti, reason: `${c.correctedBy.trim()} wrote it: the corrected answer is wrong for this question.` } : undefined,
    );
    return { ok: true, task };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}
