/** Signing a run, turning a failed one into a golden task, and what bidding knows about an agent. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { addRun, readSaved, summarise, RUN_CAP, REVIEW_CAP } from "../.test-build/harness/run-record.js";
import { alreadyFailed, canBecomeTest, needsSignOff, signedNote, signOff, testFromRun, toSign } from "../.test-build/harness/sign-off.js";
import { DOD_EXPLORATORY } from "../.test-build/harness/config.js";
import { evaluateDod } from "../.test-build/harness/dod.js";
import { runSuite, suiteToMarkdown } from "../.test-build/harness/evals.js";
import { SEED_TASKS } from "../.test-build/harness/tasks.js";
import { addPast, agentKey, historyFrom, historyLine, pastFrom, readPast, SWARM_HISTORY_CAP } from "../.test-build/harness/swarm-history.js";
import { bidRequestFor, profilesForFormation, rankAgents, skillsFor } from "../.test-build/harness/swarm.js";

const reload = (runs, tasks = []) => readSaved(JSON.parse(JSON.stringify({ runs, dods: [DOD_EXPLORATORY], tasks })));
const step = (index, tool) => ({ index, thought: `thought ${index}`, action: null, observation: "", outcome: "acted", ...(tool ? { tool: { tool, result: { status: "ok" } } } : {}) });
async function finished(over = {}, dod = DOD_EXPLORATORY) {
  const run = { runId: "r1", objective: "What was ARR in 2026Q1?", status: "finished", answer: "About 4 million", steps: [step(1, "search_docs"), step(2)], transcript: "", spans: [], flags: [], totals: { steps: 2, costUsd: 0.01, ms: 5 }, startedAt: 7, endedAt: 9, fingerprint: "fp", ...over };
  run.verdict = await evaluateDod(dod, run, null);
  return summarise(run, "/harness/runs/r1.md", dod);
}
const by = (o) => ({ approve: true, name: "Chris", note: "", at: 100, ...o });
const lengthCheck = { ...DOD_EXPLORATORY, id: "both", criteria: [...DOD_EXPLORATORY.criteria, { id: "fig", label: "Names the figure", expectation: "The answer has the exact figure in it.", by: "fixed", weight: 1, required: true, check: { kind: "contains", value: "4182000" } }] };

test("a finished run waits for a person; signing it passes it, and a reload keeps that", async () => {
  const run = await finished();
  assert.equal(needsSignOff(run), true);
  assert.equal(canBecomeTest(run), false, "not failed yet");
  assert.deepEqual(toSign(run).map((c) => c.question), ["Did this achieve the objective?"]);
  const r = signOff(reload([run]).runs[0], by());
  assert.ok(r.ok);
  const [back] = reload(addRun([], r.run)).runs;
  assert.deepEqual([back.pass, back.pendingHuman, needsSignOff(back), signedNote(back), back.review.verdict.decidedAt], [true, [], false, "Chris: approved", 100]);
  assert.equal(signOff(back, by()).ok, false, "signed once");
});

test("a signature needs a name, and sending back needs a reason; a run that stopped early has nothing to sign", async () => {
  const run = await finished();
  assert.equal(signOff(run, by({ name: "  " })).ok, false);
  assert.equal(signOff(run, by({ approve: false })).ok, false);
  const back = signOff(run, by({ approve: false, note: "It guessed" })).run;
  assert.deepEqual([back.pass, needsSignOff(back), canBecomeTest(back), signedNote(back)], [false, false, true, "Chris: It guessed"]);
  assert.equal(needsSignOff(await finished({ status: "aborted", answer: "" })), false);
});

test("approving cannot overrule a check that failed", async () => {
  const run = await finished({}, lengthCheck);
  assert.deepEqual(alreadyFailed(run), ["Names the figure"]);
  const r = signOff(run, by());
  assert.deepEqual([r.ok, r.run.pass, canBecomeTest(r.run)], [true, false, true]);
});

const correction = (o) => ({ wrongStepIndex: 2, whatWasWrong: "It guessed the figure", expected: "4,182,000", correctedBy: "Chris", at: 100, ...o });

test("a sent-back run becomes a golden task that survives a reload and tells right from wrong in the suite", async () => {
  const sent = signOff(await finished(), by({ approve: false, note: "It guessed" })).run;
  const made = testFromRun(reload([sent]).runs[0], correction());
  assert.ok(made.ok, made.reason);
  const { tasks } = reload([], [made.task]);
  assert.deepEqual([tasks.length, tasks[0].sourceRunId, tasks[0].dod.criteria.some((c) => c.by !== "fixed")], [1, "r1", false]);
  const suite = (right) => runSuite(tasks, {
    runOne: async (objective) => ({ runId: "x", objective, status: "finished", answer: objective.includes("2026Q1") ? right : "No data", steps: [step(1)], transcript: "", spans: [], flags: [], totals: { steps: 1, llmCalls: 1, repairCalls: 0, toolCalls: 0, toolErrors: 0, tokensIn: 0, tokensOut: 0, costUsd: 0, ms: 0 }, startedAt: 0, endedAt: 1, fingerprint: "" }),
    judge: null, now: () => 0,
  }, { concurrency: 1, baseline: null, fingerprint: "f" });
  assert.equal((await suite("It was 4,182,000")).green, true);
  assert.equal((await suite("About 4 million")).green, false);
});

test("an unsigned or empty correction is refused, and so is one with nothing it must refuse", async () => {
  const failed = signOff(await finished(), by({ approve: false, note: "no" })).run;
  for (const o of [{ correctedBy: " " }, { expected: "" }, { whatWasWrong: "" }]) assert.equal(testFromRun(failed, correction(o)).ok, false, JSON.stringify(o));
  const vague = { ...failed, objective: "Which policy covers exports" };
  assert.match(testFromRun(vague, correction()).reason, /anti-case/);
  assert.equal(testFromRun(vague, correction({ antiObjective: "Which policy covers holidays" })).ok, true);
  assert.equal(testFromRun(vague, correction({ antiObjective: "which policy covers  exports" })).ok, false, "the same question again proves nothing");
});

test("a run that answered in one step is not held to one step when it is replayed", async () => {
  const one = signOff(await finished({ steps: [step(1)], totals: { steps: 1, costUsd: 0, ms: 0 } }), by({ approve: false, note: "no" })).run;
  const { task } = testFromRun(one, correction({ wrongStepIndex: 1, whatWasWrong: "Wrong figure" }));
  assert.ok(!task.dod.criteria.some((c) => c.check.kind === "max_steps"));
});

test("runs and what is kept for signing are both capped, newest kept", async () => {
  const base = await finished();
  let runs = [];
  for (let i = 0; i < RUN_CAP + 20; i++) runs = addRun(runs, { ...base, id: `r${i}`, runId: `r${i}` });
  assert.deepEqual([runs.length, runs[0].runId, runs.filter((r) => r.review).length, !!runs[REVIEW_CAP - 1].review, !!runs[REVIEW_CAP].review], [RUN_CAP, `r${RUN_CAP + 19}`, REVIEW_CAP, true, false]);
});

test("an older save loads; damaged entries are dropped and cannot forge a pass", async () => {
  const old = await finished();
  delete old.id; delete old.review;
  assert.deepEqual(reload([old]).runs.map((r) => [r.id, r.review]), [["r1", undefined]]);
  const run = await finished();
  const forged = reload([{ ...run, pass: true, pendingHuman: [] }]).runs[0];
  assert.deepEqual([forged.pass, needsSignOff(forged)], [false, true]);
  const bad = structuredClone(SEED_TASKS[0]);
  delete bad.dod.criteria[0].check.value; bad.dod.criteria[0].check.kind = "contains";
  assert.equal(reload([], [...SEED_TASKS, bad, null, {}]).tasks.length, SEED_TASKS.length);
  for (const raw of [undefined, null, 5, [], { runs: 1, dods: {}, tasks: "x" }, { runs: [null, {}, { runId: 1 }] }]) assert.deepEqual(readSaved(raw).runs, []);
});

/* ── bidding ─────────────────────────────────────────────────────────────── */

const swarm = (n, outcomes, swarmPassed = true) => pastFrom(outcomes, { swarmId: `s${n}`, swarmPassed, skills: skillsFor("redblue"), at: n, agentOf: (id) => ({ g: "good", b: "bad" })[id] });
const out = (agentId, status, output = "words", costUsd = 0.02) => ({ agentId, agentName: agentId, status, output, costUsd, ms: 900 });

test("bidding ranks on past swarms, and an agent with none says so", () => {
  let past = [];
  for (let i = 0; i < 6; i++) past = addPast(past, swarm(i, [out("g", "done"), out("b", "error", "429", 0), out("ghost", "done")]));
  const rec = (k) => historyFrom(past, k);
  assert.deepEqual([rec("good").passes, rec("good").runs, rec("bad").passes, rec("bad").runs, rec("nobody")], [6, 6, 0, 6, undefined]);
  assert.equal(historyLine(rec("nobody")), "no history yet");
  assert.equal(historyLine(rec("good")), "passed 6 of 6, about $0.0200 a run");
  const agents = [["1", "bad"], ["2", "nobody"], ["3", "good"]].map(([id, name]) => ({ id, name, role: "r" }));
  const order = (h) => rankAgents(profilesForFormation("redblue", agents, h), bidRequestFor({ question: "q", formationId: "redblue", dodId: "d", maxCostUsd: 0, deadlineMs: Infinity })).order;
  assert.deepEqual(order((id) => rec(agents.find((a) => a.id === id).name)), ["3", "2", "1"], "always failing for free is not good value");
  assert.deepEqual(order(), ["1", "2", "3"]);
});

test("what counts: an answer in a swarm that passed; skipped agents are left out", () => {
  assert.deepEqual(swarm(1, [out("g", "done"), out("b", "skipped", "")]).map((p) => [p.agent, p.pass]), [["good", true]]);
  assert.equal(swarm(1, [out("g", "done", "  ")])[0].pass, false);
  assert.equal(swarm(1, [out("g", "done")], false)[0].pass, false);
});

test("an agent is its brief and its model, whatever it is called", () => {
  assert.equal(agentKey("Argue  FOR it", "openai", "m"), agentKey("argue for it ", "openai", "m"));
  assert.notEqual(agentKey("Argue for it", "openai", "m"), agentKey("Argue for it", "openai", "n"));
});

test("history is capped at 300 with the newest kept, and what is read back is checked", () => {
  let past = [];
  for (let i = 0; i < 320; i++) past = addPast(past, swarm(i, [out("g", "done")]));
  assert.deepEqual([past.length, past[0].at, past.at(-1).at], [SWARM_HISTORY_CAP, 319, 20]);
  assert.deepEqual(readPast(JSON.parse(JSON.stringify(past))), past);
  assert.deepEqual(readPast([null, {}, { ...past[0], costUsd: -1 }, { ...past[0], skills: [1] }, { ...past[0], at: "x" }]), []);
  assert.deepEqual(readPast("x"), []);
});

test("a run on a model with no known price says so in the list, after a reload and in the suite's report", async () => {
  const totals = { steps: 2, costUsd: 0.01, ms: 5 };
  const [known, unknown] = [await finished(), await finished({ runId: "r2", totals: { ...totals, priceUnknown: true } })];
  assert.deepEqual(reload([known, unknown]).runs.map((r) => r.priceUnknown === true), [false, true]);
  const suite = (t) => suiteToMarkdown({ suiteId: "s", fingerprint: "f", passed: 0, failed: 0, nonDiscriminating: 0, rejected: [], totals: { ...totals, llmCalls: 1, ...t }, results: [], deltas: [] });
  assert.match(suite({ priceUnknown: true }), /\$0\.0100 \(price unknown, a cautious stand-in\) over 2 steps/);
  assert.match(suite({}), /\$0\.0100 over 2 steps/);
});
