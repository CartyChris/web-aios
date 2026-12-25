"use client";

/** Calendar events, alarms and timers, and the one clock that watches them. In the kernel
 *  because they must ring whichever app is open. They ring while Web-AIOS is open in some
 *  tab; a web page cannot wake a computer, and the apps say so. */

import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { followTabs } from "./follow-tabs";
import { bus } from "./bus";
import { nextRing, occurrences, type Alarm, type Event } from "@/lib/calendar";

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
        events: list<Event>(p.events, (e) => typeof e.id === "string" && Number.isFinite(e.start) && Number.isFinite(e.end)),
        alarms: list<Alarm>(p.alarms, (a) => Number.isInteger(a.h) && Number.isInteger(a.m) && Array.isArray(a.days)),
        timers: list<Timer>(p.timers, (t) => Number.isFinite(t.len)),
        zones: Array.isArray(p.zones) ? p.zones.filter((z) => typeof z === "string") : now.zones,
      };
    },
  }),
);
followTabs(useAlarms);

export const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

function ring(r: Ringing) {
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

/** Late by more than this (a laptop was asleep) is reported as missed instead of rung. */
const LATE = 10 * 60_000;
let checked = 0, wake: ReturnType<typeof setTimeout> | undefined;

function check() {
  const now = Date.now(), s = useAlarms.getState(), from = checked || now;
  checked = now;
  let soon = now + 60_000;
  const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const alarms = s.alarms.map((a) => {
    const at = nextRing(a, from);
    if (at === null) return a;
    if (at > now) { soon = Math.min(soon, at); return a; }
    if (now - at > LATE) bus.emit("notify", { title: `Missed alarm: ${a.label || time(at)}`, body: `It was set for ${time(at)}.`, kind: "warn" });
    else ring({ id: `${a.id}:${at}`, title: a.label || "Alarm", body: time(at), snooze: true });
    const next = nextRing(a, now);
    if (a.days.length && next) soon = Math.min(soon, next);
    return a.days.length ? a : { ...a, on: false };
  });
  const done: Timer[] = [];
  for (const t of s.timers) if (t.end !== null) { if (t.end <= now) done.push(t); else soon = Math.min(soon, t.end); }
  for (const o of occurrences(s.events.filter((e) => e.remind !== null), from, now + 15 * 86_400_000)) {
    // An all-day event reminds from 9:00 that morning, not from midnight.
    const at = o.start + (o.ev.allDay ? 9 * 3_600_000 : 0) - o.ev.remind! * 60_000;
    if (at > now) soon = Math.min(soon, at);
    else if (at > from) ring({ id: `${o.ev.id}:${o.start}`, title: o.ev.title, body: o.ev.allDay ? "Today" : `At ${time(o.start)}`, snooze: true });
  }
  if (done.length || alarms.some((a, i) => a !== s.alarms[i])) {
    useAlarms.setState({ alarms, timers: s.timers.filter((t) => !done.includes(t)) });
    for (const t of done) ring({ id: t.id, title: t.label || "Timer", body: now - t.end! > 5000 ? `Finished at ${time(t.end!)}` : "Time is up", snooze: false });
  }
  clearTimeout(wake);
  wake = setTimeout(check, Math.max(50, soon - now));
}

let running = false;
export function startAlarms() {
  if (running || typeof window === "undefined") return;
  running = true;
  checked = Date.now();
  check();
  // Ringing is state too, but a change to it moves nothing that is due.
  useAlarms.subscribe((s, was) => { if (s.alarms !== was.alarms || s.timers !== was.timers || s.events !== was.events) { clearTimeout(wake); wake = setTimeout(check, 30); } });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) check(); });
}
