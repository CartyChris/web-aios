/* What is due, and what went by unheard. PURE: kernel/alarms.ts rings, this decides.

   Reminders, alarms, timers and tasks all become one list of `Due`. What is only just late
   rings; what is older, because Web-AIOS was closed or the computer slept, is told in one notice. */

import { nextRing, type Alarm } from "./calendar";
import { DAY, floorDay, momentOf, occurrences, wallOf, type Event, type Occurrence } from "./recur";

export interface Due {
  /** This one ring. */ id: string;
  /** What it belongs to, the same each time it repeats. */ of: string;
  kind: "alarm" | "timer" | "event" | "task"; title: string;
  /** When it should have been heard. */ at: number;
  /** When the thing itself is: a reminder comes before its event. */ start: number;
  allDay: boolean;
}
export interface Sources {
  alarms: readonly Alarm[];
  timers: ReadonlyArray<{ id: string; label: string; end: number | null }>;
  events: readonly Event[];
  /** Open tasks with a time of day. */
  tasks: ReadonlyArray<{ id: string; title: string; due: number }>;
}
/** Later than this is missed instead of rung. */
export const LATE = 10 * 60_000;
const WEEK = 7 * DAY;

/** All-day events remind from 9:00 that morning, not from midnight. */
const remindAt = (o: Occurrence) => (o.ev.allDay ? momentOf(floorDay(wallOf(o.start)) + 9 * 3_600_000) : o.start) - (o.ev.remind ?? 0) * 60_000;
const reminders = (events: readonly Event[], from: number, to: number) =>
  events.flatMap((ev) => (ev.remind === null ? [] : occurrences([ev], from - DAY, to + ev.remind * 60_000 + 1))).map((o) => ({ o, at: remindAt(o) })).filter((x) => x.at > from && x.at <= to);

/** Everything that came due after `from`, up to and including `now`, oldest first. */
export function dueBetween(s: Sources, from: number, now: number): Due[] {
  const out: Due[] = [], recent = Math.max(from, now - WEEK);
  for (const a of s.alarms) {
    // One that rings once has to be found however long ago it was, to be switched off.
    for (let at = nextRing(a, a.days.length ? recent : from); at !== null && at <= now; at = a.days.length ? nextRing(a, at) : null) out.push({ id: `${a.id}:${at}`, of: a.id, kind: "alarm", title: a.label || "Alarm", at, start: at, allDay: false });
  }
  for (const t of s.timers) if (t.end !== null && t.end <= now) out.push({ id: t.id, of: t.id, kind: "timer", title: t.label || "Timer", at: t.end, start: t.end, allDay: false });
  for (const { o, at } of reminders(s.events, recent, now)) out.push({ id: `${o.ev.id}:${o.start}`, of: o.ev.id, kind: "event", title: o.ev.title, at, start: o.start, allDay: o.ev.allDay });
  for (const t of s.tasks) if (t.due > recent && t.due <= now) out.push({ id: `task:${t.id}:${t.due}`, of: `task:${t.id}`, kind: "task", title: t.title, at: t.due, start: t.due, allDay: false });
  return out.sort((a, b) => a.at - b.at);
}

/** The next moment anything is due, no later than `limit`. */
export function nextDue(s: Sources, now: number, limit: number): number {
  let soon = limit;
  for (const a of s.alarms) soon = Math.min(soon, nextRing(a, now) ?? limit);
  for (const t of s.timers) if (t.end !== null) soon = Math.min(soon, t.end);
  for (const { at } of reminders(s.events, now, limit)) soon = Math.min(soon, at);
  for (const t of s.tasks) if (t.due > now) soon = Math.min(soon, t.due);
  return soon;
}

/** One notice for what went by, newest first, or null. `when` spells a moment out in the person's own clock. */
export function missed(due: readonly Due[], now: number, when: (ms: number, allDay: boolean) => string, cap = 5): { title: string; body: string } | null {
  // A daily alarm that went by five times is one line, not five.
  const by = new Map<string, { d: Due; times: number }>();
  for (const d of [...due].sort((a, b) => b.at - a.at)) {
    if (d.at < now - WEEK || d.at > now) continue;
    const had = by.get(d.of);
    if (had) had.times++; else by.set(d.of, { d, times: 1 });
  }
  const all = [...by.values()];
  if (!all.length) return null;
  const lines = all.slice(0, cap).map(({ d, times }) => `${d.title} (${when(d.start, d.allDay)}${times > 1 ? `, ${times} times` : ""})`);
  if (all.length > cap) lines.push(`and ${all.length - cap} more`);
  return { title: all.length === 1 ? "Missed while you were away" : `${all.length} missed while you were away`, body: lines.join(", ") };
}
