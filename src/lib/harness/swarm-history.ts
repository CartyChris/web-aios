import type { AgentHistory } from "./types";
import type { SwarmOutcome } from "./swarm";
import { BID_PRIORS } from "./config";
import { updateHistory } from "./bid";

/* ────────────────────────────────────────────────────────────────────────────
   How each agent did in past swarms, which is what bidding ranks on.

   An agent is its brief plus the model it ran on. Its name can be anything and
   its id is new each time a formation is loaded, so neither says who it was.

   PURE. The store is kernel/swarm-history.ts.
   ──────────────────────────────────────────────────────────────────────────── */

export const SWARM_HISTORY_CAP = 300;

export interface SwarmPast {
  id: string;
  agent: string;
  skills: string[];
  /** It answered, in a swarm that met its definition of done. */
  pass: boolean;
  /** null when it failed before anyone could say what it cost. */
  costUsd: number | null;
  ms: number | null;
  at: number;
}

export function agentKey(role: string, provider: string, model: string): string {
  return `${provider}/${model} ${role.trim().replace(/\s+/g, " ").toLowerCase().slice(0, 400)}`;
}

/** One entry for each agent that ran. One that was skipped showed nothing. */
export function pastFrom(
  outcomes: SwarmOutcome[],
  o: { swarmId: string; swarmPassed: boolean; skills: string[]; at: number; agentOf: (agentId: string) => string | undefined },
): SwarmPast[] {
  return outcomes.flatMap((x) => {
    const agent = o.agentOf(x.agentId);
    if (!agent || (x.status !== "done" && x.status !== "error")) return [];
    const answered = x.status === "done";
    return [{
      id: `${o.swarmId}:${x.agentId}`, agent, skills: o.skills, at: o.at,
      pass: answered && x.output.trim() !== "" && o.swarmPassed,
      costUsd: answered ? x.costUsd : null,
      ms: answered ? x.ms : null,
    }];
  });
}

/** Newest first, and only the newest are kept. */
export const addPast = (list: SwarmPast[], more: SwarmPast[]): SwarmPast[] => [...more, ...list].slice(0, SWARM_HISTORY_CAP);

export function readPast(raw: unknown): SwarmPast[] {
  const amount = (v: unknown) => v === null || (typeof v === "number" && Number.isFinite(v) && v >= 0);
  return (Array.isArray(raw) ? raw : []).filter((p): p is SwarmPast =>
    typeof p === "object" && p !== null && typeof p.id === "string" && typeof p.agent === "string" && typeof p.pass === "boolean"
    && Array.isArray(p.skills) && p.skills.every((s: unknown) => typeof s === "string")
    && amount(p.costUsd) && amount(p.ms) && Number.isFinite(p.at)).slice(0, SWARM_HISTORY_CAP);
}

/** undefined when it never ran, so the auction uses its priors and says so.
 *
 *  A failed call has no known cost. Counting it as free would make an agent
 *  that always fails the best value on the list, so it is charged what the
 *  agent's answers cost, or the default guess when it has never answered. */
export function historyFrom(list: SwarmPast[], agent: string): AgentHistory | undefined {
  const mine = list.filter((p) => p.agent === agent);
  if (!mine.length) return undefined;
  const mean = (of: "costUsd" | "ms", none: number) => {
    const known = mine.map((p) => p[of]).filter((v) => v !== null);
    return known.length ? known.reduce((a, b) => a + b, 0) / known.length : none;
  };
  const cost = mean("costUsd", BID_PRIORS.defaultCostUsd), ms = mean("ms", BID_PRIORS.defaultMs);
  return mine.reduce<AgentHistory>(
    (h, p) => updateHistory(h, p, { costUsd: p.costUsd ?? cost, ms: p.ms ?? ms }, p.skills),
    { runs: 0, passes: 0, meanCostUsd: 0, meanMs: 0, bySkill: {} },
  );
}

export function historyLine(h: AgentHistory | undefined): string {
  return h ? `passed ${h.passes} of ${h.runs}, about $${h.meanCostUsd.toFixed(4)} a run` : "no history yet";
}
