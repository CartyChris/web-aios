/* The tools that let an agent read and change the person's Calendar, Tasks and Memory Vault. The
 * pure half runs on a fixed clock in London; the live half runs on the real kernel stores. */
process.env.TZ = "Europe/London";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { canLoadKernel, loadKernel } from "./kernel-harness.mjs";
import { planDay, describeDayCall, undoChange, looksSecret, nextGap, MAX_LINES } from "../.test-build/day-tools.js";
import { DAY_TOOLS, DAY_TOOL_SPECS } from "../.test-build/day-tool-spec.js";
import { dshDayTools } from "../.test-build/dsh/daytools.js";
import { readMemories } from "../.test-build/vault.js";
import { DshContext } from "../.test-build/dsh/context.js";
import { runToolPipeline } from "../.test-build/dsh/loop.js";
import { approvalPlugin } from "../.test-build/dsh/policy.js";

const at = (y, m, d, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime();
const NOW = at(2027, 1, 4, 10); // a Monday
const COLS = [{ id: "todo", name: "To do", wip: 0 }, { id: "doing", name: "In progress", wip: 3 }, { id: "done", name: "Done", wip: 0 }];
const event = (p) => ({ id: "e1", title: "Standup", start: at(2027, 1, 5, 9), end: at(2027, 1, 5, 9, 30), allDay: false, repeat: "none", color: 0, remind: 15, ...p });
const task = (p) => ({ id: "t1", title: "Call Sam", notes: "", column: "todo", priority: "med", createdAt: 1, tags: [], ...p });
const data = (p = {}) => ({ events: [], tasks: [], columns: COLS, memories: [], now: NOW, newId: (k) => `new-${k}`, ...p });
const ok = (tool, args, d) => { const r = planDay(tool, args, data(d)); assert.ok(r.ok, r.error); return r; };
const no = (tool, args, d) => { const r = planDay(tool, args, data(d)); assert.equal(r.ok, false, `${tool} ${JSON.stringify(args)}`); return r.error; };
const start = (s, now = NOW) => ok("add_event", { title: "x", start: s }, { now }).change.events[0].start;

test("add_event: the question names every value, and the saved event is what it says", () => {
  const args = { title: "Dentist", start: "2027-01-05T09:00", end: "2027-01-05T09:30", repeat: "weekly", notes: "Bring\nthe card", remindMinutes: 60 };
  assert.equal(describeDayCall("add_event", args, data()), 'Add "Dentist" to your calendar on Tue 5 Jan, 09:00 to 09:30, repeating every week, with a reminder 1 hour before, and the notes "Bring the card".');
  const r = ok("add_event", args);
  assert.deepEqual(r.change.events, [{ id: "new-event", title: "Dentist", start: at(2027, 1, 5, 9), end: at(2027, 1, 5, 9, 30), allDay: false, repeat: "weekly", color: 0, remind: 60, notes: "Bring\nthe card" }]);
  assert.equal(r.text, "Added to the calendar: Tue 5 Jan 09:00-09:30 Dentist (id new-event) repeats weekly");
});

test("add_event: a date alone is all day, a time alone ends an hour later, and defaults are in the question", () => {
  assert.equal(ok("add_event", { title: "Trip", start: "5 jan", end: "7 jan" }).ask, 'Add "Trip" to your calendar on Tue 5 Jan to Thu 7 Jan, all day, with no reminder.');
  assert.equal(ok("add_event", { title: "Call", start: "tomorrow 3pm" }).ask, 'Add "Call" to your calendar on Tue 5 Jan, 15:00 to 16:00, with a reminder 15 minutes before.');
  assert.equal(ok("add_event", { title: "Call", start: "tomorrow 3pm", end: "3:20pm", remindMinutes: -1 }).ask, 'Add "Call" to your calendar on Tue 5 Jan, 15:00 to 15:20, with no reminder.');
  assert.match(no("add_event", { title: "x", start: "tomorrow", allDay: false }), /start needs a time/);
});

test("dates: what is read, and what is refused instead of half read", () => {
  const cases = [["2027-02-03T09:15", at(2027, 2, 3, 9, 15)], ["2027-02-03 09:15:00", at(2027, 2, 3, 9, 15)], ["2027-07-01T09:00:00Z", at(2027, 7, 1, 10)], ["2027-02-03T09:00+05:30", at(2027, 2, 3, 3, 30)],
    ["friday 2pm", at(2027, 1, 8, 14)], ["5 jan 9am", at(2027, 1, 5, 9)], ["January 5 at 9am", at(2027, 1, 5, 9)], ["Tue 5 Jan 09:00", at(2027, 1, 5, 9)], ["3rd of March 2028", at(2028, 3, 3)], ["jan 3", at(2028, 1, 3)], ["may 5", at(2027, 5, 5)], ["in 2 hours", NOW + 7_200_000]];
  for (const [s, want] of cases) assert.equal(start(s), want, s);
  assert.equal(start("jan 5", at(2026, 12, 29, 12)), at(2027, 1, 5), "over the new year");
  for (const s of ["2027-02-30T09:00", "2027-02-30", "2027-13-01", "31 feb", "tomorrow 13pm", "2027-01-05T25:00", "soonish", "next blue moon", "tomorrow 3pm with Sam", "tomorrow !high", "Mon 5 Jan", "0001-01-01", ""]) assert.ok(no("add_event", { title: "x", start: s }).length > 10, s);
  for (const s of [5, true, {}, ["2027-01-05"], null, undefined]) assert.match(no("add_event", { title: "x", start: s }), /start/);
});

test("arguments are untrusted: types, sizes, unknown names and hidden characters", () => {
  assert.match(no("add_event", { title: { a: 1 }, start: "tomorrow" }), /title must be text/);
  assert.match(no("add_event", { start: "tomorrow" }), /title is missing/);
  assert.match(no("add_event", { title: "x".repeat(201), start: "tomorrow" }), /201 characters/);
  assert.match(no("add_event", { title: "x", start: "tomorrow", rrule: "FREQ=DAILY" }), /no argument "rrule".*It takes title, start/);
  assert.match(no("add_event", { title: "x", start: "tomorrow", remindMinutes: "soon" }), /remindMinutes/);
  assert.match(no("add_event", { title: "x", start: "tomorrow", allDay: "maybe" }), /true or false/);
  assert.match(no("add_event", { title: "x", start: "tomorrow 3pm", end: "2pm" }), /not after start/);
  assert.match(no("add_event", "tomorrow"), /object of arguments/);
  assert.match(no("drop_table", {}), /no tool/);
  assert.match(no("add_event", { title: "x", start: "tomorrow" }, { events: Array.from({ length: 5000 }, (_, i) => event({ id: `${i}` })) }), /5000 events/);
  assert.equal(ok("add_event", { title: "Lunch\n\u202eTue 5 Jan\u0007 x", start: "tomorrow" }).change.events[0].title, "Lunch Tue 5 Jan x");
});

test("repeats in plain words, and a first date that is not one of them is refused", () => {
  assert.match(ok("add_event", { title: "Gym", start: "2027-01-07T18:00", repeat: "every mon and thu" }).ask, /repeating every week on Monday and Thursday/);
  assert.match(no("add_event", { title: "Gym", start: "2027-01-05T18:00", repeat: "every thu" }), /Tue 5 Jan is not a day that repeats every week on Thursday/);
  assert.match(no("add_event", { title: "Work", start: "2027-01-09T09:00", repeat: "weekdays" }), /Sat 9 Jan/);
  assert.match(ok("add_event", { title: "Pay", start: "2027-01-05", repeat: "every 2 weeks" }).ask, /every 2 weeks/);
  assert.match(no("add_event", { title: "x", start: "tomorrow", repeat: "sometimes" }), /repeat "sometimes"/);
});

test("add_event says what it clashes with, later repeats included, and not what only touches", () => {
  const events = [event(), event({ id: "e2", title: "Later", start: at(2027, 1, 12, 9), end: at(2027, 1, 12, 10) }), event({ id: "e3", title: "After", start: at(2027, 1, 5, 9, 30), end: at(2027, 1, 5, 10) }), event({ id: "e4", title: "Holiday", allDay: true, start: at(2027, 1, 5), end: at(2027, 1, 5) })];
  const { text } = ok("add_event", { title: "Dentist", start: "2027-01-05T09:00", end: "09:30", repeat: "weekly" }, { events });
  assert.match(text, /clashes with:\nTue 5 Jan 09:00-09:30 Standup \(id e1\)\nTue 12 Jan 09:00-10:00 Later \(id e2\)\nTell/);
  assert.doesNotMatch(text, /After|Holiday/);
});

test("list_events: eight days by default, repeats spelled out, other ranges, words, and at most 60 lines", () => {
  const events = [event({ repeat: "weekly", rule: { skip: [at(2027, 1, 12, 9)] } }), event({ id: "e2", title: "Trip", allDay: true, start: at(2027, 1, 11), end: at(2027, 1, 13) }), event({ id: "e3", title: "Party", start: at(2027, 1, 12, 20), end: at(2027, 1, 13, 1) }), event({ id: "old", title: "Audit", start: at(2026, 12, 10, 9), end: at(2026, 12, 10, 10) })];
  assert.equal(ok("list_events", {}, { events }).text, "2 events from Mon 4 Jan to Mon 11 Jan:\nTue 5 Jan 09:00-09:30 Standup (id e1) repeats every week, except 1 date\nMon 11 Jan to Wed 13 Jan all day Trip (id e2)");
  assert.match(ok("list_events", { from: "2027-01-12", to: "2027-01-12" }, { events }).text, /^2 events from Tue 12 Jan to Tue 12 Jan:[^]*Tue 12 Jan 20:00 to Wed 13 Jan 01:00 Party/);
  assert.match(ok("list_events", { from: "last month" }, { events }).text, /1 event from Tue 1 Dec 2026 to Thu 31 Dec 2026:\nThu 10 Dec 2026 09:00-10:00 Audit/);
  assert.match(ok("list_events", { query: "party", to: "2027-02-01" }, { events }).text, /^1 event .*"party"/);
  assert.match(ok("list_events", {}).text, /^No events from Mon 4 Jan to Mon 11 Jan/);
  assert.match(no("list_events", { from: "friday", to: "today" }), /before/);
  assert.match(no("list_events", { from: "2027-01-01", to: "2032-01-01" }), /two years/);
  assert.match(no("list_events", { from: "this week" }), /not a date/);
  const lines = ok("list_events", { to: "2027-06-01" }, { events: [event({ repeat: "daily" })] }).text.split("\n");
  assert.equal(lines.length, MAX_LINES + 1);
  assert.match(lines[0], /^148 events .* the first 60 shown:$/);
});

test("update_event: only what was asked changes, and the question says from what to what", () => {
  const events = [event({ notes: "old" }), event({ id: "e2" })];
  const r = ok("update_event", { id: "e1", title: "Sync", start: "friday" }, { events });
  assert.equal(r.ask, 'Change "Standup" in your calendar (Tue 5 Jan, 09:00 to 09:30): rename it to "Sync", move it to Fri 8 Jan, 09:00 to 09:30.');
  assert.deepEqual(r.change.events[0], { ...events[0], title: "Sync", start: at(2027, 1, 8, 9), end: at(2027, 1, 8, 9, 30) });
  assert.equal(r.change.events[1], events[1]);
  assert.equal(ok("update_event", { id: "e1", start: "10:00" }, { events }).change.events[0].start, at(2027, 1, 5, 10), "a time alone stays on its day");
  assert.equal("notes" in ok("update_event", { id: "e1", notes: "none" }, { events }).change.events[0], false);
  assert.match(ok("update_event", { id: "e1", remindMinutes: -1 }, { events }).ask, /set no reminder/);
  assert.match(ok("update_event", { id: "e1", allDay: true }, { events }).ask, /move it to Tue 5 Jan, all day/);
  assert.match(no("update_event", { id: "e1", title: "Standup" }, { events }), /Nothing to change/);
  assert.match(no("update_event", { id: "e1" }, { events }), /Nothing to change/);
  assert.match(no("update_event", { id: "zz", title: "x" }, { events }), /no event with the id "zz".*list_events/);
  assert.match(no("update_event", { id: "e1", title: "" }, { events }), /title is missing/);
  const series = [event({ repeat: "weekly", rule: { skip: [at(2027, 1, 12, 9)] } })];
  const later = ok("update_event", { id: "e1", start: "10:00" }, { events: series });
  assert.match(later.ask, /on every date it repeats\.$/);
  assert.deepEqual(later.change.events[0].rule.skip, [at(2027, 1, 12, 10)], "a cancelled date stays cancelled at the new time");
  assert.match(ok("update_event", { id: "e1", repeat: "none" }, { events: series }).ask, /stop repeating it/);
});

test("delete_event names what goes, repeats included", () => {
  const events = [event({ repeat: "weekly" }), event({ id: "e2" })], r = ok("delete_event", { id: "e1" }, { events });
  assert.equal(r.ask, 'Delete "Standup" (Tue 5 Jan, 09:00 to 09:30, repeating every week) and all its repeats from your calendar.');
  assert.deepEqual(r.change.events, [events[1]]);
});

test("list_tasks: open ones soonest first, by column, tag, due date and words", () => {
  const tasks = [task({ id: "a", title: "None" }), task({ id: "b", title: "Late", due: at(2027, 1, 3, 9), dueHasTime: true }), task({ id: "c", title: "Today", due: at(2027, 1, 5) - 1, tags: ["work"], priority: "high" }), task({ id: "d", title: "Week", due: at(2027, 1, 8, 9), dueHasTime: true, repeat: "weekly" }), task({ id: "e", title: "Finished", column: "done" }), task({ id: "f", title: "Gone", archivedAt: 1 })];
  const ids = (args) => [...ok("list_tasks", args, { tasks }).text.matchAll(/\(id (\w+)\)/g)].map((m) => m[1]).join("");
  assert.equal(ids({}), "bcda");
  assert.equal(ids({ due: "overdue" }), "b");
  assert.equal(ids({ due: "today" }), "c");
  assert.equal(ids({ due: "week" }), "cd");
  assert.equal(ids({ tag: "#Work" }), "c");
  assert.equal(ids({ column: "done" }), "e");
  assert.equal(ids({ query: "wee" }), "d");
  assert.match(ok("list_tasks", { due: "today" }, { tasks }).text, /^1 open task due today:\nToday \(id c\): due Mon 4 Jan, high priority, #work, in To do$/);
  assert.match(ok("list_tasks", {}, { tasks }).text, /Late \(id b\): due Sun 3 Jan at 09:00 \(overdue\)/);
  assert.match(no("list_tasks", { column: "Nope" }, { tasks }), /To do, In progress, Done/);
  assert.match(no("list_tasks", { due: "someday" }, { tasks }), /overdue, today or week/);
});

test("add_task and update_task", () => {
  const r = ok("add_task", { title: "Call Sam", due: "friday 5pm", tag: "work, home", priority: "medium", repeat: "weekly", notes: "About it" });
  assert.equal(r.ask, 'Add the task "Call Sam" to "To do", due Fri 8 Jan at 17:00, repeating every week, with medium priority, tagged #work #home, and the notes "About it".');
  assert.deepEqual(r.change.tasks[0], { id: "new-task", title: "Call Sam", notes: "About it", column: "todo", priority: "med", createdAt: NOW, tags: ["work", "home"], due: at(2027, 1, 8, 17), dueHasTime: true, repeat: "weekly" });
  assert.deepEqual([ok("add_task", { title: "x", due: "friday" }).change.tasks[0].due, ok("add_task", { title: "x", due: "friday" }).change.tasks[0].dueHasTime], [at(2027, 1, 9) - 1, false], "a day alone is not late until it is over");
  assert.match(no("add_task", { title: "x", repeat: "daily" }), /needs a due date/);
  assert.match(no("add_task", { title: "x", priority: "urgent" }), /low, med or high/);
  assert.match(no("add_task", { title: "x", tag: ["a b"] }), /cannot be a tag/);
  assert.match(no("add_task", { title: "x", tag: [1] }), /must be text/);
  const tasks = [task({ due: at(2027, 1, 8, 9), dueHasTime: true, repeat: "weekly", tags: ["work"] })];
  const u = ok("update_task", { id: "t1", due: "3pm", priority: "high", column: "in progress" }, { tasks });
  assert.equal(u.ask, 'Change the task "Call Sam": make it due Fri 8 Jan at 15:00, make it high priority, move it to "In progress".');
  assert.deepEqual([u.change.tasks[0].due, u.change.tasks[0].column], [at(2027, 1, 8, 15), "doing"]);
  const cleared = ok("update_task", { id: "t1", due: "none", tag: "none" }, { tasks });
  assert.match(cleared.ask, /clear its due date, stop repeating it, remove its tags/);
  assert.deepEqual(cleared.change.tasks[0], task());
  assert.match(no("update_task", { id: "t1" }, { tasks }), /Nothing to change/);
  assert.match(no("update_task", { id: "t1", title: "x" }, { tasks: [task({ archivedAt: 1 })] }), /no task with the id/);
});

test("complete_task: a repeating one leaves its next copy, and the question says when", () => {
  const tasks = [task({ due: at(2027, 1, 1, 9), dueHasTime: true, repeat: "weekly" })], r = ok("complete_task", { id: "t1" }, { tasks });
  assert.equal(r.ask, 'Mark the task "Call Sam" as done. It comes back on Fri 8 Jan at 09:00.');
  assert.deepEqual(r.change.tasks.map((t) => [t.id, t.column]), [["new-task", "todo"], ["t1", "done"]]);
  assert.deepEqual(undoChange(r.change.tasks, tasks, r.change.tasks), tasks);
  assert.match(no("complete_task", { id: "t1" }, { tasks: [task({ column: "done" })] }), /already done/);
});

const memory = (p) => ({ id: "m1", text: "Sam likes tea", kind: "fact", tags: [], ts: NOW, ...p });
test("recall ranks, limits and shows ids; remember adds once", () => {
  const memories = [memory(), memory({ id: "m2", text: "The boiler was serviced", tags: ["home"], ts: at(2026, 11, 2) }), memory({ id: "m3", text: "Buy milk" })];
  assert.match(ok("recall", { query: "when was the boiler serviced", limit: 1 }, { memories }).text, /of 3, best first.*\n- The boiler was serviced \(fact, Mon 2 Nov 2026, #home, id m2\)$/);
  assert.match(no("recall", { query: "x", limit: 500 }), /1 to 20/);
  assert.match(ok("recall", { query: "x" }).text, /empty/);
  const r = ok("remember", { text: "Sam is allergic to nuts #people", tags: "health, People" }, { memories });
  assert.equal(r.ask, 'Remember "Sam is allergic to nuts" in your Memory Vault, tagged #people #health.');
  assert.deepEqual(r.change.memories[0], { id: "new-memory", text: "Sam is allergic to nuts", kind: "note", tags: ["people", "health"], ts: NOW });
  assert.match(no("remember", { text: "sam likes  TEA" }, { memories }), /already has that \(id m1\)/);
});

test("remember refuses keys, passwords and card numbers, and does not repeat them", () => {
  // Made up, and split so that no scanner takes this file for a leak.
  const secrets = [`my key is ${"sk-"}proj-abc123def456ghi789jkl`, "The wifi password is hunter2", "password: swordfish", "Password for the router = Blue7horse", "card 4111 1111 1111 1111 exp 12/29", "4111-1111-1111-1111", "My PIN is 4821", "API_KEY=abcdef123456", `token ${"a1b2c3d4".repeat(5)}`, "https://x.test/?api_key=abcdef123456"];
  for (const s of secrets) { assert.ok(looksSecret(s), s); const e = no("remember", { text: s }); assert.match(e, /^Not saved/); assert.ok(!e.includes(s)); }
  assert.ok(looksSecret("the code is abcdefghijklm", ["abcdefghijklm"]), "a key in use, whatever it looks like");
  assert.ok(looksSecret("x", []) === false);
  assert.match(no("remember", { text: "fine", tags: `${"a1b2c3d4".repeat(5)}` }), /^Not saved/);
  for (const s of ["The password is kept in the blue notebook", "Use a password manager: it is 1Password", "maxTokens is 4000", "Call +44 20 7946 0958 after 3", "Order 1234567890123456", "The keyboard is a Keychron K2", "Pinned the map to the board on 12 May 2026", "https://docs.test/document/d/1a2b3c4d5e6f7g8h9i0j1a2b3c4d5e6f7g8h9i0j/edit"]) assert.equal(looksSecret(s), false, s);
});

test("day_brief: events, tasks, the next free hour and unfinished runs", () => {
  const events = [event({ start: at(2027, 1, 4, 10, 30), end: at(2027, 1, 4, 12) }), event({ id: "e2", title: "Review", start: at(2027, 1, 4, 13), end: at(2027, 1, 4, 14) })];
  const tasks = [task({ due: at(2027, 1, 2) - 1 }), task({ id: "t2", title: "Post", due: at(2027, 1, 5) - 1 }), task({ id: "t3", title: "Old", due: at(2027, 1, 2), column: "done" })];
  assert.equal(ok("day_brief", {}, { events, tasks, runs: ["Agent Loop: a plan (stopped)"] }).text, ["Mon 4 Jan, 10:00.", "Events today:", "- Mon 4 Jan 10:30-12:00 Standup (id e1)", "- Mon 4 Jan 13:00-14:00 Review (id e2)", "Overdue tasks:", "- Call Sam (id t1): due Fri 1 Jan (overdue), medium priority, in To do", "Tasks due today:", "- Post (id t2): due Mon 4 Jan, medium priority, in To do", "Next free hour or more between 09:00 and 18:00: Mon 4 Jan, 12:00 to 13:00.", "Unfinished runs:", "- Agent Loop: a plan (stopped)"].join("\n"));
  assert.deepEqual(nextGap([], at(2027, 1, 4, 17, 2)), { from: at(2027, 1, 5, 9), to: at(2027, 1, 5, 18) }, "too late today");
  assert.equal(nextGap([event({ start: at(2027, 1, 1), end: at(2027, 3, 1) })], NOW), null);
});

test("undo takes back the change alone: later edits and other items stay", () => {
  const before = [{ id: "a", n: 1, t: "x" }, { id: "b" }, { id: "c" }];
  const after = [{ id: "a", n: 2, t: "x", extra: 1 }, before[2], { id: "new" }];
  const now = [{ id: "a", n: 2, t: "edited since", extra: 1 }, { id: "z" }, before[2], after[2]];
  assert.deepEqual(undoChange(now, before, after), [{ id: "a", n: 1, t: "edited since" }, { id: "b" }, { id: "z" }, { id: "c" }]);
});

test("saved memories are checked on the way in, and good ones come back as they were", () => {
  const good = memory({ pinned: true, sources: ["a"] });
  assert.deepEqual(readMemories([good, null, 5, { id: 1, text: "x" }, { id: "x", text: "y", tags: "no", kind: "odd" }]), [good, { id: "x", text: "y", tags: [], kind: "note", ts: 0 }]);
  assert.deepEqual(readMemories("nope"), []);
});

test("the list has the shape of AGENT_TOOLS, and every writing tool asks", () => {
  assert.deepEqual(DAY_TOOLS.filter((t) => !t.sideEffect).map((t) => t.name), ["list_events", "list_tasks", "recall", "day_brief"]);
  for (const t of DAY_TOOL_SPECS) assert.deepEqual(t.args.map((a) => a.replace("?", "")).sort(), Object.keys(t.props).sort(), t.name);
  for (const t of dshDayTools(async () => "")) assert.equal(t.risk === "read", !DAY_TOOLS.find((x) => x.name === t.name).sideEffect, t.name);
  const rt = readFileSync(new URL("../src/lib/dsh/runtime.ts", import.meta.url), "utf8");
  assert.match(rt, /\.\.\.dshDayTools\(/);
  assert.match(rt, /args: inWords \?\? JSON/, "the person reads the sentence, not the ids");
});

/* ── The live stores ─────────────────────────────────────────────────────── */

const opts = { skip: canLoadKernel ? false : "needs Node 22.18 or later" };
const live = async () => {
  const [{ useAlarms }, { useTasks }, { useVault }, { useJobs }, { bus }, day] = await Promise.all(["alarms", "tasks", "vault", "jobs", "bus", "day-tools"].map(loadKernel));
  useAlarms.setState({ events: [] }); useTasks.setState({ tasks: [] }); useVault.setState({ memories: [] }); useJobs.setState({ jobs: [] }); bus.clear();
  const notes = []; bus.on("notify", (n) => notes.push(n));
  return { useAlarms, useTasks, useVault, useJobs, notes, ...day };
};

test("live: each change is one notice with an Undo that takes it back", opts, async () => {
  const { useAlarms, useTasks, useVault, useJobs, notes, runDayTool } = await live();
  assert.match(await runDayTool("add_event", { title: "Dentist", start: "tomorrow 9am" }), /^Added to the calendar/);
  assert.equal(useAlarms.getState().events.length, 1);
  assert.equal(notes.length, 1);
  assert.equal(notes[0].title, "Added Dentist");
  assert.match(notes[0].body, /By an agent\.$/);
  const undo = (n) => useJobs.getState().jobs.find((j) => j.id === n.jobId).actions[0];
  assert.equal(undo(notes[0]).label, "Undo");
  await runDayTool("add_task", { title: "Call Sam" });
  await runDayTool("remember", { text: "Sam likes tea" });
  assert.deepEqual([useTasks.getState().tasks.length, useVault.getState().memories.length], [1, 1]);
  undo(notes[0]).run();
  assert.deepEqual([useAlarms.getState().events.length, useTasks.getState().tasks.length], [0, 1], "only its own change");
  assert.equal(useJobs.getState().jobs.some((j) => j.id === notes[0].jobId), false, "and only once");
  assert.equal(notes.at(-1).title, "Undone: Added Dentist");
  await runDayTool("complete_task", { id: "nope" });
  assert.equal(notes.length, 4, "a refused call tells the person nothing");
  for (let i = 0; i < 15; i++) await runDayTool("add_task", { title: `t${i}` });
  assert.equal(useJobs.getState().jobs.length, 10, "old undos do not push running work off the list");
});

test("live: what runs is what the question said, however long the answer took", opts, async () => {
  const { useAlarms, describeDayCall: ask, runDayTool } = await live(), real = Date.now, args = { title: "Tea", start: "in 10 minutes" };
  try {
    Date.now = () => NOW; assert.match(ask("add_event", args), /10:10 to 11:10/);
    Date.now = () => NOW + 90_000; await runDayTool("add_event", args);
  } finally { Date.now = real; }
  assert.equal(useAlarms.getState().events[0].start, NOW + 600_000);
});

test("live: storage that refuses the change is said, and the change is not left on screen", opts, async () => {
  const { useTasks, notes, runDayTool } = await live(), set = useTasks.setState;
  try {
    useTasks.setState = (p) => { set(p); throw new Error("QuotaExceededError"); };
    assert.match(await runDayTool("add_task", { title: "x" }), /^Nothing was changed/);
  } finally { useTasks.setState = set; }
  assert.deepEqual([useTasks.getState().tasks, notes], [[], []]);
});

test("live: a key in a memory does not reach the model, and day_brief names what is waiting", opts, async () => {
  const { useVault, useJobs, runDayTool } = await live();
  useVault.setState({ memories: [memory({ text: `key ${"sk-"}proj-abc123def456ghi789jkl` })] });
  assert.match(await runDayTool("recall", { query: "key" }), /key \(secret\)/);
  useJobs.getState().start({ title: "Research run", kind: "agent", status: "blocked" });
  useJobs.getState().start({ title: "AIOS Chat: what is on today", kind: "agent" });
  localStorage.setItem("webaios.deepwork.v1", JSON.stringify({ state: { plans: [null, { goal: "Move house", stages: [{ id: "1", status: "verified" }, { id: "2", status: "pending" }] }] } }));
  const text = await runDayTool("day_brief", {});
  localStorage.removeItem("webaios.deepwork.v1");
  assert.match(text, /Unfinished runs:\n- Research run \(waiting for the user\)\n- Deep Work: Move house \(1 of 2 stages done\)$/);
});

test("DeepSeek Harness: a denied call changes nothing, an approved one does, a read does not ask", opts, async () => {
  const { useAlarms, useTasks, useVault, notes, dayCall } = await live();
  useAlarms.setState({ events: [event()] }); useTasks.setState({ tasks: [task()], columns: COLS });
  const asked = []; let answer = false;
  const ctx = new DshContext();
  ctx.plugin(approvalPlugin({ preset: () => "auto-read", approve: async (p) => { asked.push(p.name); return answer; } }));
  const tools = dshDayTools(async (n, a) => { const r = await dayCall(n, a, "DeepSeek Harness"); return { content: r.text, isError: r.isError }; });
  const call = (name, args) => runToolPipeline(ctx, { id: name, name, args: JSON.stringify(args) }, tools);
  const all = () => JSON.stringify([useAlarms.getState().events, useTasks.getState().tasks, useVault.getState().memories]), before = all();
  const writes = [["add_event", { title: "x", start: "tomorrow" }], ["update_event", { id: "e1", title: "y" }], ["delete_event", { id: "e1" }], ["add_task", { title: "x" }], ["update_task", { id: "t1", title: "y" }], ["complete_task", { id: "t1" }], ["remember", { text: "x" }]];
  for (const [n, a] of writes) { const r = await call(n, a); assert.deepEqual([r.isError, r.approval], [true, "denied"], n); }
  assert.equal(all(), before);
  assert.deepEqual([asked, notes], [writes.map(([n]) => n), []]);
  for (const [n, a] of [["list_events", {}], ["list_tasks", {}], ["recall", { query: "x" }], ["day_brief", {}]]) assert.equal((await call(n, a)).approval, "auto", n);
  answer = true;
  assert.equal((await call("delete_event", { id: "e1" })).approval, "approved");
  assert.equal(useAlarms.getState().events.length, 0);
  assert.match(notes[0].body, /By DeepSeek Harness\.$/);
  assert.equal((await call("delete_event", { id: "e1" })).isError, true);
});
