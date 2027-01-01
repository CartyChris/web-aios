/** The files that bind the pure harness to the OS: what a run spends, who judges it, how it shows
 *  up in Observatory, and what the trigger layer does when it is disarmed or tested by hand. */
import { test as nodeTest } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { canLoad, loadBound } from "./load-bound.mjs";
import { costPerTask } from "../.test-build/span-query.js";
import { newTrigger } from "../.test-build/harness/triggers.js";

const test = (name, fn) => nodeTest(name, { skip: canLoad ? false : "TypeScript is not installed" }, fn);
const crit = (over) => ({ id: "c", label: "c", expectation: "The answer names the figure that was asked for.", by: "fixed", weight: 1, required: true, check: { kind: "contains", value: "42" }, ...over });
const dod = (over) => ({ id: "d", label: "d", owner: "me", passThreshold: 1, criteria: [crit(over)] });
const judged = { by: "model", check: { kind: "judge", question: "Is it right?" } };
let n = 0;

function runtime(ai, ask) {
  const settings = { ai: { provider: "openai", model: "m", keys: {}, budgetUsd: 0, spentUsd: 0, ...ai } };
  const spans = [], recorded = [];
  const vfs = { read: () => null, write() {}, list: () => [] };
  const { startRun } = loadBound("lib/harness-runtime.ts", {
    "kernel/settings": { useSettings: { getState: () => settings } },
    "kernel/vfs": { useVFS: { getState: () => vfs }, vfsSaved: () => true },
    "kernel/bus": { bus: { emit: (name, s) => { if (name === "span") spans.push(s); } } },
    "kernel/harness": { useHarness: { getState: () => ({ dods: [{ id: "d" }], record: (...a) => recorded.push(a) }) } },
    "lib/aios-api": { registerAiosModule() {} },
    "lib/format": { uid: (p) => `${p}_${++n}` },
    "lib/useAI": { withTraceParent: (_c, f) => f(), ask: async (o) => { const r = await ask(o, spans); settings.ai.spentUsd += r.costUsd; return r; } },
  });
  return { startRun, spans, recorded };
}
const finish = async () => ({ text: "x\nAction 1: finish[42]", costUsd: 0.01, ms: 1 });

test("what was spent before a run, or beside it, does not count against the run's own cap", async () => {
  const { startRun } = runtime({ spentUsd: 0.6 }, finish);
  assert.equal((await startRun({ objective: "before", dod: dod(), webServices: [] })).status, "finished");
});

test("a run that spends its own cap still stops", async () => {
  let calls = 0;
  const { startRun } = runtime({}, async () => ({ text: `x\nAction ${++calls}: think[step ${calls}]`, costUsd: 0.3, ms: 1 }));
  const r = await startRun({ objective: "own cap", dod: dod(), webServices: [] });
  assert.deepEqual([r.status, calls], ["budget_stopped", 2]);
});

test("the judge is asked for on a provider that has its model, and is not the worker", async () => {
  for (const [provider, model] of [["anthropic", "claude-x"], ["openrouter", "openai/gpt-5.2"], ["openai", "gpt-5.2"]]) {
    const seen = [];
    const { startRun } = runtime({ provider, model }, async (o) => {
      seen.push([o.provider, o.model]);
      return { text: seen.length === 1 ? "x\nAction 1: finish[42]" : "YES fine", costUsd: 0, ms: 1 };
    });
    const r = await startRun({ objective: `judge on ${provider}`, dod: dod(judged), webServices: [] });
    assert.equal(r.verdict.pass, true);
    assert.deepEqual(seen[0], [provider, model]);
    assert.equal(seen[1][0], provider);
    assert.notEqual(seen[1][1], model);
    if (provider !== "openrouter") assert.ok(!seen[1][1].includes("/"), `${provider} was asked for ${seen[1][1]}`);
  }
});

test("Observatory shows one run as one task, at what it cost", async () => {
  const { startRun, spans } = runtime({}, async (o, out) => {
    out.push({ id: "m1", parentId: o.trace.parentId, name: "m", kind: "model", startedAt: 1, endedAt: 2, costUsd: 0.1, text: "x", runId: o.trace.runId });
    return { text: "x\nAction 1: finish[42]", costUsd: 0.1, ms: 1 };
  });
  await startRun({ objective: "one task", dod: dod(), webServices: [] });
  const t = costPerTask([...new Map(spans.map((s) => [s.id, s])).values()]);
  assert.deepEqual([t.tasks.length, +t.spentUsd.toFixed(2)], [1, 0.1]);
});

test("a run whose model has no known price says so", async () => {
  const totals = async (priceKnown) => (await runtime({}, async () => ({ ...await finish(), priceKnown })).startRun({ objective: `price ${priceKnown}`, dod: dod(), webServices: [] })).totals;
  assert.deepEqual([(await totals(false)).priceUnknown, (await totals(true)).priceUnknown], [true, undefined]);
});

test("a run is kept for signing only when it was held to a saved definition of done", async () => {
  const { startRun, recorded } = runtime({}, finish);
  await startRun({ objective: "saved", dod: dod(), webServices: [] });
  await startRun({ objective: "a golden task", dod: { ...dod(), id: "dod-g-1" }, webServices: [] });
  assert.deepEqual(recorded.map((a) => a[2]?.id), ["d", undefined]);
});

/* ── triggers ────────────────────────────────────────────────────────────── */

function boot(armed, triggers) {
  const attempts = [], runs = [], polls = [];
  const store = { armed, triggers, attempts, recordAttempt: (a) => attempts.unshift(a), markFired() {} };
  let onEvent = () => {};
  const m = loadBound("lib/harness-triggers.ts", {
    "kernel/bus": { bus: { on: (name, fn) => { if (name === "*") onEvent = fn; return () => {}; } } },
    "kernel/vfs": {}, "kernel/settings": {},
    "kernel/harness": { useHarness: { getState: () => ({ dods: [{ id: "exploratory" }] }) } },
    "kernel/triggers": { useTriggers: { getState: () => store }, attemptFrom: (id, triggerId, at, d) => ({ id, triggerId, at, fired: d.fire, reason: d.fire ? "fired" : d.reason, detail: d.detail }) },
    "kernel/jobs": { useJobs: { getState: () => ({ start: () => "j", finish() {} }) } },
    "lib/aios-api": { registerAiosModule() {} },
    "lib/format": { uid: (p) => p },
    "lib/harness-runtime": { startRun: async (o) => { runs.push(o.trigger.triggerId); return { status: "finished", verdict: { pass: true }, totals: { steps: 1, costUsd: 0 } }; } },
  });
  return { m, attempts, runs, polls, event: (event) => onEvent({ event }) };
}
const spec = (id, o) => newTrigger({ id, createdAt: 0, enabled: true, objectiveTemplate: "do it", ...o });

test("disarmed, a match is written down and nothing runs", async () => {
  const { m, attempts, runs } = boot(false, [spec("a", { kind: "file", match: "/notes" })]);
  await m.fireNow("a", { path: "/notes" });
  assert.deepEqual([attempts.map((a) => [a.reason, a.fired]), runs], [[["disarmed", false]], []]);
});

test("disarmed, events that match nothing are not written down", async () => {
  const b = boot(false, [spec("a", { kind: "event", match: "artifact:created" })]);
  const stop = b.m.startTriggerRuntime();
  b.event("window:focus"); b.event("artifact:created");
  await new Promise((ok) => setTimeout(ok, 5));
  stop();
  assert.deepEqual(b.attempts.map((a) => a.reason), ["disarmed"]);
});

test("what happened before the runner was loaded is heard as if it had been there", async () => {
  const b = boot(true, [spec("e", { kind: "event", match: "artifact:created" }), spec("f", { kind: "file", match: "/notes" })]);
  const stop = b.m.startTriggerRuntime([{ event: "window:focus" }, { event: "artifact:created", payload: 1 }]);
  await new Promise((ok) => setTimeout(ok, 5)); stop();
  assert.deepEqual(b.runs, ["e"]);
  const c = boot(true, [spec("f", { kind: "file", match: "/notes" })]);
  const end = c.m.startTriggerRuntime([{ event: "vfs:write", payload: { path: "/notes" } }]);
  await new Promise((ok) => setTimeout(ok, 5)); end();
  assert.deepEqual(c.runs, ["f"]);
  const late = readFileSync(new URL("../src/lib/late-start.ts", import.meta.url), "utf8");
  assert.ok(late.indexOf('bus.on("*"') < late.indexOf('import("./late-stores")'), "listening starts before the code is asked for");
});

test("Test runs a schedule that is not due, and only the trigger it was pressed on", async () => {
  const due = boot(true, [spec("a", { kind: "schedule", match: "every:2h", lastFiredAt: Date.now() - 1000 })]);
  await due.m.fireNow("a");
  assert.deepEqual(due.runs, ["a"]);
  const two = boot(true, [spec("other", { kind: "file", match: "/" }), spec("a", { kind: "file", match: "/notes" })]);
  await two.m.fireNow("a", { path: "/notes" });
  assert.deepEqual(two.runs, ["a"]);
});

test("Test on a trigger that is switched off or malformed says so", async () => {
  const off = boot(true, [spec("a", { kind: "file", match: "/notes", enabled: false })]);
  await off.m.fireNow("a", { path: "/notes" });
  assert.deepEqual([off.attempts.map((a) => a.reason), off.runs], [["disabled"], []]);
  const bad = boot(true, [spec("a", { kind: "schedule", match: "whenever" })]);
  await bad.m.fireNow("a");
  assert.deepEqual([bad.attempts.map((a) => a.reason), bad.runs], [["invalid"], []]);
});

test("an automation is no harness run: it goes to its own runner, and never for what an automation wrote", async () => {
  const told = [], auto = (id, o) => spec(id, { action: { kind: "agent", prompt: "x", saveTo: "note", notify: true }, ...o });
  const listeners = {}, runs = [], store = { armed: true, attempts: [], triggers: [auto("f", { kind: "file", match: "/Inbox" }), auto("e", { kind: "event", match: "a:b" }), auto("off", { kind: "file", match: "/Inbox", enabled: false })], recordAttempt() {}, markFired() {} };
  const m = loadBound("lib/harness-triggers.ts", {
    "kernel/bus": { bus: { on: (name, fn) => { listeners[name] = fn; return () => {}; } } }, "kernel/vfs": {}, "kernel/settings": {}, "kernel/harness": { useHarness: { getState: () => ({ dods: [{ id: "exploratory" }] }) } },
    "kernel/triggers": { useTriggers: { getState: () => store }, attemptFrom: () => ({}) }, "kernel/jobs": { useJobs: { getState: () => ({ start: () => "j", finish() {} }) } }, "lib/aios-api": { registerAiosModule() {} },
    "lib/harness-runtime": { startRun: async () => { runs.push(1); } },
    "kernel/automation-run": { fileChanged: (...a) => told.push(["file", ...a]), eventHappened: (...a) => told.push(["event", ...a]), runNow: async (id) => told.push(["now", id]), checkAutomations: async () => {} },
  });
  const stop = m.startTriggerRuntime(), later = () => new Promise((ok) => setTimeout(ok, 5));
  listeners["vfs:write"]({ path: "/Inbox/a.md" });
  listeners["vfs:write"]({ path: "/Inbox/b.md", by: "Automation: Plan" });
  listeners["*"]({ event: "a:b", payload: 1 });
  await m.fireNow("f"); await later();
  store.armed = false; listeners["vfs:write"]({ path: "/Inbox/c.md" }); await later();
  stop();
  assert.deepEqual(told.sort(), [["event", "e", "a:b", 1], ["file", "f", "/Inbox/a.md"], ["now", "f"]]);
  assert.equal(runs.length, 0);
});
