/* What a finished Deep Work stage counts as. "Ready" feeds the next stage, so a
   half answer must not get it. PURE. */

export function stageResult(r: { text: string; finish?: string }): { status: "ready" | "blocked"; problem: string | null } {
  if (!r.text.trim()) return { status: "blocked", problem: "The model returned nothing. Run this stage again." };
  if (r.finish === "length") return { status: "blocked", problem: "The output was cut off at the model's length limit. What it wrote is kept. Run this stage again, or split it into smaller stages." };
  return { status: "ready", problem: null };
}
