/* When things happen: events, how they repeat, and in which time zone. PURE.

   Repeats are worked out on wall-clock time, held as "the UTC moment whose UTC fields read
   what the clock reads". Every day has 24 hours there, so stepping can never slip over a clock
   change; only the finished date and time is turned into a real moment. */

export type Repeat = "none" | "daily" | "weekdays" | "weekly" | "monthly" | "yearly";
/** What a repeat has beyond its plain name. Every field is optional; events saved before it existed have none. */
export interface Rule {
  /** Every so many days, weeks, months or years. */
  every?: number;
  /** As calendar files write them: "MO", or inside a month "2TU" (second) and "-1FR" (last). */
  days?: string[];
  /** Days of the month; -1 is the last. */
  monthDays?: number[];
  /** Dates that match, cancelled ones included, before it stops. */
  count?: number;
  /** The last moment it may start. For an all-day event, midnight UTC of the last date. */
  until?: number;
  /** Starts that were cancelled or moved, in the same two forms as `until`. */
  skip?: number[];
  /** First day of the week, 0 Sunday, for "every 2 weeks". Monday if absent. */
  weekStart?: number;
}
export interface Event {
  id: string; title: string; /** Ms. For an all-day event, midnight of its first day. */ start: number; /** All-day: midnight of its LAST day. */ end: number;
  allDay: boolean; repeat: Repeat; color: number; notes?: string; /** Minutes before to remind, or null. All-day events count from 9:00. */ remind: number | null;
  rule?: Rule;
  /** The zone it repeats in, when that is not this computer's. */
  tz?: string;
  /** First and last date of an all-day event as midnight UTC, so it keeps them on a computer that has moved zones. */
  dates?: [number, number];
}
export interface Occurrence { ev: Event; start: number; end: number }

export const DAY = 86_400_000;
export const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
export const floorDay = (wall: number) => Math.floor(wall / DAY) * DAY;
const dow = (wall: number) => new Date(wall).getUTCDay();

/* ── Time zones ───────────────────────────────────────────────────────────── */

const clocks = new Map<string, Intl.DateTimeFormat>();
function offset(ms: number, tz: string): number {
  let f = clocks.get(tz);
  if (!f) clocks.set(tz, f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", era: "short", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }));
  const p: Record<string, number> = {};
  for (const x of f.formatToParts(ms)) p[x.type] = Number(x.value);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}
/** What the clock reads at a moment, here or in a named zone. */
export function wallOf(ms: number, tz?: string): number {
  if (tz) return ms + offset(ms, tz);
  const d = new Date(ms);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds());
}
/** The moment a clock reads this. A time skipped in spring lands an hour later; one that comes twice in autumn is the first. */
export function momentOf(wall: number, tz?: string): number {
  if (!tz) { const d = new Date(wall); return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds()).getTime(); }
  const before = offset(wall - DAY, tz), after = offset(wall + DAY, tz);
  const real = [wall - before, wall - after].filter((ms) => ms + offset(ms, tz) === wall);
  return real.length ? Math.min(...real) : wall - before;
}

/** Outlook and Exchange write their own names for zones. */
const WINDOWS: Record<string, string> = {
  "Dateline Standard Time": "Etc/GMT+12", "Hawaiian Standard Time": "Pacific/Honolulu", "Alaskan Standard Time": "America/Anchorage", "Pacific Standard Time": "America/Los_Angeles", "Pacific Standard Time (Mexico)": "America/Tijuana",
  "US Mountain Standard Time": "America/Phoenix", "Mountain Standard Time": "America/Denver", "Central Standard Time": "America/Chicago", "Central Standard Time (Mexico)": "America/Mexico_City", "Canada Central Standard Time": "America/Regina", "Central America Standard Time": "America/Guatemala",
  "Eastern Standard Time": "America/New_York", "US Eastern Standard Time": "America/Indianapolis", "SA Pacific Standard Time": "America/Bogota", "Venezuela Standard Time": "America/Caracas", "Atlantic Standard Time": "America/Halifax", "SA Western Standard Time": "America/La_Paz", "Pacific SA Standard Time": "America/Santiago", "Newfoundland Standard Time": "America/St_Johns",
  "E. South America Standard Time": "America/Sao_Paulo", "Argentina Standard Time": "America/Buenos_Aires", "SA Eastern Standard Time": "America/Cayenne", "Azores Standard Time": "Atlantic/Azores", "Cape Verde Standard Time": "Atlantic/Cape_Verde",
  "UTC": "UTC", "Coordinated Universal Time": "UTC", "GMT Standard Time": "Europe/London", "Greenwich Standard Time": "Atlantic/Reykjavik", "Morocco Standard Time": "Africa/Casablanca", "W. Europe Standard Time": "Europe/Berlin", "Romance Standard Time": "Europe/Paris", "Central Europe Standard Time": "Europe/Budapest", "Central European Standard Time": "Europe/Warsaw", "W. Central Africa Standard Time": "Africa/Lagos",
  "GTB Standard Time": "Europe/Bucharest", "E. Europe Standard Time": "Europe/Chisinau", "FLE Standard Time": "Europe/Kiev", "Egypt Standard Time": "Africa/Cairo", "South Africa Standard Time": "Africa/Johannesburg", "Israel Standard Time": "Asia/Jerusalem", "Middle East Standard Time": "Asia/Beirut", "Jordan Standard Time": "Asia/Amman",
  "Turkey Standard Time": "Europe/Istanbul", "Arab Standard Time": "Asia/Riyadh", "Arabic Standard Time": "Asia/Baghdad", "Russian Standard Time": "Europe/Moscow", "E. Africa Standard Time": "Africa/Nairobi", "Iran Standard Time": "Asia/Tehran", "Arabian Standard Time": "Asia/Dubai", "Azerbaijan Standard Time": "Asia/Baku", "Afghanistan Standard Time": "Asia/Kabul",
  "Pakistan Standard Time": "Asia/Karachi", "West Asia Standard Time": "Asia/Tashkent", "India Standard Time": "Asia/Kolkata", "Sri Lanka Standard Time": "Asia/Colombo", "Nepal Standard Time": "Asia/Kathmandu", "Bangladesh Standard Time": "Asia/Dhaka", "Myanmar Standard Time": "Asia/Rangoon", "SE Asia Standard Time": "Asia/Bangkok",
  "China Standard Time": "Asia/Shanghai", "Singapore Standard Time": "Asia/Singapore", "Taipei Standard Time": "Asia/Taipei", "W. Australia Standard Time": "Australia/Perth", "Tokyo Standard Time": "Asia/Tokyo", "Korea Standard Time": "Asia/Seoul", "Cen. Australia Standard Time": "Australia/Adelaide", "AUS Central Standard Time": "Australia/Darwin",
  "E. Australia Standard Time": "Australia/Brisbane", "AUS Eastern Standard Time": "Australia/Sydney", "Tasmania Standard Time": "Australia/Hobart", "Central Pacific Standard Time": "Pacific/Guadalcanal", "New Zealand Standard Time": "Pacific/Auckland", "Fiji Standard Time": "Pacific/Fiji", "Tonga Standard Time": "Pacific/Tongatapu", "Samoa Standard Time": "Pacific/Apia",
};
/** A zone name from a calendar file as one this computer knows, or null. */
export function zoneNamed(name: string): string | null {
  // Some programs put a path in front: /mozilla.org/20050126_1/Europe/London
  for (const z of [WINDOWS[name], name, /(?:^|\/)([A-Za-z_]+\/[A-Za-z_]+(?:\/[A-Za-z_]+)?)$/.exec(name)?.[1], /([A-Za-z_]+\/[A-Za-z_]+)$/.exec(name)?.[1]]) {
    if (z) try { offset(0, z); return z; } catch { /* not a zone: try the next reading */ }
  }
  return null;
}
export const hereZone = () => new Intl.DateTimeFormat().resolvedOptions().timeZone;

/* ── Repeats ──────────────────────────────────────────────────────────────── */

const dayIn = (list: readonly string[], wall: number): boolean => {
  const d = new Date(wall), date = d.getUTCDate(), last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate(), name = WEEKDAYS[d.getUTCDay()];
  return list.some((x) => x.slice(-2) === name && (x.length === 2 || x === `${Math.ceil(date / 7)}${name}` || x === `-${Math.ceil((last - date + 1) / 7)}${name}`));
};
/** The matching dates of one day, week or month, as walls at midnight. */
function block(repeat: Repeat, r: Rule, first: number, k: number): { from: number; days: number[] } {
  const n = k * (r.every ?? 1);
  if (repeat === "daily") return { from: first + n * DAY, days: [first + n * DAY] };
  if (repeat === "weekly" || repeat === "weekdays") {
    const from = first - ((dow(first) - (r.weekStart ?? 1) + 7) % 7) * DAY + n * 7 * DAY, days = Array.from({ length: 7 }, (_, i) => from + i * DAY);
    return { from, days: days.filter((d) => (repeat === "weekdays" ? dow(d) > 0 && dow(d) < 6 : r.days ? dayIn(r.days, d) : dow(d) === dow(first))) };
  }
  const s = new Date(first), y = s.getUTCFullYear(), m = s.getUTCMonth() + n * (repeat === "yearly" ? 12 : 1), from = Date.UTC(y, m, 1), long = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  // The 31st does not exist in every month: such a month is skipped, as calendars do.
  const want = r.monthDays?.map((d) => (d < 0 ? long + 1 + d : d)) ?? (r.days ? null : [s.getUTCDate()]);
  return { from, days: Array.from({ length: long }, (_, i) => from + i * DAY).filter((d, i) => (!want || want.includes(i + 1)) && (!r.days || dayIn(r.days, d))) };
}
const firstDay = (ev: Event) => floorDay(wallOf(ev.start, ev.allDay ? undefined : ev.tz));
/** Whether an event's own first date is one its repeat gives. */
export const fits = (ev: Event) => ev.repeat === "none" || block(ev.repeat, ev.rule ?? {}, firstDay(ev), 0).days.includes(firstDay(ev));

/** Starts in order, cancelled ones marked, from about `from` (never later) up to `to`. */
export function* starts(ev: Event, from = -Infinity, to = Infinity): Generator<{ at: number; day: number; skipped: boolean }> {
  const tz = ev.allDay ? undefined : ev.tz, r = ev.rule ?? {}, first = firstDay(ev), time = ev.allDay ? 0 : wallOf(ev.start, tz) - first;
  if (ev.repeat === "none") { yield { at: ev.allDay ? momentOf(first) : ev.start, day: first, skipped: false }; return; }
  const skip = new Set(r.skip), size = (r.every ?? 1) * (ev.repeat === "daily" ? 1 : ev.repeat === "monthly" ? 31 : ev.repeat === "yearly" ? 366 : 7);
  // Two days of slack: no zone is further than that from UTC. A count has to be counted from the beginning.
  let k = r.count || from === -Infinity ? 0 : Math.max(0, Math.floor((from - 2 * DAY - first) / DAY / size) - 1), n = 0;
  for (;; k++) {
    const b = block(ev.repeat, r, first, k);
    if (b.from > to + 2 * DAY || !Number.isFinite(b.from)) return;
    for (const day of b.days) {
      if (day < first) continue;
      if (r.count && ++n > r.count) return;
      // The first is taken as it was given: its hour may come twice that day.
      const at = day === first && !ev.allDay ? ev.start : momentOf(day + time, tz), key = ev.allDay ? day : at;
      if (r.until !== undefined && key > r.until && day !== first) return;
      yield { at, day, skipped: skip.has(key) };
    }
  }
}

/** Every time these events happen between two moments, in order. */
export function occurrences(events: readonly Event[], from: number, to: number): Occurrence[] {
  const out: Occurrence[] = [];
  for (const ev of events) {
    const long = Math.max(0, ev.end - ev.start), days = ev.allDay ? Math.max(0, floorDay(wallOf(ev.end)) - floorDay(wallOf(ev.start))) : 0;
    for (const s of starts(ev, from - long - DAY, to)) {
      if (s.at >= to) break;
      // An all-day event is on until its last day is over, however many hours those days have.
      const end = ev.allDay ? momentOf(s.day + days) : s.at + long, over = ev.allDay ? momentOf(s.day + days + DAY) : s.at + Math.max(long, 1);
      if (!s.skipped && over > from) out.push({ ev, start: s.at, end });
    }
  }
  return out.sort((a, b) => a.start - b.start || b.end - a.end);
}

const NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"], NTH: Record<string, string> = { "": "every ", 1: "the first ", 2: "the second ", 3: "the third ", 4: "the fourth ", 5: "the fifth ", "-1": "the last " };
const listed = (l: string[]) => (l.length > 1 ? `${l.slice(0, -1).join(", ")} and ${l[l.length - 1]}` : l[0]);
/** A repeat in words: "Every 2 weeks on Monday and Friday, 10 times". */
export function repeatText(ev: Pick<Event, "repeat" | "rule" | "tz" | "allDay">, date: (ms: number) => string): string {
  if (ev.repeat === "none") return "Does not repeat";
  const r = ev.rule ?? {}, unit = { daily: "day", weekdays: "weekday", weekly: "week", monthly: "month", yearly: "year" }[ev.repeat], inMonth = ev.repeat === "monthly" || ev.repeat === "yearly";
  let out = (r.every ?? 1) > 1 ? `Every ${r.every} ${unit}s` : `Every ${unit}`;
  if (r.days) out += ` on ${listed(r.days.map((d) => { const name = NAMES[WEEKDAYS.indexOf(d.slice(-2))]; return inMonth ? `${NTH[d.slice(0, -2)] ?? `number ${d.slice(0, -2)}, `}${name}` : name; }))}`;
  if (r.monthDays) out += `${r.days ? ", only" : ""} on ${listed(r.monthDays.map((d) => (d === -1 ? "the last day" : d < 0 ? `day ${-d} from the end` : `day ${d}`)))}`;
  if (r.count) out += `, ${r.count} ${r.count === 1 ? "time" : "times"}`;
  if (r.until !== undefined) out += `, until ${date(ev.allDay ? momentOf(r.until) : r.until)}`;
  if (r.skip?.length) out += `, except ${r.skip.length} ${r.skip.length === 1 ? "date" : "dates"}`;
  return ev.tz ? `${out}, on ${ev.tz.split("/").pop()!.replace(/_/g, " ")} time` : out;
}

/* ── Saved events ─────────────────────────────────────────────────────────── */

export const MAX_SKIP = 1000;
const whole = (x: unknown, lo: number, hi: number): x is number => Number.isInteger(x) && (x as number) >= lo && (x as number) <= hi;
export function readRule(raw: unknown): Rule | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Rule, out: Rule = {}, some = <T,>(x: unknown, ok: (v: T) => boolean, max: number) => (Array.isArray(x) ? (x as T[]).filter(ok).slice(0, max) : []);
  if (whole(r.every, 2, 1000)) out.every = r.every;
  const days = some<string>(r.days, (d) => typeof d === "string" && /^(-?[1-5])?(SU|MO|TU|WE|TH|FR|SA)$/.test(d), 40), monthDays = some<number>(r.monthDays, (d) => d !== 0 && whole(d, -31, 31), 62), skip = some<number>(r.skip, Number.isFinite, MAX_SKIP);
  if (days.length) out.days = days;
  if (monthDays.length) out.monthDays = monthDays;
  if (whole(r.count, 1, 100_000)) out.count = r.count;
  if (Number.isFinite(r.until)) out.until = r.until;
  if (skip.length) out.skip = skip;
  if (whole(r.weekStart, 0, 6) && r.weekStart !== 1) out.weekStart = r.weekStart;
  return Object.keys(out).length ? out : undefined;
}
/** Put an all-day event on whole days and note which, before it is saved. */
export function dated(ev: Event): Event {
  const e = { ...ev };
  delete e.dates;
  if (!e.allDay) return e;
  const dates: [number, number] = [floorDay(wallOf(e.start)), floorDay(wallOf(e.end))];
  return { ...e, start: momentOf(dates[0]), end: momentOf(dates[1]), dates };
}
/** An edited event with its cancelled dates and its end moved to match: they name exact starts, so a new time of day would bring them back. */
export function reshaped(was: Event, now: Event): Event {
  const r = now.rule;
  if (!r || (r.until === undefined && !r.skip)) return now;
  const clock = (e: Event) => (e.allDay ? -1 : wallOf(e.start, e.tz) - firstDay(e)), time = clock(now), dayOf = (key: number) => (was.allDay ? key : floorDay(wallOf(key, was.tz)));
  if (time === clock(was) && was.tz === now.tz) return now;
  const rule: Rule = { ...r, ...(r.skip && { skip: r.skip.map((k) => (now.allDay ? dayOf(k) : momentOf(dayOf(k) + time, now.tz))) }) };
  if (r.until !== undefined) rule.until = now.allDay ? dayOf(r.until) : momentOf(dayOf(r.until) + DAY - 1000, now.tz);
  return { ...now, rule };
}
/** One saved event, checked, or null. An all-day one is put back on its dates if the computer has changed zones. */
export function readEvent(raw: unknown): Event | null {
  const e = raw as Event | null;
  if (!e || typeof e !== "object" || typeof e.id !== "string" || !Number.isFinite(e.start) || !Number.isFinite(e.end)) return null;
  const { rule: r, tz: z, dates, ...rest } = e, rule = readRule(r), tz = typeof z === "string" ? zoneNamed(z) : null;
  const out: Event = {
    ...rest, title: typeof e.title === "string" ? e.title : "Untitled", allDay: e.allDay === true, color: Number.isFinite(e.color) ? e.color : 0,
    repeat: ["daily", "weekdays", "weekly", "monthly", "yearly"].includes(e.repeat) ? e.repeat : "none", remind: Number.isFinite(e.remind) ? e.remind : null,
    ...(rule && { rule }), ...(tz && { tz }),
  };
  if (!out.allDay) return out;
  const known = Array.isArray(dates) && dates.length === 2 && dates.every((d) => Number.isFinite(d) && d % DAY === 0) && dates[1] >= dates[0];
  return known ? { ...out, start: momentOf(dates[0]), end: momentOf(dates[1]), dates } : dated(out);
}
