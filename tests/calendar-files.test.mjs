/* Calendar files and repeats: what other programs write, and what clocks do. */
process.env.TZ = "America/New_York";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as C from "../.test-build/calendar.js";

const at = (...a) => new Date(...a).getTime();
const ev = (o) => ({ id: "a", title: "T", start: at(2026, 2, 6, 9), end: at(2026, 2, 6, 10), allDay: false, repeat: "none", color: 0, remind: null, ...o });
const file = (...events) => C.readIcs(["BEGIN:VCALENDAR", ...events.flatMap((l) => ["BEGIN:VEVENT", "SUMMARY:x", ...l, "END:VEVENT"]), "END:VCALENDAR"].join("\r\n"));
const ics = (...l) => file(l);
const full = (r, i = 0) => ({ id: "a", color: 0, ...r.events[i] });
const p = (n) => String(n).padStart(2, "0");
const say = (ms) => { const d = new Date(ms); return `${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };
const list = (r, from, to) => C.occurrences(r.events.map((e, i) => ({ id: String(i), color: 0, ...e })), from, to).map((o) => say(o.start));
const YEAR = [at(2026, 0, 1), at(2027, 0, 1)];

test("a daily 2:30 goes back to 2:30 the day after clocks skip it", () => {
  const o = C.occurrences([ev({ start: at(2026, 2, 6, 2, 30), end: at(2026, 2, 6, 3), repeat: "daily" })], at(2026, 2, 6), at(2026, 2, 11));
  assert.deepEqual(o.map((x) => say(x.start).slice(6)), ["02:30", "02:30", "03:30", "02:30", "02:30"]);
});
test("an event in the second 1:30 of an autumn night keeps its first date", () => {
  const start = at(2026, 10, 1, 1, 30) + 3_600_000;
  assert.equal(C.occurrences([ev({ start, end: start, repeat: "daily" })], at(2026, 10, 1), at(2026, 10, 3))[0].start, start);
});
test("a two-day all-day repeat keeps both days across fall back", () => {
  const o = C.occurrences([ev({ start: at(2026, 9, 25), end: at(2026, 9, 26), allDay: true, repeat: "weekly" })], at(2026, 10, 1), at(2026, 10, 3));
  assert.deepEqual([new Date(o[0].start).getDate(), new Date(o[0].end).getDate()], [1, 2]);
});
test("an all-day event is still on in the evening of its last day", () => {
  assert.equal(C.occurrences([ev({ start: at(2026, 2, 6), end: at(2026, 2, 6), allDay: true })], at(2026, 2, 6, 21), at(2026, 2, 7)).length, 1);
});

test("time zones: IANA, Windows names, a path in front, quotes and stray colons", () => {
  for (const z of ["America/Los_Angeles", "Pacific Standard Time", '"Pacific Standard Time"', "/mozilla.org/20050126_1/America/Los_Angeles"]) {
    const r = ics(`DTSTART;TZID=${z}:20260310T090000`, `DTEND;TZID=${z}:20260310T100000`);
    assert.equal(say(r.events[0].start), "03/10 12:00", z); assert.equal(r.zones, 0); assert.equal(r.events[0].end - r.events[0].start, 3_600_000);
  }
  // Unknown: taken as local time, and said.
  const r = ics("DTSTART;TZID=(UTC-05:00) Somewhere:20260310T090000");
  assert.equal(say(r.events[0].start), "03/10 09:00"); assert.equal(r.zones, 1); assert.match(C.importSummary(r).body, /taken as local time/);
  assert.equal(ics("DTSTART:20260310T090000").zones, 0);
});
test("a name that is no zone is not one", () => {
  assert.equal(C.zoneNamed("Nowhere/Land"), null); assert.equal(C.zoneNamed(""), null);
});
test("a meeting that repeats in another zone follows that zone's clocks and weekdays", () => {
  // London moves on 29 March, New York on 8 March: for three weeks the gap is four hours.
  const r = ics("DTSTART;TZID=Europe/London:20260302T090000", "DTEND;TZID=Europe/London:20260302T093000", "RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=6");
  assert.deepEqual(list(r, ...YEAR), ["03/02 04:00", "03/09 05:00", "03/16 05:00", "03/23 05:00", "03/30 04:00", "04/06 04:00"]);
  // Tuesday evening in Los Angeles is Wednesday here, and Google writes such things in UTC too.
  assert.deepEqual(list(ics("DTSTART;TZID=America/Los_Angeles:20260310T220000", "RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=2"), ...YEAR), ["03/11 01:00", "03/18 01:00"]);
  assert.deepEqual(list(ics("DTSTART:20260701T010000Z", "RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=2"), ...YEAR), ["06/30 21:00", "07/07 21:00"]);
});

test("repeat rules that can be held are held exactly", () => {
  const rule = (start, r, from = YEAR[0], to = YEAR[1]) => { const x = ics(`DTSTART:${start}T090000`, `RRULE:${r}`); assert.equal(x.simplified, 0, r); return list(x, from, to).map((s) => s.slice(0, 5)); };
  assert.equal(ics("DTSTART:20260310T090000", "RRULE:FREQ=WEEKLY;BYDAY=TU").events[0].repeat, "weekly");
  assert.equal(ics("DTSTART:20260309T090000", "RRULE:FREQ=WEEKLY;BYDAY=FR,MO,TH,TU,WE").events[0].repeat, "weekdays");
  assert.deepEqual(rule("20260309", "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TU,WE,TH,FR", at(2026, 2, 9), at(2026, 2, 28)), ["03/09", "03/10", "03/11", "03/12", "03/13", "03/23", "03/24", "03/25", "03/26", "03/27"]);
  assert.deepEqual(rule("20260309", "FREQ=WEEKLY;UNTIL=20260313T235959Z;BYDAY=MO,TU,WE,TH,FR"), ["03/09", "03/10", "03/11", "03/12", "03/13"]);
  assert.deepEqual(rule("20260309", "FREQ=DAILY;UNTIL=20260311"), ["03/09", "03/10", "03/11"]);
  assert.deepEqual(rule("20260309", "FREQ=DAILY;INTERVAL=10;COUNT=3"), ["03/09", "03/19", "03/29"]);
  assert.deepEqual(rule("20260113", "FREQ=MONTHLY;BYDAY=2TU;COUNT=4"), ["01/13", "02/10", "03/10", "04/14"]);
  assert.deepEqual(rule("20260130", "FREQ=MONTHLY;BYDAY=-1FR;COUNT=3"), ["01/30", "02/27", "03/27"]);
  assert.deepEqual(rule("20260113", "FREQ=MONTHLY;BYDAY=TU;BYSETPOS=2;COUNT=2"), ["01/13", "02/10"]);
  assert.deepEqual(rule("20260115", "FREQ=MONTHLY;BYMONTHDAY=15,-1;COUNT=4"), ["01/15", "01/31", "02/15", "02/28"]);
  assert.deepEqual(rule("20260213", "FREQ=MONTHLY;BYDAY=FR;BYMONTHDAY=13"), ["02/13", "03/13", "11/13"]);
  assert.deepEqual(rule("20261126", "FREQ=YEARLY;BYMONTH=11;BYDAY=4TH", YEAR[0], at(2029, 0, 1)), ["11/26", "11/25", "11/23"]);
  // The standard's own example of why the first day of the week matters.
  assert.deepEqual(rule("20260804", "FREQ=WEEKLY;INTERVAL=2;COUNT=4;BYDAY=TU,SU;WKST=MO"), ["08/04", "08/09", "08/18", "08/23"]);
  assert.deepEqual(rule("20260804", "FREQ=WEEKLY;INTERVAL=2;COUNT=4;BYDAY=TU,SU;WKST=SU"), ["08/04", "08/16", "08/18", "08/30"]);
  // Counted from the start, however far ahead one looks.
  assert.deepEqual(rule("20260101", "FREQ=DAILY;COUNT=40", at(2026, 1, 8)), ["02/08", "02/09"]);
});
test("repeat rules that cannot be held bring in one date and are said", () => {
  for (const r of ["FREQ=HOURLY", "FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1", "FREQ=YEARLY;BYWEEKNO=20", "FREQ=YEARLY;BYMONTH=1,7", "FREQ=YEARLY;BYDAY=20MO", "FREQ=DAILY;INTERVAL=0", "FREQ=DAILY;INTERVAL=2;BYDAY=MO", "FREQ=WEEKLY;BYDAY=FR", "FREQ=DAILY;UNTIL=soon", "nonsense"]) {
    const x = ics("DTSTART:20260309T090000", `RRULE:${r}`);
    assert.deepEqual([x.events[0].repeat, x.events[0].rule, x.simplified], ["none", undefined, 1], r);
  }
  const three = file(...[1, 2, 3].map(() => ["DTSTART:20260309T090000", "RRULE:FREQ=HOURLY"]));
  assert.deepEqual(C.importSummary(three), { title: "3 events added", body: "3 events repeat in a way this calendar cannot show; the first date of each was added." });
  assert.equal(C.importSummary(ics("DTSTART:20260309T090000")).body, undefined);
});

test("cancelled and moved dates of a series", () => {
  const r = file(
    ["UID:s", "DTSTART:20260309T090000", "RRULE:FREQ=DAILY;COUNT=6", "EXDATE:20260310T090000,20260311T090000"],
    ["UID:s", "RECURRENCE-ID:20260312T090000", "DTSTART:20260312T150000", "DTEND:20260312T160000"],
    ["UID:s", "RECURRENCE-ID:20260313T130000Z", "DTSTART:20260313T090000", "STATUS:CANCELLED"],
  );
  assert.deepEqual(list(r, ...YEAR), ["03/09 09:00", "03/12 15:00", "03/14 09:00"]); assert.equal(r.cancelled, 0);
  const days = ics("DTSTART;VALUE=DATE:20260309", "RRULE:FREQ=DAILY;COUNT=3", "EXDATE;VALUE=DATE:20260310");
  assert.deepEqual(list(days, ...YEAR), ["03/09 00:00", "03/11 00:00"]);
  // A series called off takes its moved dates with it.
  const off = file(["UID:s", "STATUS:CANCELLED", "DTSTART:20260309T090000", "RRULE:FREQ=DAILY"], ["UID:s", "RECURRENCE-ID:20260312T090000", "DTSTART:20260312T150000"], ["DTSTART:20260309T090000"]);
  assert.equal(off.events.length, 1); assert.match(C.importSummary(off).body, /1 event was cancelled and left out/);
  // Every date cancelled: nothing to show, so nothing invisible is stored.
  assert.equal(ics("DTSTART:20260309T090000", "RRULE:FREQ=DAILY;COUNT=1", "EXDATE:20260309T090000").events.length, 0);
  assert.equal(file(["UID:s", "RECURRENCE-ID;RANGE=THISANDFUTURE:20260312T090000", "DTSTART:20260312T150000"]).later, 1);
  assert.equal(ics("DTSTART:20260309T090000", "RDATE:20260401T090000").extra, 1);
});
test("lengths, folded lines, escapes and places", () => {
  const long = (...l) => { const e = ics("DTSTART:20260307T090000", ...l).events[0]; return (e.end - e.start) / 60_000; };
  assert.equal(long("DURATION:PT15M"), 15); assert.equal(long("DURATION:PT1H30M"), 90); assert.equal(long("DURATION:P1D"), 23 * 60); // 7 to 8 March
  assert.equal(long("DTEND:20260306T090000"), 0);
  const days = (...l) => { const e = ics("DTSTART;VALUE=DATE:20260307", ...l).events[0]; return [say(e.start), say(e.end)].map((x) => x.slice(0, 5)); };
  assert.deepEqual(days("DTEND;VALUE=DATE:20260310"), ["03/07", "03/09"]); assert.deepEqual(days("DURATION:P3D"), ["03/07", "03/09"]);
  assert.deepEqual(days(), ["03/07", "03/07"]); assert.deepEqual(days("DTEND;VALUE=DATE:20260307"), ["03/07", "03/07"]);
  const e = C.readIcs('BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nSUMMARY;X="a:b":Lun\r\n ch\\, with\\; Sam\\nand \\\\n\r\nLOCATION:Room 4\\, top\r\nDESCRIPTION:Bring\r\n\t it\r\nDTSTART:20260307T090000\r\nEND:VEVENT\r\nEND:VCALENDAR').events[0];
  assert.equal(e.title, "Lunch, with; Sam\nand \\n"); assert.equal(e.notes, "Bring it\nWhere: Room 4, top");
});
test("reminders", () => {
  const remind = (start, ...t) => { const r = ics(start, ...t.flatMap((x) => ["BEGIN:VALARM", ...(Array.isArray(x) ? x : [x]), "END:VALARM"])); return [r.events[0].remind, r.reminders]; };
  const timed = "DTSTART:20260309T090000", day = "DTSTART;VALUE=DATE:20260309";
  assert.deepEqual(remind(timed, "TRIGGER:-P1W"), [10080, 0]); assert.deepEqual(remind(timed, "TRIGGER:-P1DT2H"), [1560, 0]); assert.deepEqual(remind(timed, "TRIGGER:PT0S"), [0, 0]);
  assert.deepEqual(remind(timed, "TRIGGER;VALUE=DATE-TIME:20260309T124500Z"), [15, 0]);
  assert.deepEqual(remind(timed, "TRIGGER:PT10M"), [null, 1]); assert.deepEqual(remind(timed, "TRIGGER:-PT10M", "TRIGGER:-P1D"), [10, 1]);
  assert.deepEqual(remind(timed, ["ACTION:NONE", "TRIGGER;VALUE=DATE-TIME:19760401T005545Z"]), [null, 0]);
  // Files count an all-day reminder from midnight, this calendar from 9:00.
  assert.deepEqual(remind(day, "TRIGGER:-PT15H"), [1440, 0]); assert.deepEqual(remind(day, "TRIGGER:PT9H"), [0, 0]);
});
test("nonsense is refused, not guessed at", () => {
  for (const d of ["20261350T090000", "20260230", "2026", "", "20260309T990000"]) assert.equal(ics(`DTSTART:${d}`).skipped, 1, d);
  assert.deepEqual(C.readIcs("").events, []); assert.deepEqual(C.readIcs("BEGIN:VEVENT\nEND:VALARM\nDTSTART:20260309\n").events, []);
  const many = file(...Array.from({ length: C.MAX_EVENTS + 2 }, () => ["DTSTART:20260309T090000"]));
  assert.equal(many.events.length, C.MAX_EVENTS); assert.equal(many.over, 2);
});

test("what comes in goes out and comes back the same", () => {
  const r = file(
    ["DTSTART;TZID=Europe/London:20260302T090000", "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;WKST=SU;UNTIL=20260601T000000Z", "EXDATE;TZID=Europe/London:20260304T090000,20260330T090000", "BEGIN:VALARM", "TRIGGER:-PT15M", "END:VALARM"],
    ["DTSTART:20260302T090000Z", "DURATION:PT20M", "RRULE:FREQ=MONTHLY;BYDAY=1MO,-1MO;COUNT=5", "EXDATE:20260330T090000Z"],
    ["DTSTART:20260315T090000", "RRULE:FREQ=MONTHLY;BYMONTHDAY=15,-1;UNTIL=20260801"],
    ["DTSTART;VALUE=DATE:20260306", "DTEND;VALUE=DATE:20260309", "RRULE:FREQ=WEEKLY;UNTIL=20260401", "EXDATE;VALUE=DATE:20260313", "BEGIN:VALARM", "TRIGGER:PT9H", "END:VALARM"],
    ["DTSTART:20261126T090000", "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=4TH"],
    ["DTSTART:20260309T090000", "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;COUNT=3"],
    ["DTSTART:20260309T090000", "LOCATION:Here"],
  );
  assert.equal(r.simplified, 0); assert.equal(r.events.length, 7);
  const again = C.readIcs(C.writeIcs(r.events.map((e, i) => ({ id: String(i), color: 0, ...e })), "20260101T000000Z"));
  assert.deepEqual(again, r);
});
test("an event that says weekdays from a Saturday is written from the Monday", () => {
  const e = ev({ start: at(2026, 2, 7, 9), end: at(2026, 2, 7, 10), repeat: "weekdays" }), back = C.readIcs(C.writeIcs([e], "20260101T000000Z"));
  assert.equal(back.simplified, 0); assert.deepEqual(list(back, at(2026, 2, 1), at(2026, 2, 12)), C.occurrences([e], at(2026, 2, 1), at(2026, 2, 12)).map((o) => say(o.start)));
});

test("saved events: old ones load as they were, broken ones are mended or dropped", () => {
  const old = ev({ repeat: "weekly", notes: "n", remind: 15 });
  assert.deepEqual(C.readEvent(old), old);
  assert.equal(C.readEvent({ id: "x" }), null); assert.equal(C.readEvent(null), null); assert.equal(C.readEvent("x"), null);
  const bad = C.readEvent({ ...old, repeat: "sometimes", tz: "Moon/Base", color: "red", remind: "x", rule: { every: 0, days: ["XX", 4], monthDays: [40], count: -1, until: "x", skip: ["x"] } });
  assert.deepEqual([bad.repeat, bad.tz, bad.color, bad.remind, bad.rule], ["none", undefined, 0, null, undefined]);
  assert.equal(C.readRule({ skip: Array.from({ length: 9999 }, (_, i) => i) }).skip.length, C.MAX_SKIP);
});
test("moving a series to another hour keeps its cancelled dates and its last one", () => {
  const e = full(ics("DTSTART:20260309T090000", "RRULE:FREQ=DAILY;UNTIL=20260312T090000", "EXDATE:20260310T090000")), days = (x) => C.occurrences([x], ...YEAR).map((o) => say(o.start));
  assert.deepEqual(days(C.reshaped(e, { ...e, start: at(2026, 2, 9, 14), end: at(2026, 2, 9, 15) })), ["03/09 14:00", "03/11 14:00", "03/12 14:00"]);
  const day = C.dated(C.reshaped(e, { ...e, allDay: true }));
  assert.deepEqual(days(day), ["03/09 00:00", "03/11 00:00", "03/12 00:00"]);
  assert.deepEqual(days(C.dated(C.reshaped(day, { ...day, allDay: false, start: at(2026, 2, 9, 8), end: at(2026, 2, 9, 9) }))), ["03/09 08:00", "03/11 08:00", "03/12 08:00"]);
  assert.equal(C.reshaped(e, { ...e, title: "New" }).rule, e.rule);
});
test("every Windows zone name", async () => {
  const { readFileSync } = await import("node:fs"), names = [...readFileSync(new URL("../src/lib/recur.ts", import.meta.url), "utf8").matchAll(/"([^"]*(?:Standard Time[^"]*|Universal Time))": /g)].map((m) => m[1]);
  assert.ok(names.length > 60); assert.deepEqual(names.filter((n) => !C.zoneNamed(n)), []);
});
test("repeats in words", () => {
  const words = (start, r, ...x) => C.repeatText(full(ics(`DTSTART${start}`, `RRULE:${r}`, ...x)), (ms) => say(ms).slice(0, 5));
  assert.equal(words(":20260302T090000", "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR;COUNT=10"), "Every 2 weeks on Monday and Friday, 10 times");
  assert.equal(words(":20260310T090000", "FREQ=MONTHLY;BYDAY=2TU;UNTIL=20260601"), "Every month on the second Tuesday, until 06/01");
  assert.equal(words(";TZID=Europe/London:20260331T090000", "FREQ=MONTHLY;BYMONTHDAY=-1", "EXDATE;TZID=Europe/London:20260430T090000"), "Every month on the last day, except 1 date, on London time");
  assert.equal(words(";VALUE=DATE:20260310", "FREQ=DAILY;UNTIL=20260601"), "Every day, until 06/01");
});

/* Each zone in its own process: TZ is only read reliably at the start. */
const ZONES = ["America/New_York", "Europe/London", "Asia/Kolkata", "Australia/Lord_Howe", "America/Havana", "Pacific/Apia", "Africa/Cairo", "UTC"];
for (const tz of ZONES) test(`wall-clock times and dates hold all year in ${tz}`, () => {
  const code = `
    import * as C from ${JSON.stringify(new URL("../.test-build/calendar.js", import.meta.url).href)};
    import assert from "node:assert/strict";
    const from = new Date(2026, 0, 1).getTime(), to = new Date(2027, 0, 1).getTime(), base = { id: "a", title: "T", color: 0, remind: null };
    const timed = C.occurrences([{ ...base, start: new Date(2026, 0, 1, 9).getTime(), end: new Date(2026, 0, 1, 10).getTime(), allDay: false, repeat: "daily" }], from, to);
    assert.equal(timed.length, 365); assert.ok(timed.every((o) => new Date(o.start).getHours() === 9));
    const days = C.occurrences([{ ...base, start: from, end: new Date(2026, 0, 2).getTime(), allDay: true, repeat: "daily" }], from, to);
    assert.equal(days.length, 365);
    days.forEach((o, i) => { assert.equal(C.dayKey(new Date(o.start)), C.dayKey(new Date(2026, 0, 1 + i))); assert.equal(C.dayKey(new Date(o.end)), C.dayKey(new Date(2026, 0, 2 + i))); });
    // Saved in New York as 6 to 7 March; the numbers mean other days here, the dates do not.
    const moved = C.readEvent({ ...base, start: 1772773200000, end: 1772859600000, allDay: true, repeat: "none", dates: [Date.UTC(2026, 2, 6), Date.UTC(2026, 2, 7)] });
    assert.deepEqual([C.dayKey(new Date(moved.start)), C.dayKey(new Date(moved.end))], [20260306, 20260307]);
    const again = C.readIcs(C.writeIcs([moved, C.dated({ ...moved, repeat: "monthly" })], "20260101T000000Z"));
    assert.ok(again.events.every((e) => e.start === moved.start && e.end === moved.end));
    const mine = Intl.DateTimeFormat().resolvedOptions().timeZone, x = C.momentOf(Date.UTC(2026, 6, 1, 12), mine);
    assert.equal(x, new Date(2026, 6, 1, 12).getTime());
    for (let h = 0; h < 8760; h += 1) { const w = Date.UTC(2026, 0, 1, h); assert.equal(C.momentOf(w, mine), C.momentOf(w), new Date(w).toISOString()); }
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env, TZ: tz }, stdio: "pipe" });
});
