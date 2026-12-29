/** The Agent Loop's run store (src/kernel/looprun.ts) with a scripted model: a run outlives its
 *  window and its page, and two tabs never carry on the same one. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSrc, stub } from "./load-src.mjs";

const settings = stub('export const useSettings = { getState: () => ({ ai: { provider: "p", model: "m", maxTokens: 1000, budgetUsd: 0, spentUsd: 0, keys: { openai: "sk-secret", typesafe: "sk-secret" } } }) };');
const useAI = stub("export const ask = (o) => globalThis.__ask(o);");
const loop = buildSrc("src/lib/agent-loop.ts", "agent-loop-for-run.mjs", { "./useAI": useAI, "./providers": stub('export const pickJudgeModel = () => ({ model: "judge", shared: false });'), "@/kernel/settings": settings });
const storeUrl = buildSrc("src/kernel/looprun.ts", "kernel-looprun.mjs", {
  zustand: stub(`export const create = () => (init) => { let s; const setState = (p) => { s = { ...s, ...(typeof p === "function" ? p(s) : p) }; }; const use = () => s; use.getState = () => s; use.setState = setState; s = init(setState); return use; };`),
  "./jobs": stub("export const useJobs = { getState: () => globalThis.__jobs };"),
  "./bus": stub("export const bus = { emit() {} };"),
  "./settings": settings,
  "@/lib/agent-loop": loop,
  "@/lib/useAI": useAI,
  "@/lib/s1-os": stub("export const jevDecider = () => ({});"),
  "@/lib/format": stub('export const uid = (p) => p + "_" + Math.random().toString(36).slice(2, 10);'),
});

const wait = (ms = 0) => new Promise((ok) => setTimeout(ok, ms));
async function until(ok) { for (let i = 0; i < 300; i++) { if (ok()) return; await wait(5); } assert.fail("it never happened"); }

let tabs = 0;
/** One browser: storage, optionally web locks, and a model that answers until call `hangAt`. */
function browser({ locks = true, full = false } = {}) {
  const disk = new Map(), held = new Set(), leaving = [];
  const pc = { disk, calls: [], hangAt: 0, failAt: 0, full, held, leave: () => leaving.splice(0).forEach((f) => f()), jobs: [] };
  globalThis.localStorage = { getItem: (k) => disk.get(k) ?? null, removeItem: (k) => disk.delete(k), setItem: (k, v) => { if (pc.full && k.includes("run")) throw new Error("QuotaExceededError"); disk.set(k, v); } };
  globalThis.window = { addEventListener: (_e, f) => leaving.push(f), removeEventListener: (_e, f) => { const i = leaving.indexOf(f); if (i >= 0) leaving.splice(i, 1); } };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: locks ? { locks: {
    query: async () => ({ held: [...held].map((name) => ({ name })) }),
    request: async (name, _o, fn) => { if (held.has(name)) return fn(null); held.add(name); try { return await fn({ name }); } finally { held.delete(name); } },
  } } : {} });
  globalThis.__jobs = { start: (j) => pc.jobs.push({ ...j, status: "running" }), update() {}, finish: (id, status, detail) => Object.assign(pc.jobs[id - 1], { status, detail }) };
  globalThis.__ask = (o) => new Promise((ok, no) => {
    const role = o.system.startsWith("You plan") ? "plan" : o.system.startsWith("Carry out") ? "act" : o.system.startsWith("You verify") ? "judge" : "final";
    pc.calls.push(role);
    const n = pc.calls.length;
    if (n === pc.failAt) return no(new Error("HTTP 429"));
    o.signal?.addEventListener("abort", () => no(Object.assign(new Error("stopped"), { name: "AbortError" })));
    if (n !== pc.hangAt) ok({ text: role === "judge" ? '{"pass":false,"reason":"no"}' : `text ${n}`, costUsd: 0.01, ms: 1 });
  });
  pc.tab = () => import(`${storeUrl}?tab=${++tabs}`);
  /** The page that was running is gone: its lock with it, its beat as old as `age`. */
  pc.crash = (age) => { held.clear(); const b = JSON.parse(disk.get("webaios.loop.beat.v1")); disk.set("webaios.loop.beat.v1", JSON.stringify({ ...b, at: Date.now() - age })); };
  return pc;
}
const inputs = (o = {}) => ({ objective: "a game", dod: "it runs", maxIters: 4, priceCapUsd: 0.5, stopOnPass: true, gauntlet: false, judge: { provider: "", model: "", plansFirst: false, finalPass: false, llm: true, jev: false, jevThreshold: 0.7 }, ...o });

test("Stop on the job ends the run, which can then be carried on without repeating a round", async () => {
  const pc = browser(); pc.hangAt = 8;
  const t = await pc.tab();
  void t.startLoop(inputs(), "w1");
  await until(() => pc.calls.length === 8);
  assert.equal(t.useLoopRun.getState().running, true);
  assert.deepEqual(pc.jobs[0].actions.map((a) => a.label), ["Stop"]);
  assert.doesNotMatch([...pc.disk.values()].join(), /sk-secret/, "no key is saved");
  pc.jobs[0].actions[0].run();
  await until(() => t.useLoopRun.getState().saved);
  const { saved, running, result } = t.useLoopRun.getState();
  assert.deepEqual([running, result.stopped, saved.iterations.length, saved.busy, pc.jobs[0].status], [false, "aborted", 2, true, "error"]);
  assert.ok(Math.abs(saved.spent - 0.07) < 1e-9, "round 3's paid plan is counted");

  pc.calls.length = 0; pc.hangAt = 0;
  await t.resumeLoop("w1");
  const s = t.useLoopRun.getState();
  assert.equal(pc.calls.join(" "), "plan act judge plan act judge");
  assert.deepEqual([s.iterations.map((i) => i.n), s.result.stopped, s.inputs], [[1, 2, 3, 4], "iterations", inputs()]);
  assert.ok(Math.abs(s.spent - 0.13) < 1e-9);
  await wait(250);
  assert.deepEqual([[...pc.disk.keys()], pc.held.size, t.useLoopRun.getState().saved], [[], 0, null], "a finished run leaves nothing behind");
});

for (const locks of [true, false]) {
  const how = locks ? "with web locks" : "without web locks";
  test(`${how}: a live run is not offered elsewhere; a dead one is, once, and only one tab gets it`, async () => {
    const pc = browser({ locks }); pc.hangAt = 5;
    const a = await pc.tab(), b = await pc.tab(), c = await pc.tab();
    void a.startLoop(inputs());
    await until(() => pc.calls.length === 5);
    await b.refreshSaved();
    assert.equal(b.useLoopRun.getState().saved, null, "running in tab a");
    pc.crash(14_000);
    await b.refreshSaved();
    assert.equal(b.useLoopRun.getState().saved, null, "14 s of silence is not enough");
    pc.crash(16_000);
    await b.refreshSaved(); await c.refreshSaved();
    assert.equal(b.useLoopRun.getState().saved.iterations.length, 1);
    pc.calls.length = 0; pc.hangAt = 1;
    void b.resumeLoop(); void c.resumeLoop();
    await wait(200);
    const running = [b, c].filter((x) => x.useLoopRun.getState().running), other = [b, c].find((x) => !x.useLoopRun.getState().running);
    assert.deepEqual([running.length, pc.calls.length], [1, 1]);
    assert.match(other.useLoopRun.getState().note, /another tab/);
    running[0].stopLoop(); a.stopLoop(); await wait(250);
  });
}

test("a reload lets go of the run on its way out, so it is offered at once", async () => {
  const pc = browser(); pc.hangAt = 5;
  const a = await pc.tab(), b = await pc.tab();
  void a.startLoop(inputs());
  await until(() => pc.calls.length === 5);
  pc.leave(); pc.held.clear();
  await b.refreshSaved();
  assert.equal(b.useLoopRun.getState().saved.busy, true);
  await b.discardSaved();
  assert.deepEqual([[...pc.disk.keys()], b.useLoopRun.getState().saved], [[], null]);
  a.stopLoop(); await wait(250);
});

test("a second tab's own run goes ahead unsaved and leaves the first one's checkpoint alone", async () => {
  const pc = browser(); pc.hangAt = 5;
  const a = await pc.tab(), b = await pc.tab();
  void a.startLoop(inputs());
  await until(() => pc.calls.length === 5);
  const before = pc.disk.get("webaios.loop.run.v1");
  await b.startLoop(inputs({ objective: "another", maxIters: 1 }));
  assert.equal(b.useLoopRun.getState().result.stopped, "iterations");
  assert.match(b.useLoopRun.getState().note, /cannot be resumed/);
  assert.equal(pc.disk.get("webaios.loop.run.v1"), before);
  a.stopLoop(); await wait(250);
});

test("a provider error keeps the run resumable; full storage says it cannot be", async () => {
  const pc = browser(); pc.failAt = 4;
  const a = await pc.tab();
  await a.startLoop(inputs());
  assert.match(a.useLoopRun.getState().error, /HTTP 429/);
  await until(() => a.useLoopRun.getState().saved);
  const full = browser({ full: true });
  const b = await full.tab();
  await b.startLoop(inputs({ maxIters: 1 }));
  assert.match(b.useLoopRun.getState().note, /could not be saved/);
  assert.ok(b.useLoopRun.getState().result);
  await wait(250);
});
