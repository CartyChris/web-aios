"use client";

/** Calendar events, alarms and timers, and the one clock that watches them. In the kernel
 *  because they must ring whichever app is open. They ring while Web-AIOS is open in some
 *  tab; a web page cannot wake a computer, and the apps say so. */

import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { followTabs } from "./follow-tabs";
import { bus } from "./bus";
import { useTasks } from "./tasks";
import { readEvent, type Alarm, type Event } from "@/lib/calendar";
import { LATE, dueBetween, missed, nextDue, type Due, type Sources } from "@/lib/due";
import { ringing } from "@/lib/tasks";

export interface Timer { id: string; label: string; /** How long it was set for. */ len: number; /** When it ends, or null while paused. */ end: number | null; /** What was left when paused. */ left: number }
export interface Ringing { id: string; title: string; body: string; snooze: boolean }
interface Store {
  events: Event[]; alarms: Alarm[]; timers: Timer[]; zones: string[]; ringing: Ringing[];
  set: (p: Partial<Omit<Store, "set">>) => void;
}
const list = <T,>(x: unknown, ok: (v: T) => boolean): T[] => (Array.isArray(x) ? (x as T[]).filter((v) => v && typeof v === "object" && ok(v)) : []);

export const useAlarms = create<Store>()(
  persist((set) => ({ events: [], alarms: [], timers: [], zones: ["Europe/London", "Asia/Tokyo"], ringing: [], set: (p) => set(p) }), {
    name: "webaios.calendar.v1",
    storage: createJSONStorage(() => localStorage),
    partialize: ({ events, alarms, timers, zones }) => ({ events, alarms, timers, zones }),
    merge: (raw, now) => {
      const p = (raw ?? {}) as Partial<Store>;
      return {
        ...now,
        events: list<Event>(p.events, () => true).flatMap((e) => readEvent(e) ?? []),
        alarms: list<Alarm>(p.alarms, (a) => Number.isInteger(a.h) && Number.isInteger(a.m) && Array.isArray(a.days)),
        timers: list<Timer>(p.timers, (t) => Number.isFinite(t.len)),
        zones: Array.isArray(p.zones) ? p.zones.filter((z) => typeof z === "string") : now.zones,
      };
    },
  }),
);
followTabs(useAlarms);

export const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

export function ring(r: Ringing) {
  const s = useAlarms.getState();
  if (s.ringing.some((x) => x.id === r.id)) return;
  s.set({ ringing: [...s.ringing, r] });
  bus.emit("notify", { title: r.title, body: r.body, kind: "info" });
}
export function addTimer(minutes: number, label: string) {
  const len = Math.round(minutes * 60_000);
  useAlarms.setState((s) => ({ timers: [...s.timers, { id: newId(), label, len, left: len, end: Date.now() + len }] }));
}
export const dismiss = (id: string) => useAlarms.setState((s) => ({ ringing: s.ringing.filter((r) => r.id !== id) }));
export function snooze(r: Ringing, minutes = 5) {
  dismiss(r.id);
  addTimer(minutes, r.title);
}

/** When the clock was last looked at. In its own key: it changes every minute, and the store may hold years of events. */
const SEEN = "webaios.calendar.seen";
let checked = 0, wake: ReturnType<typeof setTimeout> | undefined;

const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
function ringFor(d: Due, now: number) {
  const body = d.kind === "timer" ? (now - d.at > 5000 ? `Finished at ${time(d.at)}` : "Time is up") : d.allDay ? "Today" : d.kind === "event" ? `At ${time(d.start)}` : d.kind === "task" ? `Due at ${time(d.at)}` : time(d.at);
  ring({ id: d.id, title: d.title, body, snooze: d.kind !== "timer" });
}

function check() {
  const now = Date.now(), s = useAlarms.getState(), t = useTasks.getState(), from = Math.min(checked || now, now);
  const all: Sources = { alarms: s.alarms, timers: s.timers, events: s.events, tasks: ringing(t.tasks, t.columns) };
  checked = now;
  try { localStorage.setItem(SEEN, String(now)); } catch { /* storage is full or blocked: only the missed notice depends on it */ }
  const due = dueBetween(all, from, now), done = new Set(due.map((d) => d.of));
  if (due.some((d) => d.kind === "timer" || (d.kind === "alarm" && s.alarms.some((a) => a.id === d.of && !a.days.length)))) {
    useAlarms.setState({ alarms: s.alarms.map((a) => (a.days.length || !done.has(a.id) ? a : { ...a, on: false })), timers: s.timers.filter((x) => !done.has(x.id)) });
  }
  for (const d of due) if (now - d.at <= LATE) ringFor(d, now);
  const today = new Date(now).toDateString();
  const gone = missed(due.filter((d) => now - d.at > LATE), now, (ms, allDay) => { const day = new Date(ms); return day.toDateString() === today ? (allDay ? "today" : time(ms)) : `${day.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })}${allDay ? "" : `, ${time(ms)}`}`; });
  if (gone) bus.emit("notify", { ...gone, kind: "info", target: { appId: "calendar" } });
  clearTimeout(wake);
  wake = setTimeout(check, Math.max(50, nextDue({ ...all, alarms: useAlarms.getState().alarms, timers: useAlarms.getState().timers }, now, now + 60_000) - now));
}

let running = false;
export function startAlarms() {
  if (running || typeof window === "undefined") return;
  running = true;
  // From where the last visit left off, so what was due in between is not passed over in silence.
  let seen = 0;
  try { seen = Number(localStorage.getItem(SEEN)); } catch { /* storage is blocked */ }
  checked = seen > 0 ? seen : Date.now();
  check();
  // Ringing is state too, but a change to it moves nothing that is due.
  const again = () => { clearTimeout(wake); wake = setTimeout(check, 30); };
  useAlarms.subscribe((s, was) => { if (s.alarms !== was.alarms || s.timers !== was.timers || s.events !== was.events) again(); });
  useTasks.subscribe((s, was) => { if (s.tasks !== was.tasks || s.columns !== was.columns) again(); });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) check(); });
}
