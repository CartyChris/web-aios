/* What a call costs, and what the budget records when calls overlap, stop or fail. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { priceFor, chargeFor, mergeUsage, addSpend, addUnpriced, unpricedNote, costLabel, fitsBudget, CAUTIOUS_PRICE } from "../.test-build/ai-cost.js";

const sol = priceFor("openai", "gpt-6-sol");
const none = { inputTokens: 0, outputTokens: 0 };

test("the live price wins, then the table, and nothing is made up after that", () => {
  assert.deepEqual(priceFor("openrouter", "openai/gpt-6-sol", { inUsd: 7, outUsd: 8 }), { in: 7, out: 8, source: "live" });
  assert.deepEqual(priceFor("openrouter", "openai/gpt-6-sol", {}), { in: 2, out: 10, source: "table" });
  for (const id of ["grok-3", "default", "constructor", ""]) assert.equal(priceFor("xai", id).source, "unknown", id);
  assert.equal(priceFor("xai", "grok-3").out, CAUTIOUS_PRICE.out);
});

test("a listed free model is free; 'it depends' (a negative price) and junk are not prices", () => {
  assert.deepEqual(priceFor("openrouter", "x:free", { inUsd: 0, outUsd: 0 }), { in: 0, out: 0, source: "live" });
  for (const bad of [{ inUsd: -1e6, outUsd: -1e6 }, { inUsd: "2", outUsd: "3" }, { inUsd: 2 }, { inUsd: NaN, outUsd: 1 }]) assert.equal(priceFor("openrouter", "x", bad).source, "unknown");
});

test("models on this computer cost nothing, whatever their name", () => {
  for (const p of ["ollama", "lmstudio", "gguf", "browser", "bridge"]) assert.deepEqual(priceFor(p, "gpt-6-sol", { inUsd: 5, outUsd: 5 }), { in: 0, out: 0, source: "local" });
});

test("live prices give exact dollars", () => {
  const price = priceFor("openrouter", "a/b", { inUsd: 2.5, outUsd: 12 });
  const c = chargeFor({ price, sent: "", received: "x", usage: { inputTokens: 200_000, outputTokens: 50_000 }, outcome: "done" });
  assert.deepEqual(c, { tokensIn: 200_000, tokensOut: 50_000, costUsd: 1.1, estimated: false, priceKnown: true });
});

test("a stopped call is charged what is known so far, as an estimate", () => {
  const c = chargeFor({ price: sol, sent: "q".repeat(400), received: "w".repeat(4000), usage: none, outcome: "stopped" });
  assert.deepEqual([c.tokensIn, c.tokensOut, c.estimated], [100, 1000, true]);
  // Anthropic reports 1 output token at the start; that is not the count at the stop.
  const a = chargeFor({ price: sol, sent: "q", received: "w".repeat(4000), usage: { inputTokens: 52_000, outputTokens: 1 }, outcome: "stopped" });
  assert.deepEqual([a.tokensIn, a.tokensOut], [52_000, 1000]);
});

test("a call that broke off is charged; one refused before a word is not", () => {
  assert.ok(chargeFor({ price: sol, sent: "q".repeat(400), received: "half an answer", usage: none, outcome: "failed" }).costUsd > 0);
  assert.equal(chargeFor({ price: sol, sent: "q".repeat(400), received: "", usage: none, outcome: "failed" }).costUsd, 0);
});

test("usage that arrives in two pieces is put together", () => {
  assert.deepEqual(mergeUsage({ inputTokens: 52_000, outputTokens: 1 }, { inputTokens: 0, outputTokens: 9 }), { inputTokens: 52_000, outputTokens: 9 });
});

test("the total survives a damaged value, and the unpriced part follows a reset", () => {
  assert.equal(addSpend(0.3, 0.3), 0.6);
  assert.equal(addSpend(NaN, 0.3), 0.3);
  assert.equal(addUnpriced(5, 0, 0.25), 0.25, "the counter was reset, so the old 5 is gone");
  assert.equal(addUnpriced(5, 8, 0.25), 5.25);
  assert.equal(unpricedNote(5, 0), null);
  assert.equal(unpricedNote(0, 3), null);
  assert.match(unpricedNote(0.5, 3), /^About \$0\.50 of this is for models with no known price/);
});

test("a cost with no known price says so", () => {
  assert.equal(costLabel({ costUsd: 0.01, priceKnown: false }), "price unknown, counted as ~$0.0100");
  assert.equal(costLabel({ costUsd: 0.01 }), "~$0.0100");
  assert.equal(costLabel({ costUsd: 0 }), "no cost");
  assert.equal(costLabel({ costUsd: 0, priceKnown: false }), "no cost", "refused before a word came back: nothing was used at any price");
});

test("several models at once must fit the budget together, at full length", () => {
  const ask = (n, extra) => fitsBudget({ prices: Array(n).fill(sol), sent: "", maxTokens: 10_000, spentUsd: 9.7, budgetUsd: 10, ...extra });
  assert.equal(ask(2).ok, true);          // 2 x $0.10 of $0.30
  assert.equal(ask(4).ok, false);         // each fits alone, together they do not
  assert.equal(ask(4, { budgetUsd: 0 }).ok, true, "no cap set");
  assert.equal(fitsBudget({ prices: [priceFor("ollama", "x")], sent: "q", maxTokens: 1e6, spentUsd: 12, budgetUsd: 10 }).ok, true, "a local model fits an empty budget");
});
