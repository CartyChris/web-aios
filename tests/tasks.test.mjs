/* Tasks: the done column, entry in plain words, repeats, tags and search. */
process.env.TZ = "America/New_York";
import test from "node:test";
import assert from "node:assert/strict";
import { doneColumn, matchesSearch, moveTask, nextDate, parseEntry, parseTask, readColumns, readTasks, ringing, tagList, takeTags } from "../.test-build/tasks.js";

const at = (...a) => new Date(...a).getTime(), NOW = new Date(2026, 2, 4, 10); // a Wednesday
const say = (ms) => { const d = new Date(ms); return d.getHours() === 23 ? `${d.getMonth() + 1}/${d.getDate()}` : `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`; };
const col = (id, name = id) => ({ id, name, wip: 0 }), COLS = [col("todo"), col("doing"), col("done")];
const task = (o) => ({ id: "a", title: "Water plants", notes: "", column: "todo", priority: "med", createdAt: 1, tags: [], ...o });

test("done stays done after another column is added behind it", () => {
  assert.equal(doneColumn([...COLS, col("later")]), "done");
  assert.equal(doneColumn([col("x"), col("y", "Finished"), col("z")]), "y"); assert.equal(doneColumn([col("x"), col("z")]), "z"); assert.equal(doneColumn([]), undefined);
});
test("tags are taken from the start of a word, never out of a link or a number", () => {
  assert.deepEqual(takeTags("Read https://x.dev/docs#install #to-do and #Été"), { text: "Read https://x.dev/docs#install and", tags: ["to-do", "Été"] });
  assert.deepEqual(takeTags("fix #12 in C# #Work #work"), { text: "fix #12 in C#", tags: ["Work"] });
  assert.deepEqual(takeTags("see #a/b"), { text: "see #a/b", tags: [] }); assert.deepEqual(takeTags("milk #home, eggs"), { text: "milk , eggs", tags: ["home"] });
});
test("entry in plain words", () => {
  const e = (s) => { const x = parseEntry(s, NOW); return [x.title, x.due && say(x.due), x.repeat, x.rule]; };
  assert.deepEqual(e("tomorrow 5pm call Sam"), ["call Sam", "3/5 17:00", "none", undefined]); assert.deepEqual(e("report fri"), ["report", "3/6", "none", undefined]);
  assert.deepEqual(e("water plants every day 9am"), ["water plants", "3/5 9:00", "daily", undefined]); assert.deepEqual(e("walk every day"), ["walk", "3/4", "daily", undefined]);
  assert.deepEqual(e("bins every 2 weeks on friday"), ["bins", "3/6", "weekly", { every: 2 }]); assert.deepEqual(e("bins every other friday 7:30"), ["bins", "3/6 7:30", "weekly", { every: 2 }]);
  assert.deepEqual(e("gym every mon, wed and fri 6pm"), ["gym", "3/4 18:00", "weekly", { days: ["MO", "WE", "FR"] }]);
  assert.deepEqual(e("standup every weekday 9am"), ["standup", "3/5 9:00", "weekdays", undefined]); assert.deepEqual(e("rent every month 2026-04-01"), ["rent", "4/1", "monthly", undefined]);
  assert.deepEqual(e("review every item"), ["review every item", null, "none", undefined]); assert.deepEqual(e("every day"), ["every day", "3/4", "daily", undefined]);
  const t = parseTask("#garden water plants every sunday !high", NOW); assert.deepEqual([t.title, t.tags, t.priority, say(t.due)], ["water plants", ["garden"], "high", "3/8"]);
});
test("the next date is after now, however late the last one was", () => {
  const next = (due, repeat, rule, now = NOW.getTime()) => say(nextDate({ due, repeat, rule }, now));
  assert.equal(next(at(2026, 2, 1, 9), "daily"), "3/5 9:00"); assert.equal(next(at(2026, 2, 6, 9), "weekly"), "3/13 9:00");
  assert.equal(next(at(2026, 0, 31, 9), "monthly", undefined, at(2026, 1, 1)), "3/31 9:00"); assert.equal(next(at(2026, 2, 7, 23, 59, 59, 999), "daily"), "3/8");
  assert.equal(next(at(2026, 2, 4, 18), "weekly", { days: ["MO", "WE", "FR"] }), "3/6 18:00"); assert.equal(nextDate({ due: 1 }, 5), null); assert.equal(nextDate({ repeat: "daily" }, 5), null);
});
test("finishing a repeating task leaves the next one; reopening takes it back", () => {
  const t = task({ due: at(2026, 2, 4, 9), dueHasTime: true, repeat: "daily", checklist: [{ id: "c", text: "roses", done: true }] });
  const after = moveTask([t], "a", { column: "done" }, COLS, NOW.getTime(), "b");
  assert.deepEqual(after.map((x) => [x.id, x.column, say(x.due)]), [["b", "todo", "3/5 9:00"], ["a", "done", "3/4 9:00"]]); assert.equal(after[0].checklist[0].done, false); assert.equal(after[0].nextId, undefined);
  // Moving it about inside Done makes no second copy.
  assert.equal(moveTask(after, "a", { column: "done", before: "b" }, COLS, 0, "c").length, 2);
  const back = moveTask(after, "a", { column: "todo" }, COLS, 0, "c"); assert.deepEqual(back, [t]);
  // A copy somebody has worked on is kept, and only that one goes on repeating.
  const kept = moveTask(after.map((x) => (x.id === "b" ? { ...x, notes: "use less" } : x)), "a", { column: "todo" }, COLS, 0, "c");
  assert.deepEqual(kept.map((x) => [x.id, x.repeat]), [["b", "daily"], ["a", undefined]]);
  assert.equal(moveTask([task({ due: 5 })], "a", { column: "done" }, COLS, 9, "b").length, 1); assert.equal(moveTask([t], "zz", { column: "done" }, COLS, 9, "b").length, 1);
  assert.deepEqual(moveTask([t, task({ id: "k" })], "k", { column: "todo", before: "a" }, COLS, 9, "b").map((x) => x.id), ["k", "a"]);
});
test("search and tags", () => {
  const t = task({ notes: "the roses too", tags: ["Garden"], checklist: [{ id: "c", text: "buy hose", done: false }] });
  for (const q of ["", "PLANT", "water roses", "hose", "#gard", "garden"]) assert.ok(matchesSearch(t, q), q);
  for (const q of ["water milk", "#water"]) assert.ok(!matchesSearch(t, q), q);
  assert.deepEqual(tagList([t, task({ tags: ["garden", "x"] })]), [{ tag: "Garden", count: 2 }, { tag: "x", count: 1 }]);
});
test("saved tasks: old ones load, broken ones are dropped, and only open timed ones ring", () => {
  const old = task({}); assert.deepEqual(readTasks([old, null, { id: 4 }, "x"]), [old]); assert.deepEqual(readTasks({}), []);
  assert.deepEqual(readTasks([{ ...old, tags: "x", due: "soon", repeat: "often", rule: { every: 2 }, priority: 9 }]), [old]);
  assert.equal(readColumns([], COLS), COLS); assert.equal(readColumns([col("q")], COLS).length, 1);
  const timed = { due: 5, dueHasTime: true };
  assert.deepEqual(ringing([task(timed), task({ ...timed, column: "done" }), task({ ...timed, archivedAt: 1 }), task({ due: 5 })], COLS).length, 1);
});
