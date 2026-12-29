/** The two files that run an automation, with the browser's stores replaced: kernel/automation-run.ts
 *  (the queue, the lock between tabs, what is kept and told) and the background half of AIOS Chat's loop. */
import { test as nodeTest, mock } from "node:test";
import assert from "node:assert/strict";
import { canLoad, loadBound } from "./load-bound.mjs";
import { EMPTY_DRAFT, fromDraft, readTrigger, woken } from "../.test-build/automations.js";
import { makeCheckpoint } from "../.test-build/aios-resume.js";

const test = (name, fn) => nodeTest(name, { skip: canLoad ? false : "TypeScript is not installed" }, fn);
const KEY = "webaios.triggers.v1", MIN = 60_000;
const tick = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); await new Promise((ok) => setImmediate(ok)); };

/** One computer: its disk and its locks. */
function computer({ withLocks = true } = {}) {
  const disk = new Map(), held = new Set();
  const locks = {
    request: async (name, _o, fn) => { if (held.has(name)) return fn(null); held.add(name); try { return await fn({ name }); } finally { held.delete(name); } },
    query: async () => ({ held: [...held].map((name) => ({ name })) }),
  };
  globalThis.localStorage = { getItem: (k) => disk.get(k) ?? null, setItem: (k, v) => disk.set(k, v), removeItem: (k) => disk.delete(k) };
  Object.defineProperty(globalThis, "navigator", { value: withLocks ? { locks } : {}, configurable: true });
  return { disk, held };
}
/** One tab. `answer` plays the model's loop. */
function tab(pc, { armed = true, triggers = [], answer = async () => ({ how: "done", text: "The plan." }) } = {}) {
  const subs = [], notices = [], rings = [], ran = [], nodes = {};
  let state;
  const set = (p) => { const was = state; state = { ...state, ...p }; if (was) { pc.disk.set(KEY, JSON.stringify({ state: { armed: state.armed, triggers: state.triggers } })); subs.forEach((f) => f(state, was)); } };
  const change = (id, fn) => set({ triggers: state.triggers.map((t) => (t.id === id ? fn(t) : t)) });
  set({
    armed, triggers, change, markFired: (id, at) => change(id, (t) => ({ ...t, firedCount: t.firedCount + 1, lastFiredAt: at })),
    setArmed: (on) => set({ armed: on, ...(on ? { triggers: state.triggers.map((t) => woken(t, Date.now())) } : {}) }),
  });
  const jobs = [];
  const js = {
    jobs, start: (j) => { const i = jobs.findIndex((x) => x.id === j.id); if (i >= 0) jobs.splice(i, 1); jobs.unshift({ status: "running", ...j }); return j.id; },
    update: (id, p) => Object.assign(jobs.find((j) => j.id === id) ?? {}, p), finish: (id, status, detail) => Object.assign(jobs.find((j) => j.id === id) ?? {}, { status, detail }),
    remove: (id) => { const i = jobs.findIndex((x) => x.id === id); if (i >= 0) jobs.splice(i, 1); },
  };
  const m = loadBound("kernel/automation-run.ts", {
    "kernel/alarms": { ring: (r) => rings.push(r) },
    "kernel/bus": { bus: { emit: (_n, p) => notices.push(p) } },
    "kernel/jobs": { useJobs: { getState: () => js }, isActive: (j) => j.status === "running" || j.status === "blocked" },
    "kernel/modelcatalog": { modelPrice: () => ({ in: 1, out: 10, source: "table" }) },
    "kernel/settings": { useSettings: { getState: () => ({ ai: { provider: "p", model: "m", maxTokens: 4096 } }) } },
    "kernel/triggers": { useTriggers: { getState: () => state, subscribe: (f) => subs.push(f), persist: { getOptions: () => ({ name: KEY }) } } },
    "kernel/vfs": { useVFS: { getState: () => ({ nodes, read: (p) => nodes[p], write: (path, content, meta) => { nodes[path] = { path, content, kind: "file", updatedAt: 1, ...meta }; } }) }, vfsSaved: () => true, NOT_SAVED: "full", aiMark: (by) => ({ provenance: { by } }) },
    "shell/AiosChat": { runAiosAgent: async (prompt, context, resume, bg) => { ran.push({ prompt, context, resume, bg }); return answer({ prompt, context, resume, bg, n: ran.length }); } },
  });
  return { m, ran, notices, rings, nodes, jobs: js, get: (id = "a") => state.triggers.find((t) => t.id === id), set, change, state: () => state };
}
const auto = (d = {}, o = {}) => ({ ...fromDraft({ ...EMPTY_DRAFT, name: "Plan", prompt: "Plan my day", when: { on: "hours", hours: 1 }, ...d }, { id: "a", now: Date.now() }), ...o });
const due = (o = {}) => auto({}, { settledAt: Date.now() - 60 * MIN - 1000, ...o });

test("Run now writes the note, remembers the run, and tells the person", async () => {
  const t = tab(computer(), { triggers: [auto()] });
  await t.m.runNow("a");
  const [run] = t.get().runs;
  assert.equal(run.how, "done");
  assert.match(run.note, /^\/notes\/Plan \d{4}-\d\d-\d\d\.md$/);
  assert.equal(t.nodes[run.note].content, "# Plan\n\nThe plan.\n");
  assert.equal(t.nodes[run.note].provenance.by, "Automation: Plan");
  assert.deepEqual([t.notices.at(-1).title, t.notices.at(-1).target], ["Plan is done", { appId: "notes", args: { path: run.note } }]);
  await t.m.runNow("a");
  assert.equal(Object.keys(t.nodes).length, 2, "a second note, not the first one written over");
});

test("with the master switch off nothing runs, by hand or by the clock", async () => {
  const t = tab(computer(), { armed: false, triggers: [due()] });
  await t.m.runNow("a"); await t.m.checkAutomations(); await tick();
  t.m.eventHappened("a", "x", {}); await tick();
  assert.deepEqual([t.ran.length, Object.keys(t.nodes).length, t.get().runs ?? []], [0, 0, []]);
});

test("what is due runs once, in one tab, with and without locks", async () => {
  for (const withLocks of [true, false]) {
    const pc = computer({ withLocks }), triggers = [due()];
    const one = tab(pc, { triggers }), two = tab(pc, { triggers });
    await one.m.checkAutomations(); await tick();
    // The second tab has not heard of it yet: its own copy still says it is due.
    await two.m.checkAutomations(); await tick();
    assert.deepEqual([one.ran.length, two.ran.length], [1, 0], `locks: ${withLocks}`);
    await one.m.checkAutomations(); await tick();
    assert.equal(one.ran.length, 1);
  }
});

test("a run that another tab is in the middle of is left to it", async () => {
  const pc = computer(), triggers = [due()];
  let end; const one = tab(pc, { triggers, answer: () => new Promise((ok) => { end = ok; }) }), two = tab(pc, { triggers });
  await one.m.checkAutomations(); await tick();
  await two.m.runNow("a");
  assert.equal(two.ran.length, 0);
  assert.match(two.notices.at(-1).title, /already running/);
  end({ how: "done", text: "x" }); await tick();
  assert.equal(one.get().runs[0].how, "done");
});

test("what was missed is offered, never run by itself", async () => {
  const t = tab(computer(), { triggers: [due({ settledAt: Date.now() - 90 * MIN }), { ...due({ settledAt: Date.now() - 90 * MIN }), id: "b", name: "Tidy" }] });
  await t.m.checkAutomations(); await tick();
  assert.equal(t.ran.length, 0);
  const offer = t.jobs.jobs.find((j) => j.id === "automations-missed");
  assert.deepEqual([offer.title, offer.detail, offer.status], ["2 automations were due while the app was closed", "Plan and Tidy", "blocked"]);
  assert.equal(t.get().runs[0].how, "missed");
  await t.m.checkAutomations(); await tick();
  assert.equal(t.get().runs.length, 1, "said once");
  offer.actions.find((a) => a.label === "Run them").run(); await tick();
  assert.equal(t.ran.length, 2);
  assert.equal(t.jobs.jobs.some((j) => j.id === "automations-missed"), false);
  const s = tab(computer(), { triggers: [due({ settledAt: Date.now() - 90 * MIN })] });
  await s.m.checkAutomations();
  s.jobs.jobs.find((j) => j.id === "automations-missed").actions.find((a) => a.label === "Skip").run(); await tick();
  assert.deepEqual([s.ran.length, s.get().missedAt, s.jobs.jobs.length], [0, undefined, 0]);
});

test("a question nobody answered is kept, and Review and continue goes on from there", async () => {
  const cp = makeCheckpoint("Plan my day", [{ role: "user", content: "Plan my day" }], 2, { tool: "write_file", args: { path: "/p.md", content: "x", junk: 1 }, what: "Write /p.md (1 chars)" }, 1, Date.now() - 3 * 24 * 60 * MIN);
  const t = tab(computer(), { triggers: [auto()], answer: async ({ n, bg }) => { bg.onCharge({ costUsd: 0.02, priceKnown: true }); return n === 1 ? { how: "waiting", text: "Write /p.md (1 chars)", checkpoint: cp } : { how: "done", text: "Written." }; } });
  await t.m.runNow("a");
  assert.equal(t.get().runs[0].how, "waiting");
  assert.equal(t.get().waiting.question, "Write /p.md (1 chars)");
  assert.equal(readTrigger(JSON.parse(JSON.stringify(t.get()))).waiting.question, "Write /p.md (1 chars)", "and it lasts past a reload");
  assert.equal(t.get().fails, 0);
  assert.deepEqual(t.jobs.jobs[0].actions.map((a) => a.label), ["Review and continue"]);
  await t.m.continueRun("a");
  assert.deepEqual([t.ran[1].resume.kind, t.ran[1].resume.args], ["ask-again", { path: "/p.md", content: "x" }]);
  assert.deepEqual([t.get().runs.length, t.get().runs[0].how, t.get().runs[0].costUsd, t.get().waiting], [1, "done", 0.04, undefined]);
});

test("the third failure in a row switches it off and says so", async () => {
  const t = tab(computer(), { triggers: [auto()], answer: async () => ({ how: "failed", text: "No key." }) });
  for (let i = 0; i < 3; i++) await t.m.runNow("a");
  assert.equal(t.get().enabled, false);
  assert.deepEqual([t.notices.at(-1).title, t.notices.at(-1).body], ["Plan was switched off", "It failed three times in a row. The last time: No key."]);
});

test("each run and each day has a limit, counted as it is spent", async () => {
  const rooms = [];
  const t = tab(computer(), { triggers: [auto()], answer: async ({ bg }) => { rooms.push(bg.room("x")); bg.onCharge({ costUsd: 0.1, priceKnown: true }); const next = bg.room("x"); return "stop" in next ? { how: "capped", text: next.stop } : { how: "done", text: "?" }; } });
  for (let i = 0; i < 6; i++) await t.m.runNow("a");
  assert.equal(t.get().spent.usd, 0.6);
  assert.match(t.get().runs.at(-1).text, /for one run/);
  assert.deepEqual(rooms.map((r) => ("stop" in r ? /for a day/.test(r.stop) : r.maxTokens > 0)), Array(6).fill(true));
  assert.ok("stop" in rooms[5] && !("stop" in rooms[4]));
  assert.equal(t.notices.length, 1, "said once, not at every run");
});

test("a reminder rings and asks no model", async () => {
  const t = tab(computer(), { triggers: [auto({ does: "remind", prompt: "Water them" })] });
  await t.m.runNow("a");
  assert.deepEqual([t.ran.length, t.rings[0].title, t.rings[0].body, t.get().runs[0].how], [0, "Plan", "Water them", "done"]);
});

test("switching everything off stops the run that is going", async () => {
  const t = tab(computer(), { triggers: [auto()], answer: ({ bg }) => new Promise((ok) => bg.ctrl.signal.addEventListener("abort", () => ok({ how: "stopped", text: "Stopped." }))) });
  const done = t.m.runNow("a"); await tick();
  assert.equal(t.get().runs[0].how, "running");
  t.set({ armed: false }); await done;
  assert.equal(t.get().runs[0].how, "stopped");
});

test("a run the page went away from is marked as stopped, unless another tab has it", async () => {
  const pc = computer(), runs = [{ id: "r", at: Date.now(), how: "running", text: "", costUsd: 0 }];
  const t = tab(pc, { triggers: [auto({}, { runs })] });
  t.set({}); pc.held.add("web-aios-automation-a");
  await t.m.checkAutomations();
  assert.equal(t.get().runs[0].how, "running");
  pc.held.clear();
  await t.m.checkAutomations();
  assert.deepEqual([t.get().runs[0].how, t.get().runs[0].text], ["stopped", "Web-AIOS was closed before it finished."]);
});

test("files that change together are one run, which is given their names as data", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const t = tab(computer(), { triggers: [auto({ when: { on: "file", folder: "/Inbox" } })] });
    for (const p of ["/Inbox/a.md", "/Inbox/b.md"]) { t.nodes[p] = { path: p, kind: "file", updatedAt: 1 }; t.m.fileChanged("a", p); mock.timers.tick(15_000); }
    t.m.fileChanged("a", "/Inbox/gone.md");
    await tick(); assert.equal(t.ran.length, 0, "the folder is not quiet yet");
    mock.timers.tick(20_000); await tick();
    assert.deepEqual(t.ran.map((r) => [r.prompt, r.context.text]), [["Plan my day", "/Inbox/a.md\n/Inbox/b.md"]]);
  } finally { mock.timers.reset(); }
});

/* ── the loop in the background ──────────────────────────────────────────── */

function chat(replies) {
  const files = {}, jobs = new Map(), notices = [], asked = [], said = [], charges = [];
  const store = (init) => { let s; const set = (p) => { s = { ...s, ...(typeof p === "function" ? p(s) : p) }; }; s = init(set, () => s); const use = () => {}; use.getState = () => s; use.setState = set; return use; };
  const js = { start: (j) => { const id = j.id ?? "chat-job"; jobs.set(id, { ...j }); return id; }, update: (id, p) => Object.assign(jobs.get(id) ?? {}, p), finish: (id, status) => Object.assign(jobs.get(id) ?? {}, { status }), remove: (id) => jobs.delete(id) };
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  Object.defineProperty(globalThis, "navigator", { value: {}, configurable: true });
  let chatState = null;
  const m = loadBound("shell/AiosChat.tsx", {
    zustand: { create: () => (init) => (chatState = store(init)) }, "zustand/middleware": { persist: (f) => f, createJSONStorage: () => null },
    "kernel/follow-tabs": { followTabs() {} }, "kernel/bus": { bus: { on: () => () => {}, emit: (n, p) => notices.push([n, p]) } },
    "kernel/jobs": { useJobs: { getState: () => js } }, "kernel/registry": { APPS: [], getApp: () => null }, "kernel/customthemes": {}, "kernel/userapps": {}, "kernel/deskpins": {}, "lib/timeline": {},
    "kernel/wm": { useWM: { getState: () => ({ windows: [] }) } }, "kernel/settings": { useSettings: { getState: () => ({ themeId: "x" }) } },
    "kernel/vfs": { useVFS: { getState: () => ({ usage: () => ({}), read: (p) => files[p], write: (path, content, meta) => (files[path] = { path, content, size: content.length, ...meta }) }) }, vfsSaved: () => true, NOT_SAVED: "", aiMark: (by) => ({ provenance: { by } }) },
    "shell/icons": {}, "shell/PanelView": {}, "kernel/day-tools": {},
    "lib/useAI": { ask: async (o) => { asked.push(o); o.onCharge?.({ costUsd: 0.01, priceKnown: true }); return { text: replies.shift() }; } },
  });
  const ctrl = new AbortController();
  const bg = { name: "Automation: Plan", jobId: "automation-a", actions: [{ id: "stop", label: "Stop", run() {} }], ctrl, maxSteps: 12, model: { provider: "p", model: "m" }, note: "A NOTE", say: (x) => said.push(x), room: () => ({ maxTokens: 777 }), onCharge: (c) => charges.push(c) };
  js.start({ id: "automation-a" });
  return { m, bg, files, jobs, notices, asked, said, charges, ctrl, chat: () => chatState.getState() };
}
const WRITE = '{"tool":"write_file","args":{"path":"/p.md","content":"hi"}}';
const press = (c, label) => c.jobs.get("automation-a").actions.find((a) => a.label === label).run();

test("in the background, the visible chat is not touched and the limits reach the model call", async () => {
  const c = chat(['{"final":"The plan."}']);
  assert.deepEqual(await c.m.runAiosAgent("Plan", undefined, undefined, c.bg), { how: "done", text: "The plan." });
  assert.deepEqual([c.chat().busy, c.chat().open, c.chat().msgs, c.jobs.size], [false, false, [], 1]);
  const [o] = c.asked;
  assert.deepEqual([o.provider, o.model, o.maxTokens, o.rescueEmpty, o.system.endsWith("A NOTE"), c.charges.length], ["p", "m", 777, false, true, 1]);
});

test("in the background a write asks: Approve writes it in the automation's name, Deny writes nothing", async () => {
  for (const [answer, content] of [["Approve", "hi"], ["Deny", undefined]]) {
    const c = chat([WRITE, '{"final":"ok"}']), run = c.m.runAiosAgent("Plan", undefined, undefined, c.bg);
    await tick();
    assert.equal(c.jobs.get("automation-a").status, "blocked");
    assert.equal(c.files["/p.md"], undefined);
    assert.equal(c.notices[0][1].title, "Automation: Plan needs your OK");
    press(c, answer);
    assert.equal((await run).how, "done");
    assert.equal(c.files["/p.md"]?.content, content);
    if (content) assert.equal(c.files["/p.md"].provenance.by, "Automation: Plan");
    assert.deepEqual(c.jobs.get("automation-a").actions.map((a) => a.label), ["Stop"]);
  }
});

test("nobody answers for 60 seconds: nothing is written, and the run can go on later from that question", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const c = chat([WRITE]), run = c.m.runAiosAgent("Plan", undefined, undefined, c.bg);
    await tick(); mock.timers.tick(60_000);
    const end = await run;
    assert.deepEqual([end.how, end.text, end.checkpoint.pending.tool, c.files["/p.md"]], ["waiting", "Write /p.md (2 chars)", "write_file", undefined]);
    const again = chat(['{"final":"Written."}']);
    const { convo, step, pending } = end.checkpoint;
    const more = again.m.runAiosAgent("Plan", undefined, { kind: "ask-again", step, convo, ...pending }, again.bg);
    await tick();
    assert.match(again.jobs.get("automation-a").detail, /Needs your OK: Write \/p\.md/);
    press(again, "Approve");
    assert.deepEqual([(await more).text, again.files["/p.md"].content], ["Written.", "hi"]);
  } finally { mock.timers.reset(); }
});

test("a run stops at the question, at a spending limit and at its last step", async () => {
  const c = chat([WRITE]), run = c.m.runAiosAgent("Plan", undefined, undefined, c.bg);
  await tick(); c.ctrl.abort();
  assert.equal((await run).how, "stopped");
  const poor = chat([]);
  assert.deepEqual(await poor.m.runAiosAgent("Plan", undefined, undefined, { ...poor.bg, room: () => ({ stop: "No money." }) }), { how: "capped", text: "No money." });
  assert.equal(poor.asked.length, 0);
  const long = chat(Array(20).fill('{"tool":"list_windows","args":{}}'));
  assert.equal((await long.m.runAiosAgent("Plan", undefined, undefined, long.bg)).how, "failed");
  assert.equal(long.asked.length, 12);
});

test("the visible chat still asks and answers as before", async () => {
  const c = chat([WRITE, '{"final":"ok"}']), run = c.m.runAiosAgent("Save it");
  await tick();
  assert.deepEqual([c.chat().busy, c.jobs.get("chat-job").actions.map((a) => a.label)], [true, ["Approve", "Deny", "Open chat"]]);
  c.jobs.get("chat-job").actions[0].run(); await run;
  assert.deepEqual([c.files["/p.md"].provenance.by, c.chat().busy, c.chat().msgs.map((x) => x.role)], ["AIOS Chat", false, ["user", "tool", "tool", "assistant"]]);
  assert.ok(!("maxTokens" in c.asked[0]));
});
