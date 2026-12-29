/** The Agent Loop itself (src/lib/agent-loop.ts), run against a scripted fake model. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSrc, stub } from "./load-src.mjs";

const { runAgentLoop } = await import(buildSrc("src/lib/agent-loop.ts", "agent-loop-test.mjs", {
  "./useAI": stub("export const ask = (o) => globalThis.__ask(o);"),
  "./providers": stub('export const pickJudgeModel = () => ({ model: "judge", shared: false });'),
  "@/kernel/settings": stub('export const useSettings = { getState: () => ({ ai: { provider: "p", model: "m", maxTokens: 1000, budgetUsd: 0, spentUsd: 0 } }) };'),
}));

const roleOf = (o) => (o.system.startsWith("You plan") ? "plan" : o.system.startsWith("Carry out") ? "act" : o.system.startsWith("You verify") ? "judge" : "final");
const ART = "index.html\n```html\n<h1>UNIQUE_ARTIFACT</h1>\n```";
const PASS = '{"pass":true,"reason":"ok"}', FAIL = '{"pass":false,"reason":"not yet"}';

/** `answer(role, callNumber, options)` gives the text, or throws. Returns the log of calls. */
function model(answer, costUsd = 0.01) {
  const calls = [];
  globalThis.__ask = async (o) => {
    const role = roleOf(o);
    calls.push({ role, prompt: o.messages[0].content });
    return { text: await answer(role, calls.length, o), costUsd, ms: 1 };
  };
  return calls;
}
const roles = (calls) => calls.map((c) => c.role).join(" ");

test("round 2 is shown round 1's result, so 'improve on it' has something to improve", async () => {
  const calls = model((r) => (r === "act" ? ART : r === "judge" ? PASS : "step"));
  await runAgentLoop({ objective: "game", maxIters: 2, stopOnPass: false });
  const acts = calls.filter((c) => c.role === "act");
  assert.doesNotMatch(acts[0].prompt, /UNIQUE_ARTIFACT/);
  assert.match(acts[1].prompt, /UNIQUE_ARTIFACT/);
});

test('only a real true passes: "false", "true" and 1 are not a verdict', async () => {
  for (const pass of ['"false"', '"true"', "1"]) {
    model((r) => (r === "judge" ? `{"pass":${pass},"reason":"half is missing"}` : "work"));
    const r = await runAgentLoop({ objective: "x", maxIters: 1 });
    assert.equal(r.final.source, "best-attempt", pass);
  }
});

test("a provider error in round 2 ends the run with round 1's result and the reason", async () => {
  const calls = model((r, n) => { if (n > 3) throw new Error("HTTP 429 rate limited"); return r === "judge" ? FAIL : "round one work"; });
  const r = await runAgentLoop({ objective: "x", maxIters: 3, judge: { model: "j", finalPass: true } });
  assert.deepEqual([r.stopped, r.error, r.final.source, r.final.text], ["error", "HTTP 429 rate limited", "best-attempt", "round one work"]);
  assert.equal(roles(calls), "plan act judge plan", "no final pass is sent to a provider that just failed");
});

test("an error after only empty rounds is reported as the reason, and one in round 1 still throws", async () => {
  model((r, n) => { if (n > 2) throw new Error("HTTP 500"); return r === "act" ? "" : "step"; });
  const r = await runAgentLoop({ objective: "x", maxIters: 3 });
  assert.equal(r.final.source, "fallback");
  assert.match(r.final.text, /HTTP 500/);
  model(() => { throw new Error("bad key"); });
  await assert.rejects(runAgentLoop({ objective: "x", maxIters: 3 }), /bad key/);
});

/* ── Carrying on a run that was cut off ──────────────────────────────────── */

const abort = () => { const e = new Error("stopped"); e.name = "AbortError"; return e; };
/** Run until call number `at`, which is cut off; returns the last checkpoint. */
async function cutOff(opts, answer, at, costUsd) {
  let saved = null;
  const ctrl = new AbortController();
  const calls = model((r, n, o) => { if (n === at) { ctrl.abort(); throw abort(); } return answer(r, n, o); }, costUsd);
  const result = await runAgentLoop({ ...opts, signal: ctrl.signal, onEvent: (e) => { if (e.type === "checkpoint") saved = JSON.parse(JSON.stringify(e)); } });
  return { saved, result, calls };
}
const failing = (r, n) => (r === "judge" ? FAIL : r === "act" ? `work from call ${n}` : `text ${n}`);

test("stopped in round 3, resumed: only round 3 is run again, knowing what rounds 1 and 2 taught", async () => {
  const opts = { objective: "x", maxIters: 4, judge: { model: "j", plansFirst: true, finalPass: true } };
  const { saved, result } = await cutOff(opts, failing, 8);
  assert.equal(result.stopped, "aborted");
  assert.deepEqual([saved.iterations.length, saved.phase], [2, "round"]);
  assert.ok(Math.abs(saved.spent - 0.06) < 1e-9);

  const seen = [];
  const calls = model(failing);
  const r = await runAgentLoop({ ...opts, resume: saved, onEvent: (e) => { if (e.type === "iteration") seen.push(e.iteration.n); } });
  assert.equal(roles(calls), "plan act judge plan act judge final");
  assert.deepEqual(seen, [3, 4]);
  assert.match(calls[0].prompt, /Iteration 1 failed[\s\S]*Iteration 2 failed/);
  assert.match(calls[1].prompt, /work from call/);
  assert.deepEqual([r.iterations.map((i) => i.n), r.stopped, r.final.source], [[1, 2, 3, 4], "iterations", "final-pass"]);
  assert.ok(Math.abs(r.costUsd - 0.13) < 1e-9, "the first two rounds' cost is in the total");
});

test("a checkpoint from a crashed final pass runs the final pass and nothing else", async () => {
  for (const [stopOnPass, answer, at, stopped, rounds] of [[false, failing, 7, "iterations", 2], [true, (r) => (r === "judge" ? PASS : "good"), 4, "converged", 1]]) {
    const opts = { objective: "x", maxIters: 2, stopOnPass, judge: { model: "j", finalPass: true } };
    const { saved } = await cutOff(opts, answer, at);
    assert.deepEqual([saved.phase, saved.iterations.length], ["final", rounds]);
    const calls = model(() => "the deliverable");
    const r = await runAgentLoop({ ...opts, resume: saved });
    assert.equal(roles(calls), "final");
    assert.deepEqual([r.stopped, r.final.text], [stopped, "the deliverable"]);
  }
});

test("the price cap counts what was spent before the resume", async () => {
  const opts = { objective: "x", maxIters: 8, priceCapUsd: 1 };
  const { saved } = await cutOff(opts, failing, 7, 0.1); // two rounds, $0.30 each
  // The cut-off round had paid for part of its work: $0.75 in all, and a round costs about $0.30.
  const none = model(failing, 0.1);
  const r = await runAgentLoop({ ...opts, resume: { ...saved, spent: 0.75 } });
  assert.deepEqual([roles(none), r.stopped, r.costUsd], ["", "price-cap", 0.75]);
  const one = model(failing, 0.1);
  const r2 = await runAgentLoop({ ...opts, resume: saved });
  assert.deepEqual([roles(one), r2.stopped], ["plan act judge", "price-cap"]);
  assert.ok(r2.costUsd <= 1);
});

test("a round whose output was not kept is not reported to the final pass as empty", async () => {
  const its = [1, 2].map((n) => ({ n, plan: "p", action: n === 1 ? "" : "work", verdict: { pass: false, reason: "no" }, learning: "l", ms: 1, costUsd: 0.01, ...(n === 1 ? { dropped: true } : {}) }));
  const calls = model(() => "done");
  await runAgentLoop({ objective: "x", maxIters: 2, judge: { model: "j", finalPass: true }, resume: { iterations: its, spent: 0.02, phase: "final" } });
  assert.match(calls[0].prompt, /Attempt 1\nPlan: p\nVerifier: no\nResult: \(not kept\)/);
});

test("a round with a model of no known price says so, and so does the total", async () => {
  const saw = [], flags = (r) => r.iterations.map((i) => i.priceUnknown === true);
  model((r) => (r === "act" ? ART : r === "judge" ? FAIL : "step"));
  const known = await runAgentLoop({ objective: "x", maxIters: 1 });
  assert.deepEqual([known.priceUnknown === true, flags(known)], [false, [false]]);
  const ask = globalThis.__ask;
  let n = 0;
  globalThis.__ask = async (o) => ({ ...await ask(o), priceKnown: ++n > 3 }); // the first round only
  const r = await runAgentLoop({ objective: "x", maxIters: 2, onEvent: (e) => { if (e.type === "cost") saw.push(e.priceUnknown); } });
  assert.deepEqual([r.priceUnknown, flags(r), new Set(saw)], [true, [true, false], new Set([true])]);
  const on = await runAgentLoop({ objective: "x", maxIters: 3, resume: { iterations: r.iterations, spent: r.costUsd, phase: "round" } });
  assert.equal(on.priceUnknown, true, "also after it is carried on");
});
