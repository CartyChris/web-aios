/* What an app's icon says about its work: something waits for the person, or something is going on. PURE. */

export interface Badge { needs: number; busy: boolean }

export function badges(jobs: ReadonlyArray<{ status: string; kind: string; target?: { appId?: string } }>): Map<string, Badge> {
  const out = new Map<string, Badge>();
  for (const j of jobs) {
    const id = j.target?.appId;
    if (!id || (j.status !== "blocked" && j.status !== "running") || j.kind === "load") continue;
    const b = out.get(id) ?? { needs: 0, busy: false };
    out.set(id, j.status === "blocked" ? { ...b, needs: b.needs + 1 } : { ...b, busy: true });
  }
  return out;
}
