/* What an agent may read and change of the person's day: Calendar, Tasks and the Memory Vault.

   Arguments come from a model, so they are untrusted: every one is checked, and what cannot be
   read is answered with a sentence the model can act on, never guessed at. A change is planned
   here in full, and the question the person is asked is written from that plan, so what they
   approve is what is saved.

   PURE. The stores and the clock are handed in; kernel/day-tools.ts binds them. */

import { newSweep, sweepText } from "./backup-secrets";
import { dayAt, type Event, type Occurrence, type Repeat, type Rule } from "./calendar";
import { DAY_TOOL_SPECS, type DayToolName } from "./day-tool-spec";
import { dueBucket, parseQuickAdd, toLocalIso } from "./quickadd";
import { relevant } from "./recall";
import { dated, fits, occurrences, repeatText, reshaped, WEEKDAYS } from "./recur";
import { doneColumn, matchesSearch, moveTask, parseEntry, takeTags, type Column, type Task } from "./tasks";
import { parseQuery } from "./timeline";
import type { Memory } from "./vault";

export interface DayData {
  events: readonly Event[];
  tasks: readonly Task[];
  columns: readonly Column[];
  memories: readonly Memory[];
  /** Runs that are going, waiting or were cut off, in words. Only day_brief needs them. */
  runs?: readonly string[];
  now: number;
  newId: (kind: "event" | "task" | "memory") => string;
  /** The keys in use, so none of them is remembered. */
  known?: string[];
}
/** The whole new list of the one store that changes. */
export interface DayChange { events?: Event[]; tasks?: Task[]; memories?: Memory[] }
export type DayPlan =
  | { ok: true; text: string; change?: undefined }
  /** `ask` is the approval question, `text` the answer to the model, `notice` what the person is told afterwards. */
  | { ok: true; text: string; change: DayChange; ask: string; notice: { title: string; body: string } }
  | { ok: false; error: string };

type Args = Record<string, unknown>;
class Bad extends Error {}
const bad = (why: string): never => { throw new Bad(why); };

export const MAX_LINES = 60;
/** An agent in a loop must not fill the browser's storage. */
const MAX_ITEMS = 5000;
const HOUR = 3_600_000, MINUTE = 60_000, TITLE = 200, NOTES = 4000;

/* ── Words ────────────────────────────────────────────────────────────────── */

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = (ms: number, now: number) => { const d = new Date(ms), y = d.getFullYear(); return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}${y === new Date(now).getFullYear() ? "" : ` ${y}`}`; };
const clock = (ms: number) => toLocalIso(ms).slice(11);
const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();
/** One line, so a title cannot pass for another entry of a list or another part of a question. */
const flat = (s: string) => s.replace(/[\p{Cc}\p{Zl}\p{Zp}\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]+/gu, " ").replace(/\s+/g, " ").trim();
const clip = (s: string, n = 80) => (flat(s).length > n ? `${flat(s).slice(0, n - 3)}...` : flat(s));
const quote = (s: string) => `"${flat(s)}"`;
const many = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const lower = (s: string) => s[0].toLowerCase() + s.slice(1);

/** "Tue 5 Jan, 09:00 to 09:30" */
function span(e: Pick<Event, "start" | "end" | "allDay">, now: number): string {
  const one = sameDay(e.start, e.end);
  if (e.allDay) return one ? `${day(e.start, now)}, all day` : `${day(e.start, now)} to ${day(e.end, now)}, all day`;
  return one ? `${day(e.start, now)}, ${clock(e.start)} to ${clock(e.end)}` : `${day(e.start, now)} ${clock(e.start)} to ${day(e.end, now)} ${clock(e.end)}`;
}
type Repeating = Pick<Event, "repeat" | "rule" | "tz" | "allDay">;
/** "every 2 weeks on Monday" */
const every = (e: Repeating, now: number) => lower(repeatText(e, (ms) => day(ms, now)));
const PLAIN: Record<Repeat, string> = { none: "", daily: "repeats daily", weekdays: "repeats on weekdays", weekly: "repeats weekly", monthly: "repeats monthly", yearly: "repeats yearly" };
const repeats = (e: Repeating, now: number) => (e.repeat === "none" ? "" : ` ${e.rule || e.tz ? `repeats ${every(e, now)}` : PLAIN[e.repeat]}`);
const long = (min: number) => (min && min % 1440 === 0 ? many(min / 1440, "day") : min && min % 60 === 0 ? many(min / 60, "hour") : many(min, "minute"));
/** All-day events remind from 9:00 that morning (lib/due.ts). */
const reminder = (e: Pick<Event, "remind" | "allDay">) => (e.remind === null ? "no reminder" : e.allDay ? `a reminder ${e.remind ? `${long(e.remind)} before 09:00` : "at 09:00"} that day` : `a reminder ${e.remind ? `${long(e.remind)} before` : "when it starts"}`);

function eventLine(o: Occurrence, now: number): string {
  const when = o.ev.allDay ? span({ ...o, allDay: true }, now).replace(",", "") : sameDay(o.start, o.end) ? `${day(o.start, now)} ${clock(o.start)}-${clock(o.end)}` : span({ ...o, allDay: false }, now);
  return `${when} ${clip(o.ev.title)} (id ${o.ev.id})${repeats(o.ev, now)}`;
}
const dueWords = (t: Pick<Task, "due" | "dueHasTime">, now: number) => (t.due === undefined ? "" : `${day(t.due, now)}${t.dueHasTime ? ` at ${clock(t.due)}` : ""}`);
const asRepeat = (t: Pick<Task, "repeat" | "rule">): Repeating => ({ repeat: t.repeat ?? "none", rule: t.rule, allDay: false });
const PRIORITY = { low: "low", med: "medium", high: "high" };
const column = (t: Task, d: DayData) => d.columns.find((c) => c.id === t.column)?.name ?? t.column;
function taskLine(t: Task, d: DayData): string {
  const late = t.column !== doneColumn(d.columns) && dueBucket(t.due, new Date(d.now)) === "overdue";
  return `${clip(t.title)} (id ${t.id}): ${[t.due !== undefined && `due ${dueWords(t, d.now)}${late ? " (overdue)" : ""}`, `${PRIORITY[t.priority]} priority`, ...t.tags.map((x) => `#${x}`), `in ${clip(column(t, d), 40)}`, repeats(asRepeat(t), d.now).trim()].filter(Boolean).join(", ")}`;
}
/** At most MAX_LINES, and says what it left out. */
const list = (head: string, lines: string[]) => [`${head}${lines.length > MAX_LINES ? `, the first ${MAX_LINES} shown` : ""}:`, ...lines.slice(0, MAX_LINES)].join("\n");

/* ── Arguments ────────────────────────────────────────────────────────────── */

const given = (v: unknown) => v !== undefined && v !== null && v !== "";
/** How an update empties a field. */
const cleared = (v: unknown) => v === null || (typeof v === "string" && /^\s*(none)?\s*$/i.test(v));

function words(a: Args, k: string, max: number, lines = false): string | undefined {
  const v = a[k];
  if (!given(v)) return undefined;
  if (typeof v !== "string") return bad(`${k} must be text.`);
  const s = lines ? v.replace(/\r\n?/g, "\n").split("\n").map((l) => l.replace(/\t/g, " ").replace(/[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, "")).join("\n").trim() : flat(v);
  if (s.length > max) return bad(`${k} is ${s.length} characters long. The most is ${max}.`);
  return s || undefined;
}
const need = (a: Args, k: string, max: number, lines = false): string => words(a, k, max, lines) ?? bad(`${k} is missing.`);
function flag(a: Args, k: string): boolean | undefined {
  const v = a[k];
  if (!given(v)) return undefined;
  return v === true || v === "true" ? true : v === false || v === "false" ? false : bad(`${k} must be true or false.`);
}
function whole(a: Args, k: string, lo: number, hi: number): number | undefined {
  const v = a[k];
  if (!given(v)) return undefined;
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isInteger(n) && n >= lo && n <= hi ? n : bad(`${k} must be a whole number from ${lo} to ${hi}.`);
}

const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const NAMED = new RegExp(`(?:\\b(sun|mon|tue|wed|thu|fri|sat)[a-z]*,? )?(?:\\b(\\d{1,2})(?:st|nd|rd|th)? (?:of )?${MONTH}\\b|\\b${MONTH} (\\d{1,2})(?:st|nd|rd|th)?\\b(?!:| ?[ap]m\\b)),?(?: (\\d{4})\\b(?!:))?`, "i");
const BARE_TIME = /^(?:at )?(?:\d{1,2}(?::\d\d)? ?[ap]m|\d{1,2}:\d\d|noon|midday|midnight)$/i;
interface Moment { ms: number; timed: boolean }

/** A date, with or without a time, or null. Nothing in it may be left over: half of a date read
 *  is a wrong date. `base` is the day a time alone belongs to. */
function moment(input: string, now: number, base?: number): Moment | null {
  let s = flat(input);
  const iso = /(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (iso) {
    const [y, m, d] = iso.slice(1).map(Number), real = new Date(Date.UTC(y, m - 1, d));
    if (y < 1970 || y > 2200 || real.getUTCMonth() !== m - 1 || real.getUTCDate() !== d) return null;
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
    const ms = Date.parse(s);
    return Number.isFinite(ms) ? { ms, timed: true } : null;
  }
  s = s.replace(/^(\d{4}-\d{2}-\d{2})T(?=\d)/i, "$1 ").replace(/(\d:\d{2}):\d{2}(?:\.\d+)?$/, "$1");
  // parseQuickAdd takes these out and then ignores them.
  if (/(?<![\d:])(?:0|1[3-9]|[2-9]\d)(?::\d{2})? ?[ap]m\b/i.test(s)) return null;
  const n = NAMED.exec(s);
  if (n) {
    const today = dayAt(new Date(now)), d = Number(n[2] ?? n[5]), m = MONTHS.findIndex((x) => x.toLowerCase() === (n[3] ?? n[4]).slice(0, 3).toLowerCase());
    let at = new Date(n[6] ? Number(n[6]) : today.getFullYear(), m, d);
    if (!n[6] && at < today) at = new Date(today.getFullYear() + 1, m, d);
    if (at.getDate() !== d || at.getFullYear() < 1970 || at.getFullYear() > 2200) return null;
    if (n[1] && DAYS[at.getDay()].toLowerCase() !== n[1].toLowerCase()) return bad(`${day(at.getTime(), now)} is not a ${n[1]}. Check the date.`);
    s = `${s.slice(0, n.index)}${toLocalIso(at.getTime()).slice(0, 10)}${s.slice(n.index + n[0].length)}`;
  } else if (base !== undefined && BARE_TIME.test(s)) s = `${toLocalIso(base).slice(0, 10)} ${s}`;
  const q = parseQuickAdd(s, new Date(now));
  if (q.due === null || q.priority || q.title !== s.trim()) return null;
  return { ms: q.hasTime ? q.due : dayAt(new Date(q.due)).getTime(), timed: q.hasTime };
}
function when(a: Args, k: string, now: number, base?: number): Moment {
  const s = need(a, k, 80);
  return moment(s, now, base) ?? bad(`${k} ${quote(s)} is not a date I can read. Use 2027-01-05T09:00, 2027-01-05, or words like tomorrow 3pm, friday or 5 jan 9am.`);
}

/** A whole day, a moment, or a past stretch such as "last month", which the timeline reads. */
function range(a: Args, k: string, now: number): { from: number; to: number; stretch: boolean } {
  const s = need(a, k, 80), m = moment(s, now);
  if (m) return { from: m.ms, to: m.timed ? m.ms : dayAt(new Date(m.ms), 1).getTime(), stretch: false };
  const q = parseQuery(s, now, new Date(now).getTimezoneOffset());
  // To the timeline "this week" is the last seven days, which is no use for what is to come.
  if (!q.words.length && q.from > 0 && Number.isFinite(q.to) && !/\bthis\b/i.test(s)) return { from: q.from, to: q.to, stretch: true };
  return bad(`${k} ${quote(s)} is not a date I can read. Use 2027-01-05, or words like today, tomorrow, friday, 5 jan or last month.`);
}

function repeatOf(a: Args, now: number): { repeat: Repeat; rule?: Rule } | undefined {
  const v = words(a, "repeat", 80);
  if (v === undefined) return undefined;
  const plain = v.toLowerCase();
  if (Object.hasOwn(PLAIN, plain)) return { repeat: plain as Repeat };
  const q = /^every /i.test(v) ? parseEntry(`x ${v}`, new Date(now)) : null;
  if (!q || q.repeat === "none" || q.title !== "x") return bad(`repeat ${quote(v)} is not one I know. Use none, daily, weekdays, weekly, monthly, yearly, or words like every 2 weeks or every mon and thu.`);
  // "every thu" says which day as well; keep it, so a start on another day is noticed.
  const named = q.repeat === "weekly" && !q.rule?.days && !/\bweeks?\b/i.test(v), rule: Rule = { ...q.rule, ...(named && { days: [WEEKDAYS[new Date(q.due!).getDay()]] }) };
  return { repeat: q.repeat, ...(Object.keys(rule).length && { rule }) };
}
const checkFit = (e: Event, k: string, now: number) => { if (!fits(e)) bad(`${day(e.start, now)} is not a day that repeats ${every(e, now)}. Give a ${k} on one of those days.`); };

function tagsOf(a: Args, k: string): string[] | undefined {
  const v = a[k];
  if (!given(v)) return undefined;
  const parts = typeof v === "string" ? v.split(/[\s,]+/) : Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]).map((x) => x.trim()) : bad(`${k} must be text, with commas between tags.`);
  const out: string[] = [];
  for (const p of parts.filter(Boolean)) {
    const got = takeTags(`#${p.replace(/^#/, "")}`);
    if (got.tags.length !== 1 || got.text || p.length > 40) bad(`${quote(clip(p, 40))} cannot be a tag. A tag is one word of letters, digits, - and _.`);
    if (!out.some((x) => x.toLowerCase() === got.tags[0].toLowerCase())) out.push(got.tags[0]);
  }
  return out.length > 20 ? bad("20 tags is the most.") : out;
}
function find<T extends { id: string }>(items: readonly T[], a: Args, what: string, lister: string): T {
  const id = need(a, "id", 200);
  return items.find((x) => x.id === id) ?? bad(`There is no ${what} with the id ${quote(clip(id))}. Get ids from ${lister}.`);
}
const room = (items: readonly unknown[], what: string) => { if (items.length >= MAX_ITEMS) bad(`There are already ${items.length} ${what}. Ask the user to clear some out first.`); };
const matches = (text: string, query: string | undefined) => !query || query.toLowerCase().split(/\s+/).every((w) => text.toLowerCase().includes(w));

/* ── Calendar ─────────────────────────────────────────────────────────────── */

function listEvents(a: Args, d: DayData): string {
  const today = dayAt(new Date(d.now)), first = given(a.from) ? range(a, "from", d.now) : null, last = given(a.to) ? range(a, "to", d.now) : null;
  const from = first?.from ?? today.getTime(), to = last?.to ?? (first?.stretch ? first.to : dayAt(new Date(from), 8).getTime()), query = words(a, "query", 200);
  if (to < from) bad("to is before from.");
  if (to - from > 800 * 24 * HOUR) bad("That is more than two years. Ask for a shorter time.");
  const hits = occurrences(d.events, from, Math.max(to, from + 1)).filter((o) => matches(`${o.ev.title}\n${o.ev.notes ?? ""}`, query));
  const what = `from ${day(from, d.now)} to ${day(Math.max(from, to - 1), d.now)}${query ? ` with ${quote(query)}` : ""}`;
  return hits.length ? list(`${many(hits.length, "event")} ${what}`, hits.map((o) => eventLine(o, d.now))) : `No events ${what}. Give from and to for other dates.`;
}

function endOf(a: Args, start: number, allDay: boolean, now: number): number {
  const e = when(a, "end", now, start), end = allDay ? dayAt(new Date(e.ms)).getTime() : e.ms;
  if (!allDay && !e.timed) bad("end needs a time, such as 10:30.");
  if (allDay ? end < start : end <= start) bad(`end (${span({ start: end, end, allDay }, now).split(" to ")[0]}) is not after start. Give the end's date as well if it is on a later day.`);
  return end;
}
const remindOf = (a: Args) => { const n = whole(a, "remindMinutes", -1, 40_320); return n === undefined ? undefined : n < 0 ? null : n; };

/** What else is on at the same time, over the next two months of it. */
function clashes(ev: Event, others: readonly Event[], now: number): string {
  if (ev.allDay) return "";
  const from = Math.max(ev.start, now), to = Math.max(ev.end, from + 60 * 24 * HOUR), mine = occurrences([ev], from, to);
  const hits = occurrences(others.filter((e) => e.id !== ev.id && !e.allDay), from, to).filter((o) => mine.some((m) => o.start < Math.max(m.end, m.start + 1) && Math.max(o.end, o.start + 1) > m.start));
  return hits.length ? `\nIt clashes with:\n${hits.slice(0, 5).map((o) => eventLine(o, now)).join("\n")}${hits.length > 5 ? `\nand ${hits.length - 5} more in the next 60 days` : ""}\nTell the user.` : "";
}
const seriesLine = (ev: Event, now: number) => eventLine({ ev, start: ev.start, end: ev.end }, now);

function addEvent(a: Args, d: DayData): DayPlan {
  room(d.events, "events");
  const title = need(a, "title", TITLE), s = when(a, "start", d.now), allDay = flag(a, "allDay") ?? !s.timed;
  if (!allDay && !s.timed) bad("start needs a time, such as 2027-01-05T09:00, unless allDay is true.");
  const start = allDay ? dayAt(new Date(s.ms)).getTime() : s.ms, notes = words(a, "notes", NOTES, true), remind = remindOf(a);
  const ev = dated({
    id: d.newId("event"), title, start, end: given(a.end) ? endOf(a, start, allDay, d.now) : allDay ? start : start + HOUR, allDay,
    repeat: "none", ...repeatOf(a, d.now), color: 0, remind: remind === undefined ? (allDay ? null : 15) : remind, ...(notes && { notes }),
  });
  checkFit(ev, "start", d.now);
  return {
    ok: true, change: { events: [...d.events, ev] },
    ask: `Add ${quote(title)} to your calendar on ${span(ev, d.now)}${ev.repeat === "none" ? "" : `, repeating ${every(ev, d.now)}`}, with ${reminder(ev)}${notes ? `, and the notes ${quote(notes)}` : ""}.`,
    text: `Added to the calendar: ${seriesLine(ev, d.now)}${clashes(ev, d.events, d.now)}`,
    notice: { title: `Added ${clip(title, 60)}`, body: span(ev, d.now) },
  };
}

function updateEvent(a: Args, d: DayData): DayPlan {
  const was = find(d.events, a, "event", "list_events"), ev: Event = { ...was }, now = d.now;
  if (a.title !== undefined) ev.title = need(a, "title", TITLE);
  if (a.notes !== undefined) { if (cleared(a.notes)) delete ev.notes; else ev.notes = words(a, "notes", NOTES, true); }
  const remind = remindOf(a), rep = cleared(a.repeat) ? { repeat: "none" as const } : repeatOf(a, now);
  if (remind !== undefined) ev.remind = remind;
  if (rep) { delete ev.rule; delete ev.tz; Object.assign(ev, rep); }
  const s = given(a.start) ? when(a, "start", now, was.start) : null;
  ev.allDay = flag(a, "allDay") ?? (was.allDay && !s?.timed);
  if (s || given(a.end) || ev.allDay !== was.allDay) {
    if (ev.allDay) {
      ev.start = dayAt(new Date(s?.ms ?? was.start)).getTime();
      const days = Math.round((dayAt(new Date(was.end)).getTime() - dayAt(new Date(was.start)).getTime()) / (24 * HOUR));
      ev.end = given(a.end) ? endOf(a, ev.start, true, now) : dayAt(new Date(ev.start), days).getTime();
    } else {
      if (was.allDay && !s?.timed) bad("start needs a time, such as 2027-01-05T09:00, for an event that is not all day.");
      // A new day with no time keeps the time it had.
      const t = new Date(was.start), at = new Date(s?.ms ?? was.start);
      ev.start = !s ? was.start : s.timed ? s.ms : new Date(at.getFullYear(), at.getMonth(), at.getDate(), t.getHours(), t.getMinutes()).getTime();
      ev.end = given(a.end) ? endOf(a, ev.start, false, now) : ev.start + (was.allDay ? HOUR : was.end - was.start);
    }
  }
  const next = dated(reshaped(was, ev)), moved = next.start !== was.start || next.end !== was.end || next.allDay !== was.allDay, same = every(next, now) === every(was, now);
  if (moved || !same) checkFit(next, "start", now);
  const parts = [
    next.title !== was.title && `rename it to ${quote(next.title)}`, moved && `move it to ${span(next, now)}`,
    !same && (next.repeat === "none" ? "stop repeating it" : `repeat it ${every(next, now)}`),
    next.remind !== was.remind && `set ${reminder(next)}`, next.notes !== was.notes && (next.notes ? `set its notes to ${quote(next.notes)}` : "clear its notes"),
  ].filter(Boolean);
  if (!parts.length) bad("Nothing to change: the event already says that. Give the fields to change.");
  return {
    ok: true, change: { events: d.events.map((e) => (e === was ? next : e)) },
    ask: `Change ${quote(was.title)} in your calendar (${span(was, now)}): ${parts.join(", ")}${was.repeat === "none" ? "" : ", on every date it repeats"}.`,
    text: `Changed. It is now: ${seriesLine(next, now)}${moved || !same ? clashes(next, d.events, now) : ""}`,
    notice: { title: `Changed ${clip(next.title, 60)}`, body: span(next, now) },
  };
}

function deleteEvent(a: Args, d: DayData): DayPlan {
  const ev = find(d.events, a, "event", "list_events");
  return {
    ok: true, change: { events: d.events.filter((e) => e !== ev) },
    ask: `Delete ${quote(ev.title)} (${span(ev, d.now)}${ev.repeat === "none" ? "" : `, repeating ${every(ev, d.now)}`})${ev.repeat === "none" ? "" : " and all its repeats"} from your calendar.`,
    text: `Deleted from the calendar: ${seriesLine(ev, d.now)}`, notice: { title: `Deleted ${clip(ev.title, 60)}`, body: span(ev, d.now) },
  };
}

/* ── Tasks ────────────────────────────────────────────────────────────────── */

const onBoard = (d: DayData) => d.tasks.filter((t) => !t.archivedAt);
const soonest = (a: Task, b: Task) => (a.due ?? Infinity) - (b.due ?? Infinity) || a.createdAt - b.createdAt || 0;
function columnOf(a: Args, d: DayData): Column | undefined {
  const v = words(a, "column", 100);
  return v === undefined ? undefined : d.columns.find((c) => c.id === v || flat(c.name).toLowerCase() === v.toLowerCase()) ?? bad(`There is no column ${quote(v)}. The columns are ${d.columns.map((c) => flat(c.name)).join(", ")}.`);
}

function listTasks(a: Args, d: DayData): string {
  const col = columnOf(a, d), tag = words(a, "tag", 100)?.replace(/^#/, "").toLowerCase(), query = words(a, "query", 200), due = words(a, "due", 20)?.toLowerCase();
  if (due && !["overdue", "today", "week"].includes(due)) bad("due must be overdue, today or week.");
  const done = doneColumn(d.columns), today = dayAt(new Date(d.now)), until = dayAt(today, due === "week" ? 8 : 1).getTime();
  const hits = onBoard(d).filter((t) => (col ? t.column === col.id : t.column !== done) && (!tag || t.tags.some((x) => x.toLowerCase() === tag)) && (!query || matchesSearch(t, query))
    && (!due || (t.due !== undefined && (due === "overdue" ? t.due < d.now : t.due >= today.getTime() && t.due < until)))).sort(soonest);
  const what = `${due === "overdue" ? " overdue" : due === "today" ? " due today" : due ? " due in the next 7 days" : ""}${tag ? ` tagged #${tag}` : ""}${query ? ` with ${quote(query)}` : ""}${col ? ` in ${flat(col.name)}` : ""}`;
  return hits.length ? list(`${many(hits.length, col ? "task" : "open task")}${what}`, hits.map((t) => taskLine(t, d))) : `No ${col ? "" : "open "}tasks${what}.`;
}

const priorityOf = (a: Args): Task["priority"] | undefined => {
  const v = words(a, "priority", 20)?.toLowerCase();
  return v === undefined ? undefined : v === "low" || v === "high" ? v : v === "med" || v === "medium" ? "med" : bad("priority must be low, med or high.");
};
/** Date-only dues are the end of that day (lib/quickadd.ts). */
const dueOf = (m: Moment) => ({ due: m.timed ? m.ms : dayAt(new Date(m.ms), 1).getTime() - 1, dueHasTime: m.timed });
function checkTaskRepeat(t: Task, now: number) {
  if (!t.repeat) return;
  if (t.due === undefined) bad("A repeating task needs a due date. Give due as well.");
  checkFit({ id: "", title: "", start: t.due!, end: t.due!, allDay: false, repeat: t.repeat, rule: t.rule, color: 0, remind: null }, "due date", now);
}
const tagged = (tags: string[]) => tags.map((t) => `#${t}`).join(" ");

function addTask(a: Args, d: DayData): DayPlan {
  room(d.tasks, "tasks");
  const col = d.columns[0] ?? bad("The task board has no columns."), rep = repeatOf(a, d.now), notes = words(a, "notes", NOTES, true) ?? "";
  const t: Task = {
    id: d.newId("task"), title: need(a, "title", TITLE), notes, column: col.id, priority: priorityOf(a) ?? "med", createdAt: d.now, tags: tagsOf(a, "tag") ?? [],
    ...(given(a.due) && dueOf(when(a, "due", d.now))), ...(rep && rep.repeat !== "none" && rep),
  };
  checkTaskRepeat(t, d.now);
  return {
    ok: true, change: { tasks: [...d.tasks, t] },
    ask: `Add the task ${quote(t.title)} to ${quote(col.name)}${t.due === undefined ? "" : `, due ${dueWords(t, d.now)}`}${t.repeat ? `, repeating ${every(asRepeat(t), d.now)}` : ""}, with ${PRIORITY[t.priority]} priority${t.tags.length ? `, tagged ${tagged(t.tags)}` : ""}${notes ? `, and the notes ${quote(notes)}` : ""}.`,
    text: `Added the task: ${taskLine(t, d)}`, notice: { title: `Added ${clip(t.title, 60)}`, body: t.due === undefined ? "A task with no due date" : `Due ${dueWords(t, d.now)}` },
  };
}

/** Into the done column a repeating task leaves its next copy behind. */
function moved(t: Task, to: string, tasks: readonly Task[], d: DayData): { tasks: Task[]; next?: Task } {
  const id = d.newId("task"), out = moveTask(tasks, t.id, { column: to }, d.columns, d.now, id);
  return { tasks: out, next: out.find((x) => x.id === id) };
}
const comesBack = (next: Task | undefined, now: number) => (next ? ` It comes back on ${dueWords(next, now)}` : "");

function updateTask(a: Args, d: DayData): DayPlan {
  const was = find(onBoard(d), a, "task", "list_tasks"), t: Task = { ...was }, now = d.now;
  if (a.title !== undefined) t.title = need(a, "title", TITLE);
  if (a.notes !== undefined) t.notes = cleared(a.notes) ? "" : words(a, "notes", NOTES, true) ?? "";
  if (a.tag !== undefined) t.tags = cleared(a.tag) ? [] : tagsOf(a, "tag") ?? [];
  t.priority = priorityOf(a) ?? t.priority;
  if (a.due !== undefined) {
    // A repeat is counted from the due date, so it goes with it, as in the app.
    if (cleared(a.due)) { delete t.due; delete t.dueHasTime; delete t.repeat; delete t.rule; } else Object.assign(t, dueOf(when(a, "due", now, was.due)));
  }
  const rep = cleared(a.repeat) ? { repeat: "none" as const } : repeatOf(a, now);
  if (rep) { delete t.repeat; delete t.rule; if (rep.repeat !== "none") Object.assign(t, rep); }
  const redated = t.due !== was.due || t.dueHasTime !== was.dueHasTime, same = every(asRepeat(t), now) === every(asRepeat(was), now);
  if (redated || !same) checkTaskRepeat(t, now);
  const col = columnOf(a, d), goes = col && col.id !== was.column;
  let tasks = d.tasks.map((x) => (x === was ? t : x)), next: Task | undefined;
  if (goes) ({ tasks, next } = moved(t, col.id, tasks, d));
  const parts = [
    t.title !== was.title && `rename it to ${quote(t.title)}`, redated && (t.due === undefined ? "clear its due date" : `make it due ${dueWords(t, now)}`),
    !same && (t.repeat ? `repeat it ${every(asRepeat(t), now)}` : "stop repeating it"), t.priority !== was.priority && `make it ${PRIORITY[t.priority]} priority`,
    tagged(t.tags) !== tagged(was.tags) && (t.tags.length ? `set its tags to ${tagged(t.tags)}` : "remove its tags"), t.notes !== was.notes && (t.notes ? `set its notes to ${quote(t.notes)}` : "clear its notes"),
    goes && `move it to ${quote(col.name)}`,
  ].filter(Boolean);
  if (!parts.length) bad("Nothing to change: the task already says that. Give the fields to change.");
  const after = tasks.find((x) => x.id === was.id)!;
  return {
    ok: true, change: { tasks }, ask: `Change the task ${quote(was.title)}: ${parts.join(", ")}.${next ? `${comesBack(next, now)}.` : ""}`,
    text: `Changed. It is now: ${taskLine(after, d)}${next ? `.${comesBack(next, now)} (id ${next.id})` : ""}`, notice: { title: `Changed ${clip(t.title, 60)}`, body: `The task is in ${clip(column(after, d), 40)}` },
  };
}

function completeTask(a: Args, d: DayData): DayPlan {
  const t = find(onBoard(d), a, "task", "list_tasks"), done = doneColumn(d.columns);
  if (!done || t.column === done) bad(`${quote(t.title)} is already done.`);
  const { tasks, next } = moved(t, done!, d.tasks, d);
  return {
    ok: true, change: { tasks }, ask: `Mark the task ${quote(t.title)} as done.${next ? `${comesBack(next, d.now)}.` : ""}`,
    text: `Done: ${clip(t.title)}.${next ? `${comesBack(next, d.now)} (id ${next.id}).` : ""}`, notice: { title: `Finished ${clip(t.title, 60)}`, body: next ? comesBack(next, d.now).trim() : "The task is done" },
  };
}

/* ── Memory Vault ─────────────────────────────────────────────────────────── */

function recall(a: Args, d: DayData): string {
  const query = need(a, "query", 500), limit = whole(a, "limit", 1, 20) ?? 8;
  const hits = relevant(d.memories, query, d.now).slice(0, limit);
  if (!hits.length) return "The Memory Vault is empty.";
  return [`The ${hits.length === 1 ? "closest memory" : `${hits.length} closest memories`} of ${d.memories.length}, best first. They may not answer the question:`,
    ...hits.map((m) => `- ${clip(m.text, 2000)} (${m.kind}, ${day(m.ts, d.now)}${m.tags.length ? `, ${tagged(m.tags)}` : ""}, id ${m.id})`)].join("\n");
}

const luhn = (digits: string) => [...digits].reverse().reduce((sum, c, i) => { const n = Number(c) * (i % 2 ? 2 : 1); return sum + (n > 9 ? n - 9 : n); }, 0) % 10 === 0;
const PASSWORD = /\b(?:password|passcode|passphrase|passwd|pwd)\b(?:\s+(?:for|to|of|on|at)\s+[^\n:=]{1,60}?)?\s*(?:\b(?:is|was)\b|[:=])\s*["'`]?(\S{3,})/gi;
/** What follows "the password is" in a sentence that does not give it. */
const NO_PASSWORD = /^(?:the|not|now|too|very|kept|stored|saved|written|under|with|inside|taped|changed|reset|required|needed|weak|strong|expired|wrong|old|missing|lost|optional|empty|shared|managed|different|same)\b/i;
const PIN = /\b(?:pin|cvv|cvc|security code)\b[^\n\d]{0,40}?(?:\bis\b|\bwas\b|[:=])\s*\d{3,}/i;

/** Whether a text holds something that could sign someone in or pay. Rather one refusal too many. */
export function looksSecret(text: string, known: string[] = []): boolean {
  const t = ` ${text}`;
  if (sweepText(t, newSweep(known)) !== t || PIN.test(t)) return true;
  if ([...t.matchAll(PASSWORD)].some((m) => !NO_PASSWORD.test(m[1]))) return true;
  if ([...t.matchAll(/(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/g)].some((m) => luhn(m[0].replace(/\D/g, "")))) return true;
  // One long run of letters and digits, outside a link.
  return /(?<![A-Za-z0-9+=])(?=[A-Za-z+=]*\d)(?=[\d+=]*[A-Za-z])[A-Za-z0-9+=]{32,}/.test(t.replace(/https?:\/\/\S+/gi, " "));
}

function remember(a: Args, d: DayData): DayPlan {
  room(d.memories, "memories");
  const raw = need(a, "text", 2000, true), extra = tagsOf(a, "tags") ?? [], got = takeTags(raw), text = got.text || raw;
  if (looksSecret(`${raw}\n${extra.join(" ")}`, d.known)) bad("Not saved: that looks like it holds a password, key or card number, and the Memory Vault is not the place for one. Leave the secret out, and do not repeat it.");
  const had = d.memories.find((m) => flat(m.text).toLowerCase() === flat(text).toLowerCase());
  if (had) bad(`The Memory Vault already has that (id ${had.id}).`);
  const tags = [...got.tags, ...extra.filter((x) => !got.tags.some((t) => t.toLowerCase() === x.toLowerCase()))], m: Memory = { id: d.newId("memory"), text, kind: "note", tags, ts: d.now };
  return {
    ok: true, change: { memories: [m, ...d.memories] }, ask: `Remember ${quote(text)} in your Memory Vault${tags.length ? `, tagged ${tagged(tags)}` : ""}.`,
    text: `Remembered (id ${m.id}).`, notice: { title: "Added a memory", body: clip(text, 120) },
  };
}

/* ── The day ──────────────────────────────────────────────────────────────── */

/** The next hour or more with nothing on, between 9:00 and 18:00, within two weeks. */
export function nextGap(events: readonly Event[], now: number): { from: number; to: number } | null {
  for (let i = 0; i < 14; i++) {
    const d = dayAt(new Date(now), i), at = (h: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), h).getTime(), close = at(18);
    let free = Math.max(at(9), Math.ceil(now / (5 * MINUTE)) * 5 * MINUTE);
    for (const o of [...occurrences(events, free, close).filter((x) => !x.ev.allDay && x.end > x.start), { start: close, end: close }]) {
      if (o.start - free >= HOUR) return { from: free, to: o.start };
      free = Math.max(free, o.end);
    }
  }
  return null;
}

function brief(d: DayData): string {
  const now = new Date(d.now), today = dayAt(now).getTime(), tomorrow = dayAt(now, 1).getTime(), gap = nextGap(d.events, d.now), done = doneColumn(d.columns);
  const events = occurrences(d.events, today, tomorrow), open = onBoard(d).filter((t) => t.column !== done && t.due !== undefined).sort(soonest);
  const late = open.filter((t) => t.due! < d.now), due = open.filter((t) => t.due! >= d.now && t.due! < tomorrow), runs = d.runs ?? [];
  const part = (title: string, lines: string[], none: string) => (lines.length ? [`${title}:`, ...lines.slice(0, 15).map((l) => `- ${l}`), ...(lines.length > 15 ? [`- and ${lines.length - 15} more`] : [])] : [none]).join("\n");
  return [
    `${day(d.now, d.now)}, ${clock(d.now)}.`,
    part("Events today", events.map((o) => eventLine(o, d.now)), "No events today."),
    part("Overdue tasks", late.map((t) => taskLine(t, d)), "No overdue tasks."),
    part("Tasks due today", due.map((t) => taskLine(t, d)), "No more tasks due today."),
    gap ? `Next free hour or more between 09:00 and 18:00: ${span({ start: gap.from, end: gap.to, allDay: false }, d.now)}.` : "No free hour between 09:00 and 18:00 in the next two weeks.",
    part("Unfinished runs", runs.map((r) => clip(r, 160)), "No unfinished runs."),
  ].join("\n");
}

/* ── One call ─────────────────────────────────────────────────────────────── */

const READ: Partial<Record<DayToolName, (a: Args, d: DayData) => string>> = { list_events: listEvents, list_tasks: listTasks, recall, day_brief: (_a, d) => brief(d) };
const WRITE: Partial<Record<DayToolName, (a: Args, d: DayData) => DayPlan>> = { add_event: addEvent, update_event: updateEvent, delete_event: deleteEvent, add_task: addTask, update_task: updateTask, complete_task: completeTask, remember };

export function planDay(tool: string, args: unknown, d: DayData): DayPlan {
  const spec = DAY_TOOL_SPECS.find((t) => t.name === tool);
  if (!spec) return { ok: false, error: `There is no tool ${quote(clip(tool, 40))}.` };
  if (args !== undefined && args !== null && (typeof args !== "object" || Array.isArray(args))) return { ok: false, error: `${tool} takes an object of arguments.` };
  const a = (args ?? {}) as Args, takes = spec.args.map((x) => x.replace("?", "")), odd = Object.keys(a).find((k) => !takes.includes(k));
  try {
    if (odd !== undefined) bad(`${tool} has no argument ${quote(clip(odd, 40))}. ${takes.length ? `It takes ${takes.join(", ")}` : "It takes none"}.`);
    const read = READ[spec.name];
    return read ? { ok: true, text: read(a, d) } : WRITE[spec.name]!(a, d);
  } catch (e) {
    if (e instanceof Bad) return { ok: false, error: e.message };
    throw e;
  }
}

/** The approval question for one call: a full sentence with every value that would be written. */
export function describeDayCall(tool: string, args: unknown, d: DayData): string {
  const p = planDay(tool, args, d);
  if (!p.ok) return `${tool} would change nothing: ${p.error}`;
  if (p.change) return p.ask;
  return { list_events: "Read your calendar.", list_tasks: "Read your tasks.", recall: "Look in your Memory Vault." }[tool] ?? "Read your calendar, your tasks and what is running.";
}

/* ── Undo ─────────────────────────────────────────────────────────────────── */

/** Takes back one change to a list, and leaves alone everything done since, other fields of the same item included. */
export function undoChange<T extends { id: string }>(now: readonly T[], before: readonly T[], after: readonly T[]): T[] {
  const was = new Map(before.map((x) => [x.id, x])), did = new Map(after.map((x) => [x.id, x]));
  const out = now.flatMap((x) => {
    const b = was.get(x.id), a = did.get(x.id);
    if (a && !b) return [];
    if (!a || !b || a === b) return [x];
    const back = { ...x } as Record<string, unknown>, from = b as Record<string, unknown>, to = a as Record<string, unknown>;
    for (const k of new Set([...Object.keys(from), ...Object.keys(to)])) {
      if (JSON.stringify(from[k]) === JSON.stringify(to[k])) continue;
      if (from[k] === undefined) delete back[k]; else back[k] = from[k];
    }
    return [back as T];
  });
  before.forEach((b, i) => { if (!did.has(b.id) && !out.some((x) => x.id === b.id)) out.splice(Math.min(i, out.length), 0, b); });
  return out;
}
