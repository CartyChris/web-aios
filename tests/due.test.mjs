/* What rings, and what is reported as missed after Web-AIOS was closed. */
process.env.TZ = "America/New_York";
import test from "node:test";
import assert from "node:assert/strict";
import { LATE, dueBetween, missed, nextDue } from "../.test-build/due.js";

const at = (...a) => new Date(...a).getTime();
const none = { alarms: [], timers: [], events: [], tasks: [] };
const ev = (o) => ({ id: "e", title: "Dentist", start: at(2026, 2, 6, 9), end: at(2026, 2, 6, 10), allDay: false, repeat: "none", color: 0, remind: 15, ...o });
const alarm = (o) => ({ id: "a", h: 7, m: 30, days: [], label: "Up", on: true, ...o });
const when = (ms) => { const d = new Date(ms); return `${d.getDate()}th ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`; };

test("each kind is due once, after the last check and up to now", () => {
  const s = { alarms: [alarm()], timers: [{ id: "t", label: "", end: at(2026, 2, 6, 8) }, { id: "p", label: "", end: null }], events: [ev()], tasks: [{ id: "k", title: "Post", due: at(2026, 2, 6, 9) }] };
  const due = dueBetween(s, at(2026, 2, 6, 7), at(2026, 2, 6, 9));
  assert.deepEqual(due.map((d) => [d.kind, d.title, when(d.at)]), [["alarm", "Up", "6th 7:30"], ["timer", "Timer", "6th 8:00"], ["event", "Dentist", "6th 8:45"], ["task", "Post", "6th 9:00"]]);
  assert.equal(due[2].start, at(2026, 2, 6, 9));
  assert.deepEqual(dueBetween({ ...s, timers: [] }, at(2026, 2, 6, 9), at(2026, 2, 6, 10)), []);
});
test("an all-day event reminds at 9:00, on the day clocks change too, and a week ahead", () => {
  const day = (d, remind) => ev({ start: at(2026, 2, d), end: at(2026, 2, d), allDay: true, remind });
  assert.equal(dueBetween({ ...none, events: [day(6, 0)] }, at(2026, 2, 6, 8, 59), at(2026, 2, 6, 9))[0]?.at, at(2026, 2, 6, 9));
  assert.equal(dueBetween({ ...none, events: [day(8, 0)] }, at(2026, 2, 8), at(2026, 2, 8, 12))[0].at, at(2026, 2, 8, 9));
  assert.equal(dueBetween({ ...none, events: [day(20, 10080)] }, at(2026, 2, 13, 8), at(2026, 2, 13, 10)).length, 1);
});
test("the next moment is found however early the reminder is", () => {
  const now = at(2026, 2, 6, 8), far = now + 60_000;
  assert.equal(nextDue(none, now, far), far);
  assert.equal(nextDue({ ...none, events: [ev({ start: at(2026, 3, 6, 8, 0) + 30_000, end: at(2026, 3, 6, 9), remind: Math.round((at(2026, 3, 6, 8) - now) / 60_000) })] }, now, far), now + 30_000);
  assert.equal(nextDue({ ...none, tasks: [{ id: "k", title: "", due: now + 5000 }, { id: "old", title: "", due: 1 }] }, now, far), now + 5000);
});
test("missed: newest first, one line per thing, five at most, a week at most", () => {
  const now = at(2026, 2, 13, 12), from = at(2026, 1, 1);
  const tell = (s) => missed(dueBetween({ ...none, ...s }, from, now).filter((d) => now - d.at > LATE), now, when);
  assert.equal(tell({}), null);
  assert.deepEqual(tell({ events: [ev({ start: at(2026, 2, 12, 9), end: at(2026, 2, 12, 10) })] }), { title: "Missed while you were away", body: "Dentist (12th 9:00)" });
  assert.equal(tell({ alarms: [alarm({ days: [0, 1, 2, 3, 4, 5, 6] })] }).body, "Up (13th 7:30, 7 times)");
  // Nothing from before the week, but an old one-time alarm is still found, to be switched off.
  assert.equal(tell({ events: [ev({ start: at(2026, 2, 5, 9), end: at(2026, 2, 5, 9) })], alarms: [alarm()], tasks: [{ id: "k", title: "", due: at(2026, 2, 1) }], timers: [{ id: "t", label: "", end: at(2026, 2, 1) }] }), null);
  assert.equal(dueBetween({ ...none, alarms: [alarm()] }, from, now).length, 1);
  const tasks = Array.from({ length: 9 }, (_, i) => ({ id: `k${i}`, title: `T${i}`, due: at(2026, 2, 12, i) }));
  assert.deepEqual(tell({ tasks }), { title: "9 missed while you were away", body: "T8 (12th 8:00), T7 (12th 7:00), T6 (12th 6:00), T5 (12th 5:00), T4 (12th 4:00), and 4 more" });
});
test("the alarm clock remembers when it last looked, and starts from there", async () => {
  const { readFileSync } = await import("node:fs"), src = readFileSync(new URL("../src/kernel/alarms.ts", import.meta.url), "utf8");
  assert.match(src, /localStorage\.setItem\(SEEN/); assert.match(src, /checked = seen > 0 \? seen : Date\.now\(\)/);
});
