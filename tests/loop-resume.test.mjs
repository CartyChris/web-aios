/** Saving and resuming an Agent Loop run: what is stored, what is refused, what is said. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { packLoopCheckpoint, parseLoopCheckpoint, parseLoopBeat, withBeat, heldElsewhere, describeStopped, MAX_LOOP_CHECKPOINT, MAX_LOOP_AGE } from "../.test-build/loop-resume.js";

const NOW = 1_800_000_000_000;
const HTML = "index.html\n```html\n<h1>hi</h1>\n```";
const round = (n, o = {}) => ({ n, plan: `plan ${n}`, action: `work ${n}`, verdict: { pass: false, reason: "no" }, learning: `learned ${n}`, ms: 5, costUsd: 0.1, ...o });
const cp = (o = {}) => ({
  v: 1, id: "run_1", owner: "tab_a", beatAt: NOW, savedAt: NOW, phase: "round", busy: false, spent: 0.42,
  inputs: { objective: "a game", dod: "", maxIters: 8, priceCapUsd: 1, stopOnPass: true, gauntlet: false, judge: { provider: "", model: "", plansFirst: false, finalPass: true, llm: true, jev: false, jevThreshold: 0.7 } },
  iterations: [round(1), round(2, { action: HTML, votes: [{ name: "LLM", pass: true, detail: "ok", p: 0.8 }], defects: [{ severity: "low", issue: "x" }] }), round(3)], ...o,
});
const parse = (o) => parseLoopCheckpoint(JSON.stringify(o), NOW);

test("a checkpoint comes back whole, with each round's files rebuilt", () => {
  const back = parseLoopCheckpoint(packLoopCheckpoint(cp()), NOW);
  assert.deepEqual(back.inputs, cp().inputs);
  assert.deepEqual([back.spent, back.phase, back.iterations.length, back.iterations[1].action], [0.42, "round", 3, HTML]);
  assert.deepEqual(back.iterations[1].files, [{ path: "index.html", content: "<h1>hi</h1>" }]);
  assert.deepEqual(back.iterations[1].votes, cp().iterations[1].votes);
});

test("over the size cap, middle rounds lose their output first and say so; the best and the last stay", () => {
  const big = "x".repeat(400_000);
  const rounds = [round(1, { action: big }), round(2, { action: HTML }), round(3, { action: big }), round(4, { action: big }), round(5, { action: big }), round(6, { action: "last" })];
  const text = packLoopCheckpoint(cp({ iterations: rounds, spent: 1 }));
  assert.ok(text.length <= MAX_LOOP_CHECKPOINT);
  const back = parseLoopCheckpoint(text, NOW);
  assert.deepEqual(back.iterations.map((i) => [!!i.dropped, i.action.length]), [[true, 0], [false, HTML.length], [false, 400_000], [false, 400_000], [false, 400_000], [false, 4]]);
  const tight = JSON.parse(packLoopCheckpoint(cp({ iterations: rounds, spent: 1 }), 5000));
  assert.deepEqual(tight.iterations.map((i) => i.action !== ""), [false, true, false, false, false, true]);
  assert.equal(packLoopCheckpoint(cp({ iterations: [round(1, { action: big })] }), 5000), null, "nothing useful fits");
});

test("too big, too old, from the future or another version is refused", () => {
  assert.ok(parse(cp()));
  assert.equal(parse(cp({ iterations: [round(1, { action: "x".repeat(MAX_LOOP_CHECKPOINT) })] })), null);
  assert.ok(parse(cp({ savedAt: NOW - MAX_LOOP_AGE })));
  assert.equal(parse(cp({ savedAt: NOW - MAX_LOOP_AGE - 1 })), null);
  assert.equal(parse(cp({ savedAt: NOW + 3_600_000 })), null);
  assert.equal(parse(cp({ v: 2 })), null);
  for (const raw of [null, undefined, "", "{", "[]", "null", "1", cp()]) assert.equal(parseLoopCheckpoint(raw, NOW), null);
});

test("one bad field anywhere refuses the whole checkpoint", () => {
  const inputs = (o) => cp({ inputs: { ...cp().inputs, ...o } });
  const judge = (o) => inputs({ judge: { ...cp().inputs.judge, ...o } });
  const second = (o) => cp({ iterations: [round(1), round(2, o), round(3)] });
  const bad = {
    id: cp({ id: "<b>" }), owner: cp({ owner: 5 }), busy: cp({ busy: "no" }), beatAt: cp({ beatAt: null }),
    phase: cp({ phase: "done" }), "no rounds": cp({ iterations: [] }), "rounds not a list": cp({ iterations: { length: 1 } }),
    "more rounds than asked": inputs({ maxIters: 2 }), "nothing left but says round": inputs({ maxIters: 3 }),
    "endless rounds": inputs({ maxIters: 1e9 }), "half a round": inputs({ maxIters: 4.5 }), objective: inputs({ objective: " " }),
    cap: inputs({ priceCapUsd: -1 }), "cap as text": inputs({ priceCapUsd: "1" }), stopOnPass: inputs({ stopOnPass: 1 }),
    "no judge": inputs({ judge: null }), judge: judge({ model: 3 }), threshold: judge({ jevThreshold: 2 }),
    spent: cp({ spent: -1 }), "spent less than the rounds cost": cp({ spent: 0.2 }), "spent null": cp({ spent: null }),
    order: second({ n: 3 }), action: second({ action: null }), cost: second({ costUsd: -5 }), verdict: second({ verdict: { pass: "true", reason: "" } }),
    votes: second({ votes: [{ name: "x" }] }), defects: second({ defects: [{ severity: "huge", issue: "x" }] }), dropped: second({ dropped: true }), "round missing": cp({ iterations: [round(1), null] }),
  };
  for (const [name, v] of Object.entries(bad)) assert.equal(parse(v), null, name);
});

test("fields that do not belong are not carried along, a key least of all", () => {
  const back = parse({ ...cp(), apiKey: "sk-x", inputs: { ...cp().inputs, keys: { a: "sk-x" } }, iterations: [round(1, { html: "sk-x" })] });
  assert.doesNotMatch(JSON.stringify(back), /sk-x/);
});

test("a beat adds what was spent since, only to its own run, and never lowers it", () => {
  const beat = (o) => parseLoopBeat(JSON.stringify({ id: "run_1", owner: "tab_b", at: NOW + 5, spent: 0.5, busy: true, ...o }));
  const seen = withBeat(cp(), beat());
  assert.deepEqual([seen.owner, seen.beatAt, seen.spent, seen.busy], ["tab_b", NOW + 5, 0.5, true]);
  assert.equal(withBeat(cp(), beat({ spent: 0 })).spent, 0.42);
  assert.deepEqual(withBeat(cp(), beat({ id: "run_2" })), cp());
  assert.deepEqual(withBeat(cp(), null), cp());
  for (const o of [{ spent: -1 }, { at: "now" }, { busy: 1 }, { owner: "" }]) assert.equal(beat(o), null);
});

test("a run belongs to another tab only while that tab is heard from", () => {
  const at = (age, owner = "b") => heldElsewhere({ owner, at: NOW - age }, "a", NOW);
  assert.deepEqual([at(0), at(15_000), at(15_001), at(NOW), at(0, "a"), at(-3_600_000)], [true, true, false, false, false, false]);
});

test("the offer says where it stopped, what it spent and what is not known", () => {
  assert.deepEqual(describeStopped(cp()), { text: "This loop stopped after round 3 of 8. $0.42 spent.", note: null, action: "Resume from round 4" });
  const unpriced = parse(cp({ iterations: [round(1), round(2, { priceUnknown: true }), round(3)] }));
  assert.match(describeStopped(unpriced).text, /\$0\.42 spent, part of it at a price that is not known\./);
  assert.match(describeStopped(cp({ busy: true })).note, /^Round 4 was cut off.*not known/);
  const f = describeStopped(cp({ phase: "final", busy: true, spent: 0.0042 }));
  assert.equal(f.text, "This loop stopped before its final pass, after round 3 of 8. $0.0042 spent.");
  assert.match(f.note, /^The final pass was cut off/);
  assert.equal(f.action, "Resume the final pass");
});
