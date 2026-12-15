/* Calendar, alarms and timers: which day, which moment. PURE: "now" always arrives as an
   argument. Days are stepped with the local calendar, never by adding 24 hours, so a daily
   event stays at 9:00 across a clock change. */

export type Repeat = "none" | "daily" | "weekdays" | "weekly" | "monthly" | "yearly";
export interface Event { id: string; title: string; /** Local wall time in ms. */ start: number; end: number; allDay: boolean; repeat: Repeat; color: number; notes?: string; /** Minutes before to remind, or null. */ remind: number | null }
export interface Occurrence { ev: Event; start: number; end: number }

const day = (ms: number) => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); };
export const dayKey = (d: Date) => d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
export const plusDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes());

/** The six weeks a month is drawn in. `first` is the first day of the week: 0 Sunday, 1 Monday. */
export function monthGrid(year: number, month: number, first = 0): Date[] {
  const lead = (new Date(year, month, 1).getDay() - first + 7) % 7;
  return Array.from({ length: 42 }, (_, i) => new Date(year, month, 1 - lead + i));
}

/** Every time these events happen between two moments, in order. */
export function occurrences(events: readonly Event[], from: number, to: number): Occurrence[] {
  const out: Occurrence[] = [];
  for (const ev of events) {
    const long = Math.max(0, ev.end - ev.start), s = new Date(ev.start);
    const add = (d: Date) => { const at = d.getTime(); if (at >= ev.start && at < to && at + Math.max(long, 1) > from) out.push({ ev, start: at, end: at + long }); };
    if (ev.repeat === "none") { add(s); continue; }
    if (ev.repeat === "monthly" || ev.repeat === "yearly") {
      const step = ev.repeat === "yearly" ? 12 : 1, f = new Date(Math.max(from - long, ev.start));
      let k = Math.max(0, Math.floor(((f.getFullYear() - s.getFullYear()) * 12 + f.getMonth() - s.getMonth()) / step) - 1);
      for (;; k++) {
        const d = new Date(s.getFullYear(), s.getMonth() + k * step, s.getDate(), s.getHours(), s.getMinutes());
        // The 31st does not exist in every month: such a month is skipped, as calendars do.
        if (new Date(s.getFullYear(), s.getMonth() + k * step, 1).getTime() >= to) break;
        if (d.getDate() === s.getDate()) add(d);
      }
      continue;
    }
    const step = ev.repeat === "weekly" ? 7 : 1, skip = Math.max(0, Math.floor((day(from - long).getTime() - day(ev.start).getTime()) / 86_400_000 / step) - 1);
    for (let d = plusDays(s, skip * step); d.getTime() < to; d = plusDays(d, step)) if (ev.repeat !== "weekdays" || (d.getDay() > 0 && d.getDay() < 6)) add(d);
  }
  return out.sort((a, b) => a.start - b.start || b.end - a.end);
}

/** Side-by-side columns for overlapping events in a day view. */
export function columns(list: readonly Occurrence[]): Array<{ o: Occurrence; col: number; of: number }> {
  const out: Array<{ o: Occurrence; col: number; of: number }> = [];
  let group: Array<{ o: Occurrence; col: number; of: number }> = [], until = -Infinity, ends: number[] = [];
  const close = () => { for (const g of group) g.of = ends.length; group = []; ends = []; };
  for (const o of [...list].sort((a, b) => a.start - b.start)) {
    if (o.start >= until) close();
    let col = ends.findIndex((e) => e <= o.start);
    if (col < 0) col = ends.length;
    ends[col] = Math.max(o.end, o.start + 1); until = Math.max(...ends);
    const g = { o, col, of: 1 }; group.push(g); out.push(g);
  }
  close();
  return out;
}

/* ── Alarms ───────────────────────────────────────────────────────────────── */

export interface Alarm { id: string; h: number; m: number; /** Days of the week it rings, 0 Sunday. Empty rings once. */ days: number[]; label: string; on: boolean }
/** The next moment this alarm rings, strictly after `now`. */
export function nextRing(a: Alarm, now: number): number | null {
  if (!a.on) return null;
  const d = new Date(now);
  for (let i = 0; i < 8; i++) {
    const t = new Date(d.getFullYear(), d.getMonth(), d.getDate() + i, a.h, a.m);
    if (t.getTime() > now && (!a.days.length || a.days.includes(t.getDay()))) return t.getTime();
  }
  return null;
}
export function spell(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), p = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${p(m)}:${p(s % 60)}` : `${p(m)}:${p(s % 60)}`;
}

/* ── Calendar files ───────────────────────────────────────────────────────── */

const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/([,;])/g, "\\$1");
const unesc = (s: string) => s.replace(/\\([nN,;\\])/g, (_, c: string) => (c === "n" || c === "N" ? "\n" : c));
const RULE: Record<Repeat, string> = { none: "", daily: "FREQ=DAILY", weekdays: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", weekly: "FREQ=WEEKLY", monthly: "FREQ=MONTHLY", yearly: "FREQ=YEARLY" };
const stampOf = (ms: number, dateOnly: boolean) => { const d = new Date(ms), p = (n: number) => String(n).padStart(2, "0"), ymd = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`; return dateOnly ? ymd : `${ymd}T${p(d.getHours())}${p(d.getMinutes())}00`; };
/** Lines over 75 bytes are folded, as the format requires. */
const fold = (l: string) => { const out: string[] = []; let cur = "", n = 0; for (const c of l) { const b = c.codePointAt(0)! < 128 ? 1 : c.codePointAt(0)! < 2048 ? 2 : c.codePointAt(0)! < 65536 ? 3 : 4; if (n + b > 74) { out.push(cur); cur = " "; n = 1; } cur += c; n += b; } return [...out, cur].join("\r\n"); };

export function writeIcs(events: readonly Event[], stamp: string): string {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Web-AIOS//Calendar//EN"];
  for (const e of events) {
    lines.push("BEGIN:VEVENT", `UID:${e.id}@web-aios`, `DTSTAMP:${stamp}`);
    // An all-day event ends on the day after its last, by the standard.
    if (e.allDay) lines.push(`DTSTART;VALUE=DATE:${stampOf(e.start, true)}`, `DTEND;VALUE=DATE:${stampOf(plusDays(new Date(e.end), 1).getTime(), true)}`);
    else lines.push(`DTSTART:${stampOf(e.start, false)}`, `DTEND:${stampOf(e.end, false)}`);
    lines.push(`SUMMARY:${esc(e.title)}`);
    if (e.notes) lines.push(`DESCRIPTION:${esc(e.notes)}`);
    if (RULE[e.repeat]) lines.push(`RRULE:${RULE[e.repeat]}`);
    if (e.remind !== null) lines.push("BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:Reminder", `TRIGGER:-PT${e.remind}M`, "END:VALARM");
    lines.push("END:VEVENT");
  }
  return [...lines, "END:VCALENDAR", ""].map(fold).join("\r\n");
}

/** Read events from a calendar file. Repeats we cannot show exactly come in as one event, and are counted. */
export function readIcs(text: string): { events: Array<Omit<Event, "id" | "color">>; simplified: number; skipped: number } {
  const lines = text.replace(/\r?\n[ \t]/g, "").split(/\r?\n/), events: Array<Omit<Event, "id" | "color">> = [];
  let cur: Record<string, string> | null = null, inner = 0, simplified = 0, skipped = 0;
  const when = (v?: string): { ms: number; date: boolean } | null => {
    const m = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)?(Z)?)?$/.exec(v ?? "");
    if (!m) return null;
    const [y, mo, d, h, mi] = [m[1], m[2], m[3], m[4] ?? "0", m[5] ?? "0"].map(Number);
    return { ms: m[7] ? Date.UTC(y, mo - 1, d, h, mi) : new Date(y, mo - 1, d, h, mi).getTime(), date: !m[4] };
  };
  for (const l of lines) {
    if (l === "BEGIN:VEVENT") { cur = {}; inner = 0; continue; }
    if (!cur) continue;
    if (l.startsWith("BEGIN:")) { inner++; continue; }
    if (l.startsWith("END:") && l !== "END:VEVENT") { inner--; continue; }
    if (l === "END:VEVENT") {
      const s = when(cur.DTSTART), e = when(cur.DTEND);
      if (!s) { skipped++; cur = null; continue; }
      const rule = cur.RRULE ?? "", freq = /FREQ=(\w+)/.exec(rule)?.[1]?.toLowerCase() ?? "";
      const plain = !/INTERVAL=(?!1\b)|COUNT|UNTIL|BYSETPOS|BYMONTHDAY=.*,|BYDAY/.test(rule);
      const repeat: Repeat = !rule ? "none" : /BYDAY=MO,TU,WE,TH,FR(;|$)/.test(rule) ? "weekdays" : plain && ["daily", "weekly", "monthly", "yearly"].includes(freq) ? (freq as Repeat) : "none";
      if (rule && repeat === "none") simplified++;
      const trig = /^-PT?(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?/.exec(cur.TRIGGER ?? "");
      events.push({
        title: unesc(cur.SUMMARY ?? "Untitled").slice(0, 300), start: s.ms, allDay: s.date, repeat, notes: cur.DESCRIPTION ? unesc(cur.DESCRIPTION).slice(0, 4000) : undefined,
        end: s.date ? (e ? plusDays(new Date(e.ms), -1).getTime() : s.ms) : Math.max(s.ms, e?.ms ?? s.ms + 3_600_000), remind: trig ? Number(trig[1] ?? 0) * 1440 + Number(trig[2] ?? 0) * 60 + Number(trig[3] ?? 0) : null,
      });
      cur = null; continue;
    }
    const at = l.indexOf(":"), name = l.slice(0, at).split(";")[0].toUpperCase();
    if (at > 0 && (inner === 0 || name === "TRIGGER")) cur[name] ??= l.slice(at + 1);
  }
  return { events, simplified, skipped };
}
