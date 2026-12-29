/* Which memories a question gets to see. PURE.

   The model can only read so much, so the vault sends what bears on the question first, not
   whatever was written last. */

export interface Recallable { text: string; kind: string; tags: string[]; ts: number; pinned?: boolean }

const COMMON = new Set("a an and are as at be been but by can did do does for from had has have how i if in is it its me my not of on or our so that the their them then there these they this to was we were what when where which who why will with would you your about any tell".split(" "));
const words = (s: string) => [...new Set((s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !COMMON.has(w)))];
/** Same word, give or take an ending: "trains" and "training" both meet "train". */
const meets = (a: string, b: string) => a === b || (a.length > 3 && b.startsWith(a)) || (b.length > 3 && a.startsWith(b));

/** The most relevant memories that fit in `budget` characters, best first. */
export function relevant<T extends Recallable>(memories: readonly T[], question: string, now: number, budget = 24_000): T[] {
  const asked = words(question), held = memories.map((m) => words(`${m.text} ${m.tags.join(" ")}`));
  // A word that half the vault uses says little about which entry is meant.
  const weight = asked.map((a) => Math.log(1 + memories.length / (1 + held.filter((h) => h.some((w) => meets(a, w))).length)));
  const total = weight.reduce((a, b) => a + b, 0) || 1;
  const ranked = memories.map((m, i) => {
    const overlap = asked.reduce((sum, a, k) => sum + (held[i].some((w) => meets(a, w)) ? weight[k] : 0), 0) / total;
    const fresh = 1 / (1 + Math.max(0, now - m.ts) / (30 * 86_400_000));
    return { m, score: overlap * 4 + (m.pinned ? 0.6 : 0) + (m.kind === "reflection" ? 0.3 : 0) + fresh * 0.5 };
  }).sort((a, b) => b.score - a.score || b.m.ts - a.m.ts);
  const out: T[] = [];
  let left = budget;
  for (const { m } of ranked) {
    const size = m.text.length + 20;
    // A single entry longer than everything allowed is cut, not left out: it is the best answer there is.
    if (!out.length && size > left) return [{ ...m, text: m.text.slice(0, budget) }];
    if (size <= left) { out.push(m); left -= size; }
  }
  return out;
}
