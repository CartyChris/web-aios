/* Automations: when they run, what they may spend, what is kept, and what is read back. */
process.env.TZ = "America/New_York";
import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_CAP_DAY, EMPTY_DRAFT, EVERY_DAY, LATE_MS, MAX_RUNS, WORKDAYS, afterRun, capNext, charged, draftProblem, fitTurns, fromDraft, isAutomation, missedNotice, nextRun, panelText,
  readTrigger, settle, slotState, spentOn, toDraft, toMatch, toWhen, whenText, withRun, woken,
} from "../.test-build/automations.js";
import { STARTERS } from "../.test-build/automation-starters.js";
import { decideFire, createDedupeLedger, isDue, newTrigger, parseSchedule, validateTrigger } from "../.test-build/harness/triggers.js";
import { planRestore } from "../.test-build/backup.js";

const at = (...a) => new Date(...a).getTime(), MIN = 60_000, HOUR = 3_600_000;
const sched = (m) => { const p = parseSchedule(m); assert.equal(p.ok, true, m); return p.schedule; };
const NOW = at(2026, 11, 29, 9, 0); // a Tuesday
const make = (d = {}, o = {}) => fromDraft({ ...EMPTY_DRAFT, name: "Plan", prompt: "Plan my day", ...d }, { id: "a", now: NOW, ...o });
const date = (w) => new Date(w).toISOString().slice(0, 16);

/* ── when ── */

test("a time is said in words, and goes to the trigger's own form and back", () => {
  for (const [when, match, words] of [
    [{ on: "days", days: EVERY_DAY, time: "08:00" }, "at:08:00", "Every day at 08:00"],
    [{ on: "days", days: WORKDAYS, time: "08:00" }, "at:08:00 MO,TU,WE,TH,FR", "Weekdays at 08:00"],
    [{ on: "days", days: [0, 1, 4], time: "18:30" }, "at:18:30 SU,MO,TH", "Mondays, Thursdays and Sundays at 18:30"],
    [{ on: "days", days: [5], time: "16:00" }, "at:16:00 FR", "Fridays at 16:00"],
    [{ on: "hours", hours: 1 }, "every:1h", "Every hour"],
    [{ on: "hours", hours: 5 }, "every:5h", "Every 5 hours"],
    [{ on: "once", at: "2027-01-05T08:00" }, "once:2027-01-05T08:00", "Once, 2027-01-05T08:00"],
    [{ on: "file", folder: "/Inbox" }, "/Inbox", "When a file in /Inbox changes"],
    [{ on: "event", event: "linux:on" }, "linux:on", "When Linux starts"],
    [{ on: "event", event: "my:event" }, "my:event", 'When the app event "my:event" happens'],
  ]) {
    const t = toMatch(when);
    assert.equal(t.match, match);
    assert.equal(whenText(t.kind, t.match, date), words);
    assert.deepEqual(toWhen(t.kind, t.match), when);
  }
  assert.equal(whenText("schedule", "every:15m", date), "Every 15 minutes");
  assert.equal(whenText("schedule", "every:2d", date), "Every 2 days");
  assert.equal(whenText("schedule", "nonsense", date), "No time set");
});

test("a day or a date that does not exist is no schedule", () => {
  for (const m of ["at:08:00 XX", "at:08:00 MO,", "once:2027-02-31T08:00", "once:2027-01-05T25:00", "once:tomorrow"]) assert.equal(parseSchedule(m).ok, false, m);
});

test("08:00 stays 08:00 when the clocks change", () => {
  const s = sched("at:08:00"), day = (d, h) => at(2027, 2, d, h);
  // New York goes forward on 14 March 2027 and back on 7 November.
  assert.deepEqual(slotState(s, day(13, 8), day(13, 9)), { state: "wait", next: day(14, 8) });
  assert.equal(day(14, 8) - day(13, 8), 23 * HOUR);
  assert.equal(slotState(s, at(2027, 10, 6, 8), at(2027, 10, 6, 9)).next - at(2027, 10, 6, 8), 25 * HOUR);
});

test("a time the clocks skip runs an hour later, and one that comes twice runs once", () => {
  const skipped = slotState(sched("at:02:30"), at(2027, 2, 13, 2, 30), at(2027, 2, 13, 12));
  assert.equal(skipped.next, at(2027, 2, 14, 3, 30));
  const twice = sched("at:01:30"), first = at(2027, 10, 7, 1, 30), second = first + HOUR;
  assert.equal(new Date(second).getHours(), 1, "the clock reads 01:30 again");
  assert.deepEqual(slotState(twice, at(2027, 10, 6, 1, 30), first), { state: "due", at: first });
  assert.deepEqual(slotState(twice, first, second), { state: "wait", next: at(2027, 10, 8, 1, 30) });
});

test("weekdays go over the weekend", () => {
  const fri = at(2027, 0, 1, 8);
  assert.deepEqual(slotState(sched("at:08:00 MO,TU,WE,TH,FR"), fri, fri + HOUR), { state: "wait", next: at(2027, 0, 4, 8) });
});

test("ten minutes late still runs, more is missed, and several missed ones count as one", () => {
  const s = sched("at:08:00"), slot = at(2026, 11, 29, 8), before = at(2026, 11, 28, 8);
  assert.deepEqual(slotState(s, before, slot), { state: "due", at: slot });
  assert.deepEqual(slotState(s, before, slot + LATE_MS), { state: "due", at: slot });
  assert.deepEqual(slotState(s, before, slot + LATE_MS + 1), { state: "missed", at: slot });
  assert.deepEqual(slotState(s, at(2026, 11, 20, 8), slot + HOUR), { state: "missed", at: slot });
  assert.equal(slotState(s, slot, slot + HOUR).state, "wait", "dealt with");
});

test("every few hours counts from when it was switched on, keeps its beat, and does not run at once", () => {
  const s = sched("every:3h");
  assert.deepEqual(slotState(s, NOW, NOW), { state: "wait", next: NOW + 3 * HOUR });
  assert.deepEqual(slotState(s, NOW, NOW + 3 * HOUR + MIN), { state: "due", at: NOW + 3 * HOUR });
  assert.deepEqual(slotState(s, NOW, NOW + 7 * HOUR), { state: "missed", at: NOW + 6 * HOUR });
});

test("a clock that was days ahead does not hold a schedule back", () => {
  const s = sched("every:1h");
  assert.deepEqual(slotState(s, NOW + 90 * 24 * HOUR, NOW), { state: "wait", next: NOW + HOUR });
  assert.equal(slotState(s, NOW + MIN, NOW).next, NOW + MIN + HOUR, "a small correction changes nothing");
});

test("once runs once, and is then off", () => {
  const t = make({ when: { on: "once", at: "2026-12-29T10:00" } }), slot = at(2026, 11, 29, 10);
  assert.equal(nextRun(t, NOW), slot);
  assert.deepEqual(slotState(sched(t.match), t.settledAt, slot), { state: "due", at: slot });
  const done = settle(t, slot);
  assert.equal(done.enabled, false);
  assert.equal(slotState(sched(t.match), slot, slot + HOUR).state, "wait");
  assert.equal(slotState(sched(t.match), slot, slot + HOUR).next, null);
  const again = fromDraft({ ...toDraft(done), when: { on: "once", at: "2026-12-30T10:00" } }, { id: "a", now: slot + HOUR, was: done });
  assert.equal(again.enabled, true, "a new date is waited for again");
});

test("the next run is shown past a missed one, and not for one that is off or has no time", () => {
  const t = { ...make(), settledAt: at(2026, 11, 28, 8) };
  assert.equal(nextRun(t, NOW), at(2026, 11, 30, 8));
  assert.equal(nextRun({ ...t, enabled: false }, NOW), null);
  assert.equal(nextRun(make({ when: { on: "file", folder: "/Inbox" } }), NOW), null);
});

test("what went by while it was switched off was not missed", () => {
  const t = { ...make(), settledAt: at(2026, 11, 1, 8), fails: 2 };
  assert.equal(slotState(sched(t.match), t.settledAt, NOW).state, "missed");
  const on = woken(t, NOW);
  assert.equal(slotState(sched(on.match), on.settledAt, NOW).state, "wait");
  assert.equal(on.fails, 0);
  const harness = newTrigger({ id: "h", createdAt: 1 });
  assert.equal(woken(harness, NOW), harness, "a harness trigger is left as it is");
});

test("the notice counts what was missed", () => {
  assert.deepEqual(missedNotice(["Plan"]), { title: "1 automation was due while the app was closed", body: "Plan" });
  assert.deepEqual(missedNotice(["Plan", "", "Tidy"]), { title: "3 automations were due while the app was closed", body: "Plan, Untitled and Tidy" });
});

/* ── the harness's own triggers ── */

test("a harness trigger keeps its old behaviour, and can use the new times", () => {
  const h = (match, lastFiredAt) => newTrigger({ id: "h", createdAt: 0, kind: "schedule", match, enabled: true, objectiveTemplate: "go", ...(lastFiredAt && { lastFiredAt }) });
  assert.equal(isAutomation(h("at:08:00")), false);
  assert.equal(isAutomation({ ...h("at:08:00"), action: { kind: "harness" } }), false);
  assert.equal(isDue(h("at:08:00"), NOW), true, "today's still arrives late");
  assert.equal(isDue(h("at:08:00 TU"), NOW), true);
  assert.equal(isDue(h("at:08:00 MO"), NOW), false, "yesterday's does not");
  assert.equal(isDue(h("at:08:00 TU", at(2026, 11, 29, 8, 1)), NOW), false);
  assert.equal(isDue(h("once:2026-12-29T08:00"), NOW), true);
  assert.equal(isDue(h("once:2026-12-29T08:00", NOW), NOW + 1), false);
  assert.equal(decideFire({ spec: h("at:08:00 TU"), kind: "schedule", signal: "", payload: {}, now: NOW, dedupeMs: 1, ledger: createDedupeLedger() }).fire, true);
});

/* ── the editor ── */

test("every starter is ready to save, except where it asks for the person's own words", () => {
  assert.equal(STARTERS.length, 6);
  for (const s of STARTERS) {
    const problem = draftProblem(s.draft, NOW);
    if (s.id === "web-watch") { assert.equal(problem, "Put your own words in place of [your topic]."); continue; }
    assert.equal(problem, null, s.id);
    assert.deepEqual(validateTrigger(fromDraft(s.draft, { id: "x", now: NOW })), { ok: true }, s.id);
  }
  assert.ok(STARTERS.some((s) => s.draft.does === "remind"));
});

test("a draft that could never run says what is wrong", () => {
  const p = (d) => draftProblem({ ...EMPTY_DRAFT, name: "x", prompt: "y", ...d }, NOW);
  assert.equal(p({}), null);
  assert.match(p({ name: " " }), /name/);
  assert.match(p({ prompt: "" }), /what it should do/);
  assert.match(p({ when: { on: "days", days: [], time: "08:00" } }), /at least one day/);
  assert.match(p({ when: { on: "days", days: [1], time: "" } }), /Pick a date and time/);
  assert.match(p({ when: { on: "hours", hours: 0.5 } }), /whole number/);
  assert.match(p({ when: { on: "once", at: "2026-12-29T08:59" } }), /has passed/);
  assert.match(p({ when: { on: "file", folder: "Inbox" } }), /starts with \//);
  assert.match(p({ when: { on: "event", event: "" } }), /Pick an app event/);
  for (const event of ["*", "notify", "span", "vfs:write"]) assert.match(p({ when: { on: "event", event } }), /Pick another event/);
  assert.match(p({ provider: "openai", model: "" }), /name of a model/);
  assert.match(p({ capRunUsd: 0 }), /more than 0/);
  assert.equal(p({ does: "remind", capRunUsd: 0 }), null, "a reminder spends nothing");
});

test("an edit keeps the history, and starts the clock again only for a new time", () => {
  const t = { ...withRun(make(), { id: "r", at: 1, how: "done", text: "x", costUsd: 0 }), settledAt: 5, fails: 2, waiting: { runId: "r", question: "q", checkpoint: {} } };
  const renamed = fromDraft({ ...toDraft(t), name: "Other" }, { id: "a", now: NOW + 1, was: t });
  assert.deepEqual([renamed.name, renamed.settledAt, renamed.runs.length, renamed.fails, renamed.waiting], ["Other", 5, 1, 0, undefined]);
  assert.equal(fromDraft({ ...toDraft(t), when: { on: "hours", hours: 2 } }, { id: "a", now: NOW + 1, was: t }).settledAt, NOW + 1);
  assert.deepEqual(toDraft(make({ provider: "openai", model: "m", saveTo: "none", notify: false })), { ...EMPTY_DRAFT, name: "Plan", prompt: "Plan my day", provider: "openai", model: "m", saveTo: "none", notify: false });
});

/* ── money ── */

const PRICE = { in: 1, out: 10, source: "table" };
const cap = (o) => capNext({ price: PRICE, sent: "x".repeat(4000), maxTokens: 4096, runUsd: 0, capRunUsd: 0.1, dayUsd: 0, capDayUsd: 0.5, ...o });
test("an answer may be only as long as the money left allows", () => {
  assert.deepEqual(cap({}), { maxTokens: 4096 });
  // $0.02 left, $0.001 for sending: $0.019 buys 1900 tokens.
  assert.deepEqual(cap({ runUsd: 0.08 }), { maxTokens: 1900 });
  assert.ok(cap({ dayUsd: 0.48 }).maxTokens <= 1900, "the day's limit counts too");
});
test("at a limit it stops and says which", () => {
  assert.match(cap({ runUsd: 0.1 }).stop, /limit of \$0\.10 for one run/);
  assert.match(cap({ runUsd: 0.0985 }).stop, /one run/, "too little left for an answer");
  assert.match(cap({ dayUsd: 0.5 }).stop, /limit of \$0\.50 for a day/);
  assert.match(cap({ sent: "x".repeat(4_000_000) }).stop, /Stopped at its limit/);
  assert.deepEqual(cap({ price: { in: 0, out: 0, source: "local" }, runUsd: 9, dayUsd: 9 }), { maxTokens: 4096 }, "a model on this computer is free");
});
test("the day's total starts again the next day", () => {
  const t = charged(charged(make(), "2026-12-29", 0.1), "2026-12-29", 0.2);
  assert.equal(spentOn(t, "2026-12-29"), 0.3);
  assert.equal(spentOn(t, "2026-12-30"), 0);
  assert.deepEqual(charged(t, "2026-12-30", 0.05).spent, { day: "2026-12-30", usd: 0.05 });
});

/* ── history ── */

const run = (i, o = {}) => ({ id: `r${i}`, at: i, how: "done", text: "y".repeat(6000), costUsd: 0.01, steps: ["one"], ...o });
test("the last 20 runs are kept, the newest whole and the rest short", () => {
  let t = make();
  for (let i = 1; i <= 25; i++) t = withRun(t, run(i));
  assert.equal(t.runs.length, MAX_RUNS);
  assert.deepEqual([t.runs[0].id, t.runs.at(-1).id], ["r25", "r6"]);
  assert.deepEqual(t.runs.slice(0, 4).map((r) => [r.text.length, !!r.steps]), [[4003, true], [4003, true], [4003, true], [303, false]]);
  assert.ok(JSON.stringify(t).length < 25_000);
  const same = withRun(t, run(25, { how: "failed", text: "no" }));
  assert.deepEqual([same.runs.length, same.runs[0].how], [MAX_RUNS, "failed"], "the end takes the place of the beginning");
});
test("three failures in a row switch it off, and a good run starts the count again", () => {
  const go = (t, how, i) => afterRun(t, run(i, { how }));
  let r = go(make(), "failed", 1); r = go(r.next, "failed", 2);
  assert.deepEqual([r.off, r.next.enabled], [false, true]);
  assert.deepEqual([go(r.next, "failed", 3).off, go(r.next, "failed", 3).next.enabled], [true, false]);
  r = go(r.next, "waiting", 3); r = go(r.next, "capped", 4);
  assert.equal(r.next.fails, 2, "waiting and a spending limit are not failures");
  r = go(r.next, "done", 5);
  assert.equal(go(r.next, "failed", 6).off, false);
});
test("a waiting conversation is made to fit without losing which tools ran", () => {
  const convo = [{ role: "user", content: "p".repeat(3000) }, { role: "assistant", content: '{"tool":"read_file","args":{"path":"/a"}}' }, { role: "user", content: `Result of read_file:\n${"z".repeat(200_000)}` }];
  const fit = fitTurns(convo);
  assert.deepEqual(fit.slice(0, 2), convo.slice(0, 2));
  assert.ok(fit[2].content.startsWith("Result of read_file:\n") && fit[2].content.length < 40_000);
  assert.deepEqual(fitTurns(convo.slice(0, 2)), convo.slice(0, 2));
});
test("a panel becomes text for a note", () => {
  assert.equal(panelText({ type: "checklist", items: [{ text: "Milk" }, { text: "Eggs", done: true }] }), "- [ ] Milk\n- [x] Eggs");
  assert.equal(panelText({ type: "table", columns: ["A", "B"], rows: [["1|2", "x\ny"]] }), "| A | B |\n| --- | --- |\n| 1\\|2 | x y |");
  assert.equal(panelText(undefined), "");
});

/* ── saved data ── */

test("a trigger saved before automations is read back untouched", () => {
  const old = newTrigger({ id: "t", createdAt: 1, kind: "event", match: "a:b", objectiveTemplate: "go", firedCount: 3, lastFiredAt: 9 });
  assert.equal(readTrigger(old), old);
});
test("a damaged automation is mended or left out", () => {
  for (const bad of [null, 1, {}, { ...make(), match: 5 }, { ...make(), kind: "x" }, { ...make(), action: { kind: "shell" } }]) assert.equal(readTrigger(bad), null);
  const t = readTrigger({ ...make(), enabled: "yes", capRunUsd: "1e9", capDayUsd: -4, fails: "x", spent: { day: 4 }, waiting: { runId: 1 }, runs: [{ id: "r", at: 1, how: "constructor" }, null, { id: "r", at: 2, how: "done", text: 4, costUsd: "9", note: "javascript:1", steps: [1, "a"] }] });
  assert.deepEqual([t.enabled, t.capRunUsd, t.capDayUsd, t.fails, t.spent, t.waiting], [false, 0.1, DEFAULT_CAP_DAY, 0, undefined, undefined]);
  assert.deepEqual(t.runs, [{ id: "r", at: 2, how: "done", text: "", costUsd: 0, steps: ["a"] }]);
  const good = JSON.parse(JSON.stringify(make()));
  assert.deepEqual(JSON.parse(JSON.stringify(readTrigger(good))), { ...good, runs: [] });
});
test("automations come back from a backup switched off, with nothing waiting", () => {
  const key = "webaios.triggers.v1", st = (state) => ({ state, version: 0 });
  const auto = { ...make(), enabled: true, missedAt: 1, waiting: { runId: "r", question: "q", checkpoint: {} } }, harness = newTrigger({ id: "h", createdAt: 1, enabled: true });
  const backup = { at: 1, stores: { [key]: st({ armed: true, triggers: [auto, harness] }) }, frames: [], paint: [], left: {}, bad: 0 };
  const { armed, triggers } = JSON.parse(planRestore(backup, new Set(["agents"]), () => st({ armed: true }))[key]).state;
  assert.equal(armed, true, "this browser's own switch");
  assert.deepEqual(triggers.map((t) => [t.id, t.enabled, "waiting" in t, "missedAt" in t]), [["a", false, false, false], ["h", true, false, false]]);
});
