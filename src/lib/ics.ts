/* Calendar files (.ics), read and written. PURE.

   A file can say things this calendar cannot hold. Each of those is counted, and
   `importSummary` tells the person; nothing is turned into something else in silence. */

import { DAY, MAX_SKIP, fits, floorDay, hereZone, momentOf, starts, wallOf, WEEKDAYS, zoneNamed, type Event, type Repeat, type Rule } from "./recur";

export type IcsEvent = Omit<Event, "id" | "color">;
export interface IcsRead {
  events: IcsEvent[];
  /** Repeats that could not be held: only the first date came in. */ simplified: number;
  /** No date that can be read. */ skipped: number;
  cancelled: number;
  /** Named a time zone nobody here knows. */ zones: number;
  /** Had extra one-off dates (RDATE). */ extra: number;
  /** A change to "this and all later" dates, held for its one date only. */ later: number;
  /** A reminder was dropped, or one of several was kept. */ reminders: number;
  /** Past the most one file may add. */ over: number;
}
export const MAX_EVENTS = 5000;
/** All-day reminders count from this many minutes into the day; files count them from midnight. */
const MORNING = 540;

const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/([,;])/g, "\\$1");
const unesc = (s: string) => s.replace(/\\([nN,;\\])/g, (_, c: string) => (c === "n" || c === "N" ? "\n" : c));
/** Lines over 75 bytes are folded, as the format requires. */
const fold = (l: string) => { const out: string[] = []; let cur = "", n = 0; for (const c of l) { const b = c.codePointAt(0)! < 128 ? 1 : c.codePointAt(0)! < 2048 ? 2 : c.codePointAt(0)! < 65536 ? 3 : 4; if (n + b > 74) { out.push(cur); cur = " "; n = 1; } cur += c; n += b; } return [...out, cur].join("\r\n"); };
const dateOf = (wall: number) => new Date(wall).toISOString().slice(0, 10).replace(/-/g, "");
const timeOf = (wall: number) => `${dateOf(wall)}T${new Date(wall).toISOString().slice(11, 19).replace(/:/g, "")}`;

/* ── Writing ──────────────────────────────────────────────────────────────── */

const FREQ: Record<Repeat, string> = { none: "", daily: "DAILY", weekdays: "WEEKLY", weekly: "WEEKLY", monthly: "MONTHLY", yearly: "YEARLY" };

export function writeIcs(events: readonly Event[], stamp: string): string {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Web-AIOS//Calendar//EN"];
  for (const e of events) {
    const tz = e.allDay ? undefined : e.tz, r = e.rule ?? {};
    // Files expect the start to be one of the repeat's own dates, so an event that says "weekdays"
    // from a Saturday is written from the Monday it first happens on.
    const first = starts(e, -Infinity, e.start + 3660 * DAY).next().value, start = first ? first.at : e.start, end = start + (e.end - e.start);
    const at = (ms: number) => (tz === "UTC" ? `:${timeOf(ms)}Z` : tz ? `;TZID=${tz}:${timeOf(wallOf(ms, tz))}` : `:${timeOf(wallOf(ms))}`);
    lines.push("BEGIN:VEVENT", `UID:${e.id}@web-aios`, `DTSTAMP:${stamp}`);
    // An all-day event ends on the day after its last, by the standard.
    if (e.allDay) { const day = floorDay(wallOf(start)); lines.push(`DTSTART;VALUE=DATE:${dateOf(day)}`, `DTEND;VALUE=DATE:${dateOf(day + floorDay(wallOf(e.end)) - floorDay(wallOf(e.start)) + DAY)}`); }
    else lines.push(`DTSTART${at(start)}`, `DTEND${at(end)}`);
    lines.push(`SUMMARY:${esc(e.title)}`);
    if (e.notes) lines.push(`DESCRIPTION:${esc(e.notes)}`);
    if (e.repeat !== "none") {
      const days = e.repeat === "weekdays" ? WEEKDAYS.slice(1, 6) : r.days;
      lines.push(["RRULE:FREQ=" + FREQ[e.repeat], r.every && `INTERVAL=${r.every}`, r.weekStart !== undefined && `WKST=${WEEKDAYS[r.weekStart]}`, e.repeat === "yearly" && (days || r.monthDays) && `BYMONTH=${new Date(wallOf(start, tz)).getUTCMonth() + 1}`, days && `BYDAY=${days.join(",")}`, r.monthDays && `BYMONTHDAY=${r.monthDays.join(",")}`,
        r.count && `COUNT=${r.count}`, r.until !== undefined && `UNTIL=${e.allDay ? dateOf(r.until) : tz ? `${timeOf(r.until)}Z` : timeOf(wallOf(r.until))}`].filter(Boolean).join(";"));
      if (r.skip?.length) lines.push(e.allDay ? `EXDATE;VALUE=DATE:${r.skip.map(dateOf).join(",")}` : `EXDATE${at(r.skip[0])}${r.skip.slice(1).map((ms) => `,${at(ms).replace(/^.*:/, "")}`).join("")}`);
    }
    if (e.remind !== null) { const m = e.remind - (e.allDay ? MORNING : 0); lines.push("BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:Reminder", `TRIGGER:${m < 0 ? "" : "-"}PT${Math.abs(m)}M`, "END:VALARM"); }
    lines.push("END:VEVENT");
  }
  return [...lines, "END:VCALENDAR", ""].map(fold).join("\r\n");
}

/* ── Reading ──────────────────────────────────────────────────────────────── */

interface Stamp { wall: number; tz?: string; /** A date with no time. */ date: boolean; lost: boolean }
const moment = (s: Stamp) => momentOf(s.wall, s.tz);
/** Dates in a property line. `zone` is for the ones that say none. The value follows the last colon: zone names can hold colons too. */
function stamps(line: string | undefined, zone?: string): Stamp[] {
  if (!line) return [];
  const colon = line.lastIndexOf(":"), id = /;TZID=(?:"([^"]*)"|([^;]*))/i.exec(line.slice(0, colon)), name = (id?.[1] ?? id?.[2])?.trim(), known = name ? zoneNamed(name) : null, here = hereZone();
  return line.slice(colon + 1).split(",").flatMap((v) => {
    const m = /^\s*(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)?(Z)?)?\s*$/.exec(v);
    if (!m) return [];
    const [y, mo, d, h, mi, s] = [1, 2, 3, 4, 5, 6].map((i) => Number(m[i] ?? 0)), wall = Date.UTC(y, mo - 1, d, h, mi, Math.min(s, 59));
    if (y < 100 || mo < 1 || mo > 12 || new Date(wall).getUTCDate() !== d || h > 23 || mi > 59) return [];
    const tz = !m[4] ? undefined : m[7] ? "UTC" : known ?? (name ? undefined : zone);
    return [{ wall, tz: tz === here ? undefined : tz, date: !m[4], lost: Boolean(m[4] && !m[7] && name && !known) }];
  });
}
/** "-P1DT2H" as [days, ms within the day]. */
function duration(v: string): [number, number] | null {
  const m = /^\s*([+-]?)P(?:(\d{1,4})W)?(?:(\d{1,5})D)?(?:T(?:(\d{1,6})H)?(?:(\d{1,7})M)?(?:(\d{1,9})S)?)?\s*$/i.exec(v);
  if (!m || !m.slice(2).some(Boolean)) return null;
  const n = (i: number) => Number(m[i] ?? 0), sign = m[1] === "-" ? -1 : 1;
  return [sign * (n(2) * 7 + n(3)), sign * (n(4) * 3_600_000 + n(5) * 60_000 + n(6) * 1000)];
}

/** A repeat rule in this calendar's terms, or null when it cannot be held exactly. */
function ruleOf(text: string, s: Stamp): { repeat: Repeat; rule?: Rule } | null {
  const p = Object.fromEntries(text.toUpperCase().split(";").filter(Boolean).map((x) => { const i = x.indexOf("="); return [x.slice(0, i).trim(), x.slice(i + 1).trim()]; }));
  if (Object.keys(p).some((k) => !["FREQ", "INTERVAL", "COUNT", "UNTIL", "BYDAY", "BYMONTHDAY", "BYMONTH", "BYSETPOS", "WKST"].includes(k))) return null;
  const num = (v: string | undefined, max: number) => (v === undefined ? 1 : /^\+?\d{1,6}$/.test(v) && Number(v) >= 1 && Number(v) <= max ? Number(v) : null);
  const every = num(p.INTERVAL, 1000), count = num(p.COUNT, 100_000), first = new Date(s.wall);
  let repeat = ({ DAILY: "daily", WEEKLY: "weekly", MONTHLY: "monthly", YEARLY: "yearly" } as Record<string, Repeat>)[p.FREQ], days = p.BYDAY?.split(",").map((d) => d.trim().replace("+", ""));
  const monthDays = p.BYMONTHDAY?.split(",").map(Number), inMonth = repeat === "monthly" || repeat === "yearly";
  if (!repeat || !every || !count || days?.some((d) => !/^(-?[1-5])?(SU|MO|TU|WE|TH|FR|SA)$/.test(d)) || monthDays?.some((d) => !Number.isInteger(d) || !d || Math.abs(d) > 31)) return null;
  if (!inMonth && (monthDays || p.BYMONTH || p.BYSETPOS || days?.some((d) => d.length > 2))) return null;
  // In a yearly rule these count within its month. With no month named they mean the whole year.
  if (p.BYMONTH && (repeat !== "yearly" || p.BYMONTH !== String(first.getUTCMonth() + 1))) return null;
  if (repeat === "yearly" && (days || monthDays) && !p.BYMONTH) return null;
  // Outlook writes "the second Tuesday" as Tuesdays, take number 2.
  if (p.BYSETPOS) { if (days?.length !== 1 || days[0].length > 2 || monthDays || !/^(-1|[1-5])$/.test(p.BYSETPOS)) return null; days = [p.BYSETPOS + days[0]]; }
  if (repeat === "daily" && days) { if (every > 1) return null; repeat = "weekly"; }
  const rule: Rule = {};
  if (every > 1) rule.every = every;
  const own = WEEKDAYS[first.getUTCDay()];
  if (repeat === "weekly" && days && every === 1 && [...new Set(days)].sort().join() === "FR,MO,TH,TU,WE") repeat = "weekdays";
  else if (days && !(repeat === "weekly" && days.every((d) => d === own))) rule.days = [...new Set(days)];
  if (monthDays && !(!days && monthDays.length === 1 && monthDays[0] === first.getUTCDate())) rule.monthDays = [...new Set(monthDays)];
  if (rule.days && rule.every && repeat === "weekly" && p.WKST && p.WKST !== "MO") { const w = WEEKDAYS.indexOf(p.WKST); if (w < 0) return null; rule.weekStart = w; }
  if (p.COUNT) rule.count = count;
  if (p.UNTIL) {
    const u = stamps(`:${p.UNTIL}`, s.tz)[0];
    if (!u) return null;
    // A bare date means all of that day.
    rule.until = s.date ? floorDay(u.wall) : u.date ? momentOf(u.wall + DAY - 1000, s.tz) : moment(u);
  }
  // Which dates come first when the start is not one of them is left open by the standard. "Weekdays"
  // from a weekend can only mean from Monday; anything else would be a guess.
  const ev = { start: moment(s), end: 0, allDay: s.date, repeat, rule, tz: s.tz } as Event;
  if (!fits(ev) && (repeat !== "weekdays" || p.COUNT)) return null;
  return { repeat, ...(Object.keys(rule).length && { rule }) };
}

interface Raw { props: Map<string, string[]>; alarms: Array<Map<string, string>> }
const value = (line: string | undefined) => { let quoted = false; for (let i = 0; i < (line?.length ?? 0); i++) { if (line![i] === '"') quoted = !quoted; else if (line![i] === ":" && !quoted) return line!.slice(i + 1); } return ""; };

export function readIcs(text: string): IcsRead {
  const out: IcsRead = { events: [], simplified: 0, skipped: 0, cancelled: 0, zones: 0, extra: 0, later: 0, reminders: 0, over: 0 };
  const raws: Raw[] = [], path: string[] = [];
  let cur: Raw | null = null;
  for (const l of text.replace(/\r?\n[ \t]/g, "").split(/\r?\n/)) {
    const name = /^[A-Za-z0-9-]+/.exec(l)?.[0].toUpperCase();
    if (name === "BEGIN" || name === "END") {
      const what = l.slice(l.indexOf(":") + 1).trim().toUpperCase();
      if (what === "VEVENT") { if (name === "BEGIN") { cur = { props: new Map(), alarms: [] }; path.length = 0; } else { if (cur) raws.push(cur); cur = null; } }
      else if (cur && name === "BEGIN") { path.push(what); if (what === "VALARM") cur.alarms.push(new Map()); }
      else if (cur) path.pop();
    } else if (cur && name) {
      if (!path.length) cur.props.set(name, [...(cur.props.get(name) ?? []), l]);
      else if (path[path.length - 1] === "VALARM") cur.alarms[cur.alarms.length - 1].set(name, l);
    }
  }

  const get = (r: Raw, k: string) => r.props.get(k)?.[0];
  const off = (r: Raw) => value(get(r, "STATUS")).trim().toUpperCase() === "CANCELLED";
  const uid = (r: Raw) => value(get(r, "UID"));
  const gone = new Set(raws.filter((r) => uid(r) && !get(r, "RECURRENCE-ID") && off(r)).map(uid));
  /** Changed or cancelled dates of a series, by the series they belong to. */
  const moved = new Map<string, string[]>();
  for (const r of raws) { const id = get(r, "RECURRENCE-ID"); if (id && uid(r)) moved.set(uid(r), [...(moved.get(uid(r)) ?? []), id]); }

  for (const r of raws) {
    const change = get(r, "RECURRENCE-ID");
    if (off(r)) { if (!change || !uid(r)) out.cancelled++; continue; }
    if (change && gone.has(uid(r))) continue;
    const s = stamps(get(r, "DTSTART"))[0];
    if (!s) { out.skipped++; continue; }
    if (out.events.length >= MAX_EVENTS) { out.over++; continue; }
    if (s.lost) out.zones++;
    if (r.props.has("RDATE")) out.extra++;
    if (change && /;RANGE=THISANDFUTURE/i.test(change)) out.later++;

    const start = moment(s), e = stamps(get(r, "DTEND"), s.tz)[0], long = duration(value(get(r, "DURATION")));
    let end: number;
    if (s.date) end = momentOf(Math.max(s.wall, e ? floorDay(e.wall) - DAY : long ? s.wall + (long[0] - 1) * DAY : s.wall));
    else end = Math.max(start, e ? moment(e) : long ? momentOf(s.wall + long[0] * DAY, s.tz) + long[1] : start + 3_600_000);

    const rules = change ? [] : r.props.get("RRULE") ?? [], got = rules.length === 1 && !r.props.has("EXRULE") ? ruleOf(value(rules[0]), s) : null;
    if (rules.length && !got) out.simplified++;
    let rule = got?.rule;
    const keys = change ? [] : [...(r.props.get("EXDATE") ?? []), ...(moved.get(uid(r)) ?? [])].flatMap((l) => stamps(l, s.tz)).map((x) => (s.date ? floorDay(x.wall) : x.date ? momentOf(x.wall + s.wall - floorDay(s.wall), s.tz) : moment(x)));
    if (keys.length && got) rule = { ...rule, skip: [...new Set(keys)].sort((a, b) => a - b).slice(0, MAX_SKIP) };
    // With its one date moved elsewhere, or every date cancelled, there is nothing left to show.
    else if (keys.includes(s.date ? s.wall : start)) continue;

    const notes = [unesc(value(get(r, "DESCRIPTION"))), unesc(value(get(r, "LOCATION"))).trim()].map((x, i) => (i && x ? `Where: ${x}` : x)).filter(Boolean).join("\n").slice(0, 4000);
    const ev: IcsEvent = { title: unesc(value(get(r, "SUMMARY")) || "Untitled").slice(0, 300), start, allDay: s.date, repeat: got?.repeat ?? "none", notes: notes || undefined, end, remind: reminder(r, s, start, end, out), ...(rule && { rule }), ...(got && s.tz && { tz: s.tz }) };
    if (rule?.skip) { let any = false; for (const x of starts({ ...ev, id: "", color: 0 })) if (!x.skipped) { any = true; break; } if (!any) continue; }
    out.events.push(ev);
  }
  return out;
}

function reminder(r: Raw, s: Stamp, start: number, end: number, out: IcsRead): number | null {
  // Apple adds an alarm that does nothing, dated 1976, to say "none".
  const list = r.alarms.filter((a) => value(a.get("ACTION")).trim().toUpperCase() !== "NONE" && a.has("TRIGGER")).map((a) => {
    const line = a.get("TRIGGER")!, d = duration(value(line)), at = stamps(line, "UTC")[0], base = /;RELATED=END/i.test(line) ? end - start : 0;
    const before = d ? -(d[0] * DAY + d[1] + base) : at && !r.props.has("RRULE") ? start - moment(at) : NaN;
    return before / 60_000 + (s.date ? MORNING : 0);
  });
  const good = list.filter((m) => Number.isInteger(m) && m >= 0);
  if (list.length > 1 || good.length < list.length) out.reminders++;
  return good[0] ?? null;
}

/* ── What to tell the person ──────────────────────────────────────────────── */

export function importSummary(r: IcsRead): { title: string; body?: string } {
  const n = r.events.length, say = (c: number, one: string, many: string) => (c ? (c === 1 ? `1 event ${one}` : `${c} events ${many}`) : "");
  return {
    title: n ? `${n} ${n === 1 ? "event" : "events"} added` : "No events to add in that file",
    body: [
      say(r.simplified, "repeats in a way this calendar cannot show; its first date was added.", "repeat in a way this calendar cannot show; the first date of each was added."),
      say(r.extra, "has extra dates that were left out.", "have extra dates that were left out."),
      say(r.later, "changes all later dates of a series; only its own date was changed.", "change all later dates of a series; only their own dates were changed."),
      say(r.zones, "names a time zone this browser does not know; its time was taken as local time.", "name a time zone this browser does not know; their times were taken as local time."),
      say(r.reminders, "has reminders this calendar cannot keep in full.", "have reminders this calendar cannot keep in full."),
      say(r.cancelled, "was cancelled and left out.", "were cancelled and left out."),
      say(r.skipped, "had no date that could be read and was left out.", "had no date that could be read and were left out."),
      say(r.over, `was left out: one file can add ${MAX_EVENTS}.`, `were left out: one file can add ${MAX_EVENTS}.`),
    ].filter(Boolean).join(" ") || undefined,
  };
}
