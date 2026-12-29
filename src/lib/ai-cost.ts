/* What a model call cost, and how sure we are. Pure.

   Two rules decide everything here. A price is never made up: it comes from the provider's live
   listing, then from the built-in table, and otherwise the call is "price unknown", which the
   budget counts at a cautious rate so that an unlisted model cannot spend past the cap unseen.
   And a call that was stopped or broke off is still charged for what it used, because the
   provider charges for it too. */
import { PRICE_PER_MTOK, estimateTokens, getProvider } from "./providers";

export interface TokenUsage { inputTokens: number; outputTokens: number }

/** USD per million tokens. "local" runs on the person's own machine or plan and costs nothing. */
export interface Price { in: number; out: number; source: "local" | "live" | "table" | "unknown" }

/** What the budget counts for a model with no known price. Above most of the models that lack
 *  one, so the meter errs high. */
export const CAUTIOUS_PRICE = { in: 3, out: 15 } as const;

const isPrice = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;

export function priceFor(providerId: string, model: string, listed?: { inUsd?: unknown; outUsd?: unknown } | null): Price {
  if (getProvider(providerId)?.local) return { in: 0, out: 0, source: "local" };
  // A router entry is listed at a negative price, meaning "it depends": that is not a price.
  if (isPrice(listed?.inUsd) && isPrice(listed?.outUsd)) return { in: listed.inUsd, out: listed.outUsd, source: "live" };
  if (model !== "default" && Object.prototype.hasOwnProperty.call(PRICE_PER_MTOK, model)) return { ...PRICE_PER_MTOK[model], source: "table" };
  return { ...CAUTIOUS_PRICE, source: "unknown" };
}

export const costOf = (p: { in: number; out: number }, inTok: number, outTok: number): number => (inTok / 1e6) * p.in + (outTok / 1e6) * p.out;

/** Usage arrives in pieces: Anthropic sends the input count first and the output count last. */
export const mergeUsage = (a: TokenUsage, b: TokenUsage): TokenUsage => ({
  inputTokens: b.inputTokens || a.inputTokens,
  outputTokens: b.outputTokens || a.outputTokens,
});

export interface Charge {
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  /** The provider sent no final count, so tokens were worked out from the length of the text. */
  estimated: boolean;
  /** False when the cost is the cautious stand-in and not a known price. */
  priceKnown: boolean;
}

export function chargeFor(c: {
  price: Price;
  /** Everything sent, and everything that came back (thinking and tool calls included). */
  sent: string;
  received: string;
  usage: TokenUsage;
  outcome: "done" | "stopped" | "failed";
}): Charge {
  const priceKnown = c.price.source !== "unknown";
  // Refused before a word came back: no tokens were used.
  if (c.outcome === "failed" && !c.received && !c.usage.inputTokens && !c.usage.outputTokens) {
    return { tokensIn: 0, tokensOut: 0, costUsd: 0, estimated: false, priceKnown };
  }
  const guess = estimateTokens(c.received);
  const tokensIn = c.usage.inputTokens || estimateTokens(c.sent);
  // A count seen before the end is only a count so far.
  const tokensOut = c.outcome === "done" ? c.usage.outputTokens || guess : Math.max(c.usage.outputTokens, guess);
  return {
    tokensIn, tokensOut, costUsd: costOf(c.price, tokensIn, tokensOut), priceKnown,
    estimated: c.outcome !== "done" || !c.usage.inputTokens || !c.usage.outputTokens,
  };
}

/** Add to the total as it is NOW. Calls run side by side, so a total read when a call began is
 *  stale by the time it ends. */
export const addSpend = (spentNow: number, costUsd: number): number => +((isPrice(spentNow) ? spentNow : 0) + costUsd).toFixed(6);

/* ── Spend on models with no known price ─────────────────────────────────── */

/** The unpriced part of the running total. The counter is reset in Settings by setting the total
 *  to 0, so a total of 0 before this call means the old amount no longer belongs to it. */
export const addUnpriced = (unpriced: number, spentBefore: number, costUsd: number): number =>
  addSpend(spentBefore > 0 ? Math.min(unpriced, spentBefore) : 0, costUsd);

const usd = (n: number) => `$${n.toFixed(n > 0 && n < 0.01 ? 4 : 2)}`;

/** The line shown wherever the total is shown, or null when every price was known. */
export function unpricedNote(unpriced: number, spent: number): string | null {
  const n = Math.min(unpriced, spent);
  return isPrice(n) && n > 0 ? `About ${usd(n)} of this is for models with no known price, counted at $${CAUTIOUS_PRICE.in} in and $${CAUTIOUS_PRICE.out} out per million tokens.` : null;
}

/** One call's cost in words. */
export function costLabel(c: { costUsd: number; priceKnown?: boolean }): string {
  if (c.priceKnown === false) return `price unknown, counted as ~$${c.costUsd.toFixed(4)}`;
  return c.costUsd > 0 ? `~$${c.costUsd.toFixed(4)}` : "no cost";
}

/* ── Several models at once ──────────────────────────────────────────────── */

/** Whether a set of calls fits what is left of the budget even if every answer runs to its full
 *  length. Asked before any is sent: once they run side by side, none can see the others' cost. */
export function fitsBudget(o: { prices: Price[]; sent: string; maxTokens: number; spentUsd: number; budgetUsd: number }): { ok: boolean; worstUsd: number; leftUsd: number } {
  const worstUsd = o.prices.reduce((sum, p) => sum + costOf(p, estimateTokens(o.sent), o.maxTokens), 0);
  const leftUsd = o.budgetUsd > 0 ? Math.max(0, o.budgetUsd - o.spentUsd) : Infinity;
  return { ok: worstUsd <= leftUsd, worstUsd, leftUsd };
}

/** What sending this text costs by itself, when that is already more than what is left, or null when
 *  it may go out. The answer is not counted: its length is not known. A local model is never refused. */
export function overBudget(o: { price: Price; sent: string; spentUsd: number; budgetUsd: number }): { costUsd: number; leftUsd: number } | null {
  if (o.price.source === "local" || !(o.budgetUsd > 0)) return null;
  const costUsd = costOf(o.price, estimateTokens(o.sent), 0), leftUsd = Math.max(0, o.budgetUsd - o.spentUsd);
  return costUsd > leftUsd ? { costUsd, leftUsd } : null;
}
