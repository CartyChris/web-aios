/* Calendar, weather, paint and beats: the parts that can be wrong without anyone noticing. */
process.env.TZ = "America/New_York";
import test from "node:test";
import assert from "node:assert/strict";
import * as C from "../.test-build/calendar.js";
import * as W from "../.test-build/weather.js";
import * as P from "../.test-build/paint.js";
import * as B from "../.test-build/beats.js";

const at = (...a) => new Date(...a).getTime();
const ev = (o) => ({ id: "a", title: "T", start: at(2026, 2, 6, 9), end: at(2026, 2, 6, 10), allDay: false, repeat: "none", color: 0, remind: null, ...o });

test("calendar: a daily 9:00 stays at 9:00 across the clock change (8 March 2026)", () => {
  const o = C.occurrences([ev({ repeat: "daily" })], at(2026, 2, 6), at(2026, 2, 11));
  assert.deepEqual(o.map((x) => [new Date(x.start).getDate(), new Date(x.start).getHours()]), [[6, 9], [7, 9], [8, 9], [9, 9], [10, 9]]);
});
test("calendar: repeats", () => {
  const days = (e, a, b) => C.occurrences([e], a, b).map((x) => { const d = new Date(x.start); return `${d.getMonth() + 1}/${d.getDate()}`; });
  assert.deepEqual(days(ev({ repeat: "weekdays" }), at(2026, 2, 6), at(2026, 2, 11)), ["3/6", "3/9", "3/10"]);
  assert.deepEqual(days(ev({ repeat: "weekly" }), at(2027, 0, 1), at(2027, 0, 20)), ["1/1", "1/8", "1/15"]);
  // The 31st only happens in months that have one, and a leap day only in leap years.
  assert.deepEqual(days(ev({ start: at(2026, 0, 31, 9), end: at(2026, 0, 31, 10), repeat: "monthly" }), at(2026, 0, 1), at(2026, 6, 1)), ["1/31", "3/31", "5/31"]);
  assert.equal(C.occurrences([ev({ start: at(2028, 1, 29), end: at(2028, 1, 29), allDay: true, repeat: "yearly" })], at(2029, 0, 1), at(2033, 0, 1)).length, 1);
  // One that started before the window but is still going is in it; one before its own start is not.
  assert.equal(C.occurrences([ev({ end: at(2026, 2, 9) })], at(2026, 2, 8), at(2026, 2, 9)).length, 1);
  assert.equal(C.occurrences([ev({ repeat: "daily" })], at(2026, 1, 1), at(2026, 2, 6)).length, 0);
});
test("calendar: the month grid and overlaps", () => {
  const g = C.monthGrid(2026, 11, 1); assert.equal(g.length, 42); assert.equal(g[0].getDay(), 1); assert.ok(g.some((d) => d.getMonth() === 11 && d.getDate() === 31));
  const o = (a, b) => ({ ev: ev({}), start: a, end: b }), c = C.columns([o(0, 10), o(5, 15), o(10, 20), o(30, 40)]);
  assert.deepEqual(c.map((x) => [x.col, x.of]), [[0, 2], [1, 2], [0, 2], [0, 1]]);
});
test("calendar: a file written here reads back the same, and foreign ones are read", () => {
  const list = [ev({ title: "Lunch, with; Sam \\ co", notes: "line one\nline two ".repeat(9).trim(), repeat: "weekly", remind: 15 }), ev({ allDay: true, start: at(2026, 2, 6), end: at(2026, 2, 8), title: "Trip" })];
  const text = C.writeIcs(list, "20260101T000000Z");
  assert.ok(text.split("\r\n").every((l) => Buffer.byteLength(l) <= 75));
  const back = C.readIcs(text);
  assert.deepEqual(back.events, list.map((e) => { const x = { ...e, notes: e.notes }; delete x.id; delete x.color; return x; }));
  const f = C.readIcs("BEGIN:VCALENDAR\nBEGIN:VEVENT\nDTSTART:20260306T140000Z\nSUMMARY:Z\nRRULE:FREQ=MONTHLY;BYDAY=2TU\nEND:VEVENT\nBEGIN:VEVENT\nSUMMARY:no date\nEND:VEVENT\nEND:VCALENDAR");
  assert.equal(new Date(f.events[0].start).getHours(), 9); assert.equal(f.simplified, 1); assert.equal(f.skipped, 1);
});
test("alarms ring next, never now or in the past", () => {
  const a = { id: "x", h: 7, m: 30, days: [], label: "", on: true }, fri = at(2026, 2, 6, 7, 30);
  assert.equal(C.nextRing(a, fri - 1), fri); assert.equal(C.nextRing(a, fri), at(2026, 2, 7, 7, 30));
  assert.equal(C.nextRing({ ...a, days: [1] }, fri), at(2026, 2, 9, 7, 30)); assert.equal(C.nextRing({ ...a, days: [5] }, fri), at(2026, 2, 13, 7, 30));
  assert.equal(C.nextRing({ ...a, on: false }, fri), null); assert.equal(C.spell(3_725_000), "1:02:05"); assert.equal(C.spell(61_001), "01:02");
});
test("weather: read, or refused, but never invented", () => {
  const f = W.readForecast({ current: { time: "2026-12-15T14:15", temperature_2m: -3.2, weather_code: 71, is_day: 1 }, hourly: { time: ["2026-12-15T13:00", "2026-12-15T14:00", "2026-12-15T15:00"], temperature_2m: [1, 2, 3], weather_code: [0, 95, 45] }, daily: { time: ["2026-12-15"], temperature_2m_max: [4], temperature_2m_min: [-6], weather_code: [3] } });
  assert.deepEqual([f.temp, f.sky, f.words, f.hours[0].temp, f.hours[0].sky, f.days[0].sky], [-3.2, "snow", "Light snow", 2, "storm", "cloud"]);
  assert.throws(() => W.readForecast({ error: true })); assert.deepEqual(W.readPlaces({}), []); assert.equal(W.compass(350), "N");
  assert.match(W.searchUrl("São Paulo&x=1"), /name=S%C3%A3o%20Paulo%26x%3D1$/);
});
test("paint: the bucket stops at lines and leaves no holes", () => {
  const w = 60, h = 40, px = new Uint8ClampedArray(w * h * 4).fill(255), set = (x, y) => px.set([0, 0, 0, 255], (y * w + x) * 4);
  for (let i = 10; i <= 30; i++) { set(i, 10); set(i, 30); set(10, i); set(30, i); }
  assert.equal(P.floodFill(px, w, h, 20, 20, [255, 0, 0, 255]), 19 * 19);
  assert.equal(P.floodFill(px, w, h, 0, 0, [0, 0, 255, 255]), w * h - 21 * 21);
  assert.equal(P.floodFill(px, w, h, 0, 0, [0, 0, 255, 255]), 0); assert.equal(P.floodFill(px, w, h, 99, 0, [1, 1, 1, 255]), 0);
  assert.deepEqual(P.hexToRgba("#ff8000"), [255, 128, 0, 255]); assert.equal(P.toHex(255, 128, 0), "#ff8000");
});
test("beats: time keeps, swing stays inside its step, files are real WAV", () => {
  assert.equal(B.barLength(120), 2); assert.equal(B.stepTime(4, 120, 0), 0.5); assert.ok(Math.abs(B.stepTime(16, 97, 0.5) - B.barLength(97)) < 1e-9);
  for (const s of [0, 0.5, 1]) for (let i = 0; i < 16; i++) assert.ok(B.stepTime(i + 1, 140, s) > B.stepTime(i, 140, s));
  const f = B.wav(new Float32Array([0, 1, -2]), new Float32Array(3), 44100), v = new DataView(f.buffer);
  assert.equal(f.length, 56); assert.equal(v.getUint32(4, true), 48); assert.equal(v.getInt16(48, true), 32767); assert.equal(v.getInt16(52, true), -32768);
  assert.equal(B.readBeat({ grid: [[9, "x", 1]], bpm: 9999 }).bpm, 220); assert.deepEqual(B.readBeat({ grid: [[9, "x", 1]] }).grid[0].slice(0, 4), [2, 0, 1, 0]); assert.equal(B.readBeat("x"), null);
  for (const p of B.PRESETS) assert.ok(p.grid.length === 8 && p.grid.flat().some(Boolean), p.name);
});
import * as Doc from "../.test-build/paint-doc.js";
test("paint: a window comes back to its own picture, a new one to the last, a second one starts blank", () => {
  const saved = [{ id: "a", at: 1 }, { id: "b", at: 9 }, { id: "c", at: 5 }];
  assert.equal(Doc.pickDrawing(saved, "a", 2), "a");
  assert.equal(Doc.pickDrawing(saved, undefined, 0), "b");
  assert.equal(Doc.pickDrawing(saved, undefined, 1), null);
  assert.equal(Doc.pickDrawing(saved, "gone", 0), null, "someone else's picture is not shown in its place");
  assert.equal(Doc.pickDrawing([], undefined, 0), null);
});
test("paint: the oldest pictures go first, and never one that is open", () => {
  const saved = Array.from({ length: Doc.MAX_DRAWINGS + 3 }, (_, i) => ({ id: `d${i}`, at: i }));
  assert.deepEqual(Doc.surplus(saved, new Set(["d1"])), ["d2", "d0"]);
  assert.deepEqual(Doc.surplus(saved.slice(3), new Set()), []);
});
test("paint: only a picture that fits goes to Files, and only pictures are opened", () => {
  assert.equal(Doc.tooBigForFiles("x".repeat(1000)), null);
  assert.match(Doc.tooBigForFiles("x".repeat(2_300_000)), /2\.3 MB/);
  assert.ok(Doc.isPicture("data:image/png;base64,AA"));
  for (const no of ["data:image/svg+xml;base64,AA", "https://x.test/a.png", "data:text/html,hi", ""]) assert.equal(Doc.isPicture(no), false, no);
});
test("beats: a file comes back as it was, twice is once, and a taken name gets a number", () => {
  const mine = [B.PRESETS[0], { ...B.PRESETS[1], swing: 0.5 }];
  assert.deepEqual(B.readBeatFile(B.beatFile(mine)), mine);
  assert.deepEqual(B.readBeatFile(JSON.stringify(B.PRESETS[2])), [B.PRESETS[2]]);
  for (const no of ["", "{", "null", "3", "[]", '{"beats":7}', '{"beats":[{"grid":1}]}']) assert.deepEqual(B.readBeatFile(no), [], no);
  assert.equal(B.addBeats(mine, mine).saved.length, 2);
  const r = B.addBeats(mine, [{ ...mine[0], bpm: 90 }, { ...mine[0], bpm: 91 }]);
  assert.deepEqual(r.saved.map((b) => b.name), ["House", "Boom bap", "House 2", "House 3"]);
  const many = Array.from({ length: B.MAX_BEATS - 1 }, (_, i) => ({ ...mine[0], name: `n${i}` }));
  assert.deepEqual([B.addBeats(many, mine).saved.length, B.addBeats(many, mine).full], [B.MAX_BEATS, 1]);
});

test("weather: day and night follow the place's own sunrise and sunset", async () => {
  const { sunUp } = await import("../.test-build/weather.js");
  const days = [{ date: "2026-12-29", sunrise: "2026-12-29T08:06", sunset: "2026-12-29T15:58" }, { date: "2026-12-30", sunrise: "", sunset: "" }];
  assert.equal(sunUp("2026-12-29T12:00", days), true);
  assert.equal(sunUp("2026-12-29T17:00", days), false, "dark at five in a London winter");
  assert.equal(sunUp("2026-12-29T07:00", days), false);
  assert.equal(sunUp("2026-12-30T12:00", days), true, "no sunrise given: by the hour");
});
