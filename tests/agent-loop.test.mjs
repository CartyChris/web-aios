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
