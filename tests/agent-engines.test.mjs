/** Defects found by running the agent engines: each of these failed before its fix. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { runReAct } from "../.test-build/harness/loop.js";
import { DEFAULT_LOOP_CONFIG, ROUTER_DOD } from "../.test-build/harness/config.js";
import { dodValidate, evaluateDod } from "../.test-build/harness/dod.js";
import { createRegistry, builtinTools } from "../.test-build/harness/tools.js";
import { FIXTURES } from "../.test-build/harness/fixtures.js";
import { createFactStore } from "../.test-build/harness/context.js";
import { foldAttempt, newTrigger, decideFire, createDedupeLedger } from "../.test-build/harness/triggers.js";
import { floorFor, judgeSwarm, profilesForFormation, bidRequestFor, rankAgents } from "../.test-build/harness/swarm.js";
import { costPerTask } from "../.test-build/span-query.js";
import { parseJsonProtocolReply, canResumeTurn } from "../.test-build/dsh/loop.js";
import { compactionPlugin } from "../.test-build/dsh/policy.js";
import { DshContext } from "../.test-build/dsh/context.js";
import { DshLog, deriveMessages } from "../.test-build/dsh/session.js";
import { buildAgentContext } from "../.test-build/swarm-context.js";
import { planWaves, keepAgents } from "../.test-build/swarm-plan.js";
import { stageResult } from "../.test-build/stage-result.js";
import { runSystemOne } from "../.test-build/s1/run.js";
import { ACTION_Q } from "../.test-build/s1/compile.js";

test("re-opening a document moves lookup back to it", async () => {
  const reg = createRegistry();
  for (const t of builtinTools({ fixtures: FIXTURES })) reg.register(t);
  const [a, b] = FIXTURES.docs;
  const word = a.sentences[0].split(" ").find((w) => w.length > 6 && !b.sentences.join(" ").includes(w)).replace(/\W/g, "");
  const script = [`read_doc[{"id":"${a.id}"}]`, `read_doc[{"id":"${b.id}"}]`, `read_doc[{"id":"${a.id}"}]`, `lookup[{"keyword":"${word}"}]`, "finish[42]"];
  let i = 0, t = 0, id = 0;
  const dod = { id: "d", label: "d", owner: "me", passThreshold: 1, criteria: [{ id: "c", label: "c", expectation: "The answer names the figure asked for.", by: "fixed", weight: 1, required: true, check: { kind: "contains", value: "42" } }] };
  const r = await runReAct("q", DEFAULT_LOOP_CONFIG, dod, { triggerId: "t", kind: "manual", at: 0, payload: {}, dedupeKey: "reopen" }, {
    llm: async (q) => ({ text: `t${i}\nAction ${i + 1}: ${script[i++]}`, tokensIn: 0, tokensOut: 0, costUsd: 0, ms: 0, provider: "p", model: "m", spanId: q.parentSpanId }),
    tools: reg, facts: createFactStore([]), span() {}, now: () => ++t, uid: (p) => `${p}${++id}`, signal: new AbortController().signal, spend: () => 0, approve: async () => null, fingerprint: "",
  });
  assert.match(r.steps[3].observation, /^\(Result 1/);
});

test("a run's cost is its model calls, not its steps and root again; without model spans the rest counts", () => {
  const S = (o) => ({ parentId: null, kind: "app", name: "n", startedAt: 0, endedAt: 1, text: "ok", runId: "r", costUsd: 0.1, ...o });
  assert.equal(costPerTask([S({ id: "root" }), S({ id: "step", parentId: "root" }), S({ id: "m", parentId: "step", kind: "model" })]).spentUsd, 0.1);
  assert.equal(costPerTask([S({ id: "only" })]).spentUsd, 0.1);
});

test("a JSON tool call is run even when its argument, or its own wrapping, contains a code fence", () => {
  const call = JSON.stringify({ tool: "write_file", args: { path: "/README.md", content: "# Use\n```js\nrun({a:1})\n```\n" } });
  for (const reply of [call, `Writing it now:\n${call}`, "```json\n" + call + "\n```", `I use {braces} here.\n\`\`\`json\n${call.replaceAll("```", "~~~")}\n\`\`\``]) {
    const [c] = parseJsonProtocolReply(reply, "c1").toolCalls ?? [];
    assert.equal(c?.name, "write_file", reply.slice(0, 30));
    assert.match(JSON.parse(c.args).content, /run\(\{a:1\}\)/);
  }
  assert.equal(parseJsonProtocolReply("Use this:\n```js\nrun({a:1})\n```", "c1").toolCalls, undefined);
});

test("old history is summarized once a turn, not once a step, and again in the next turn", async () => {
  const log = new DshLog(() => 0);
  let calls = 0;
  const say = (type, data) => log.append(type, data);
  say("turn/start", { input: "old" }); say("user/message", { text: "old" }); say("assistant/message", { text: "old reply" }); say("turn/end", { reason: "done" });
  const ctx = new DshContext();
  ctx.plugin(compactionPlugin({ log: () => log, prune: { thresholdChars: 1e9, headChars: 1, tailChars: 1, keepRecent: 2, marker: "" }, estimate: (_s, m) => m.reduce((n, x) => n + x.content.length, 0), window: () => 1000, thresholdRatio: 0.8, summarize: async () => { calls++; return "sum"; } }));
  const step = () => ctx.run("agent/request", { ...deriveMessages(log.events), tools: [], log }, async () => ({ text: "" }));
  say("turn/start", { input: "new" }); say("user/message", { text: "N".repeat(1000) });
  for (let i = 0; i < 3; i++) await step();
  assert.equal(calls, 1);
  say("turn/end", { reason: "done" }); say("turn/start", { input: "next" }); say("user/message", { text: "N".repeat(1000) });
  await step();
  assert.equal(calls, 2);
});

test("a turn that was cut off can be resumed; one that finished or was refused cannot", () => {
  assert.deepEqual(["cancelled", "error", "interrupted", "max-steps"].map(canResumeTurn), [true, true, true, true]);
  assert.deepEqual(["done", "rejected"].map(canResumeTurn), [false, false]);
});

test("long prior work never pushes out the supervisor's notes or a declared input", () => {
  const work = (id, end) => ({ agentId: id, agentName: id, role: "r", text: "z".repeat(16000) + end });
  const c = buildAgentContext({ mode: "forked", question: "Q", supervisor: "NOTES: budget is $5k", declaredBlock: "DECLARED-DESIGN", declaredIds: ["a"], allPrior: [work("x", "OLDEST"), work("y", "NEWEST")] });
  for (const want of ["NOTES: budget", "DECLARED-DESIGN", "NEWEST", "characters of inherited context dropped"]) assert.ok(c.user.includes(want), want);
  assert.ok(c.inheritedChars < 24_200, String(c.inheritedChars));
  const full = buildAgentContext({ mode: "forked", question: "Q", supervisor: "N".repeat(900), declaredBlock: "D".repeat(900), declaredIds: ["a"], allPrior: [work("x", "")], maxInherited: 1000 });
  assert.ok(full.user.includes("D".repeat(900)) && full.user.includes("N".repeat(900)), "what a person wrote or an agent asked for stays whole");
  assert.ok(!full.user.includes("zzz"));
});

const outcomes = (...ids) => ids.map((id) => ({ agentId: id, agentName: id, status: "done", output: "A full answer here. ".repeat(30), costUsd: 0, ms: 1 }));
const judge = (ids, dod, synthesis = "") => judgeSwarm({ question: "q", formationId: "redblue", outcomes: outcomes(...ids), synthesis, startedAt: 0, endedAt: 1 }, dod, "r").verdict.pass;

test("a swarm that was not asked to reconcile is not failed for not reconciling", () => {
  assert.equal(judge(["a", "b"], floorFor("me", 2, false)), true, "synthesis off");
  assert.equal(judge(["a"], floorFor("me", 1, true)), true, "one agent has nothing to reconcile");
  assert.equal(judge(["a", "b"], floorFor("me", 2, true)), false, "asked for a synthesis and got none");
  assert.equal(judge(["a"], floorFor("me", 3, false)), false, "one answer out of three is still too few");
  for (const d of [floorFor("me", 1, false), floorFor("me", 4, true)]) assert.equal(dodValidate(d).ok, true);
});

test("bidding under a small budget still leaves a plan that can run", () => {
  const ag = [["z", "Red", []], ["y", "Blue", []], ["a", "Challenger", ["z", "y"]]].map(([id, name, dependsOn]) => ({ id, name, role: "r", dependsOn, enabled: true }));
  assert.ok(planWaves(keepAgents(ag, ["a"])).ok);
  assert.deepEqual(keepAgents(ag, ["y", "a"]).map((x) => [x.id, x.dependsOn]), [["y", []], ["a", ["y"]]]);
  assert.deepEqual(ag[2].dependsOn, ["z", "y"], "the roster on screen is not changed");
  // With nothing between them, agents are taken in the order they are listed, not by their random ids.
  const { withinBudget } = rankAgents(profilesForFormation("redblue", ag), bidRequestFor({ question: "q", formationId: "redblue", dodId: "d", maxCostUsd: 0.1, deadlineMs: 120000 }));
  assert.deepEqual(withinBudget, ["z", "y"]);
});

test("a schedule can be tested before it is due, but not when it is malformed", () => {
  const s = newTrigger({ id: "a", createdAt: 0, enabled: true, kind: "schedule", match: "every:2h", objectiveTemplate: "do it", lastFiredAt: 1000 });
  const go = (spec, ignoreDue) => decideFire({ spec, kind: "schedule", signal: "", payload: {}, now: 2000, dedupeMs: 60000, ledger: createDedupeLedger(), ignoreDue }).fire;
  assert.deepEqual([go(s, false), go(s, true), go({ ...s, match: "soon" }, true)], [false, true, false]);
});

test("the same refusal again is counted on one line, so it cannot push the rest out", () => {
  const no = (id, triggerId, at) => ({ id, triggerId, at, fired: false, reason: "no_match", detail: "Not due yet." });
  let list = [{ id: "ran", triggerId: "b", at: 0, fired: true, reason: "fired", detail: "" }];
  for (let i = 1; i <= 1000; i++) list = foldAttempt(list, no(`n${i}`, "a", i), 300);
  assert.deepEqual(list.map((a) => [a.triggerId, a.at, a.times ?? 1]), [["a", 1000, 1000], ["b", 0, 1]]);
  list = foldAttempt(list, { ...no("x", "a", 2000), reason: "disarmed" }, 300);
  list = foldAttempt(list, no("y", "a", 3000), 300);
  assert.equal(list.length, 4, "a change of reason starts a new line, so the order of events stays readable");
  for (let i = 0; i < 400; i++) list = foldAttempt(list, { ...no(`f${i}`, "a", i), fired: true }, 300);
  assert.equal(list.length, 300);
});

test("Stop ends a run that is waiting for Approve or Deny", async () => {
  const c = new AbortController();
  setTimeout(() => c.abort(), 5);
  let executed = false;
  const run = runSystemOne({
    goal: "g", now: () => 0, signal: c.signal, escalate: () => new Promise(() => {}),
    decider: { kind: "emulated", label: "", decide: async () => ({ raw: { [ACTION_Q]: { probabilities: { go: 0.1 } } } }) },
    env: { id: "e", name: "e", actions: [{ name: "go", description: "", risk: "write" }], observe: () => ({ text: "" }), execute: () => { executed = true; return { ok: true, text: "" }; } },
  });
  const r = await Promise.race([run, new Promise((ok) => setTimeout(() => ok({ status: "still waiting" }), 300))]);
  assert.deepEqual([r.status, executed], ["cancelled", false]);
});

test("the router's definition of done passes an answer and fails silence", async () => {
  assert.equal(dodValidate(ROUTER_DOD).ok, true);
  assert.ok(ROUTER_DOD.criteria.every((c) => c.by === "fixed"), "nobody is there to sign");
  const run = (answer) => ({ objective: "q", answer, steps: [], flags: [], transcript: "", totals: {}, endedAt: 1 });
  assert.equal((await evaluateDod(ROUTER_DOD, run("42"), null)).pass, true);
  assert.equal((await evaluateDod(ROUTER_DOD, run("  \n"), null)).pass, false);
});

test("a stage cut off by its length limit, or left empty, is blocked", () => {
  assert.equal(stageResult({ text: "done", finish: "stop" }).status, "ready");
  assert.equal(stageResult({ text: "done" }).status, "ready");
  assert.equal(stageResult({ text: "half a", finish: "length" }).status, "blocked");
  assert.match(stageResult({ text: "half a", finish: "length" }).problem, /cut off/);
  assert.equal(stageResult({ text: "  ", finish: "stop" }).status, "blocked");
});
