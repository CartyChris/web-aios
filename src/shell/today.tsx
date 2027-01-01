"use client";

import { useMemo, useState } from "react";
import { useAlarms } from "@/kernel/alarms";
import { useTasks } from "@/kernel/tasks";
import { bus } from "@/kernel/bus";
import { doneColumn } from "@/lib/tasks";
import { dayKey, monthGrid, occurrences } from "@/lib/calendar";
import { useNow } from "@/lib/useNow";
import { cn } from "@/lib/cn";
import { Icon } from "./icons";

/* Today: what the clock opens, and a widget. Read from the Calendar and Tasks apps. */

const open = (appId: string, args?: Record<string, unknown>) => { bus.emit("app:open", { appId, args }); bus.emit("shell:show-app", { appId }); };
const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

/** One day's events and open tasks, in the order they happen. Today also carries what is overdue. */
function useDay(day: Date, now: number) {
  const events = useAlarms((s) => s.events), tasks = useTasks((s) => s.tasks), columns = useTasks((s) => s.columns);
  return useMemo(() => {
    const from = day.getTime(), to = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime();
    const done = doneColumn(columns), today = dayKey(new Date(now)) === dayKey(day);
    return [
      ...occurrences(events, from, to).map((o) => ({ key: `${o.ev.id}:${o.start}`, at: o.ev.allDay ? from : o.start, when: o.ev.allDay ? "All day" : clock(o.start), title: o.ev.title || "Untitled event", app: "calendar", past: o.end <= now, on: !o.ev.allDay && o.start <= now && o.end > now, late: false })),
      ...tasks.filter((t) => t.due !== undefined && !t.archivedAt && t.column !== done && t.due < to && (t.due >= from || today))
        .map((t) => ({ key: t.id, at: Math.max(from, t.due!), when: t.due! < from ? "Overdue" : t.dueHasTime ? clock(t.due!) : "Today", title: t.title, app: "tasks", past: false, on: false, late: t.due! < now && (t.due! < from || !!t.dueHasTime) })),
    ].sort((a, b) => a.at - b.at);
  }, [events, tasks, columns, day, now]);
}

function DayList({ day, now, max, empty }: { day: Date; now: number; max?: number; empty: string }) {
  const rows = useDay(day, now), shown = max ? rows.filter((r) => !r.past).slice(0, max) : rows;
  if (!shown.length) return <div className="px-1 py-1.5 text-[12px] text-[var(--os-muted)]">{empty}</div>;
  return (
    <div>
      {shown.map((r) => (
        <button key={r.key} className={cn("day-row", r.past && "opacity-50")} onClick={() => open(r.app)}>
          <Icon name={r.app === "calendar" ? "calendar" : "tasks"} size={12} style={{ color: r.late ? "var(--os-danger)" : "var(--accent)" }} />
          <span className={cn("w-[58px] shrink-0 tabular-nums text-[11px]", r.late ? "text-[var(--os-danger)]" : "text-[var(--os-muted)]")}>{r.on ? "Now" : r.when}</span>
          <span className="min-w-0 flex-1 truncate">{r.title}</span>
        </button>
      ))}
      {max !== undefined && rows.filter((r) => !r.past).length > max && <button className="day-row text-[var(--os-muted)]" onClick={() => open("desk")}>{rows.filter((r) => !r.past).length - max} more</button>}
    </div>
  );
}

/** What the clock in the top bar opens: a month, and the day picked in it. */
export function TodayPanel({ onClose }: { onClose: () => void }) {
  const now = useNow(60_000), today = startOf(new Date(now));
  const [picked, setPicked] = useState<Date | null>(null);
  const [month, setMonth] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1));
  const day = picked ?? today;
  const events = useAlarms((s) => s.events);
  const grid = monthGrid(month.getFullYear(), month.getMonth());
  const busy = useMemo(() => {
    const g = monthGrid(month.getFullYear(), month.getMonth()), end = new Date(g[41].getFullYear(), g[41].getMonth(), g[41].getDate() + 1);
    return new Set(occurrences(events, g[0].getTime(), end.getTime()).map((o) => dayKey(new Date(o.start))));
  }, [events, month]);
  const turn = (n: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1));
  return (
    <div data-today-panel>
      <div className="mb-2 flex items-center gap-1">
        <span className="flex-1 text-[13px] font-semibold">{month.toLocaleDateString([], { month: "long", year: "numeric" })}</span>
        <button className="os-icon-btn" onClick={() => turn(-1)} aria-label="Previous month"><Icon name="chevronRight" size={12} style={{ transform: "rotate(180deg)" }} /></button>
        <button className="os-btn !px-2 !py-0.5 text-[11px]" onClick={() => { setPicked(null); setMonth(new Date(today.getFullYear(), today.getMonth(), 1)); }}>Today</button>
        <button className="os-icon-btn" onClick={() => turn(1)} aria-label="Next month"><Icon name="chevronRight" size={12} /></button>
      </div>
      <div className="month-grid" role="grid" aria-label="Month">
        {["S", "M", "T", "W", "T", "F", "S"].map((d, i) => <span key={i} className="text-[11px] text-[var(--os-muted)]" aria-hidden>{d}</span>)}
        {grid.map((d) => (
          <button
            key={d.getTime()} className="month-day" data-out={d.getMonth() !== month.getMonth() || undefined} data-today={dayKey(d) === dayKey(today) || undefined} data-busy={busy.has(dayKey(d)) || undefined}
            aria-pressed={dayKey(d) === dayKey(day)} aria-label={`${d.toLocaleDateString([], { month: "long", day: "numeric" })}${busy.has(dayKey(d)) ? ", has events" : ""}`} onClick={() => setPicked(d)}
          >{d.getDate()}</button>
        ))}
      </div>
      <div className="mt-2.5 border-t border-[var(--border)] pt-2">
        <div className="os-label mb-1">{day.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })}</div>
        <div className="max-h-52 overflow-y-auto"><DayList day={day} now={now} empty="Nothing planned." /></div>
      </div>
      <div className="mt-2 flex gap-1.5">
        <button className="os-btn flex-1 !py-1 text-[11px]" onClick={() => { open("calendar"); onClose(); }}>Calendar</button>
        <button className="os-btn flex-1 !py-1 text-[11px]" onClick={() => { open("tasks"); onClose(); }}>Tasks</button>
        <button className="os-btn flex-1 !py-1 text-[11px]" onClick={() => { open("desk"); onClose(); }}>Desk</button>
      </div>
    </div>
  );
}

export function TodayWidget() {
  const now = useNow(60_000);
  const day = useMemo(() => startOf(new Date(now)), [now]);
  return (
    <div className="flex h-full flex-col">
      <div className="mb-1 flex items-center"><span className="flex-1 text-[12px] font-semibold">Today</span><button className="text-[11px] text-[var(--os-muted)] hover:text-[var(--text)]" onClick={() => open("desk")}>Desk</button></div>
      <div className="min-h-0 flex-1 overflow-hidden"><DayList day={day} now={now} max={4} empty="Nothing due and nothing planned. Events and tasks with a date show here." /></div>
    </div>
  );
}

/** The day on a phone's first page, under the apps: what is next, and a question to ask. */
export function PhoneToday() {
  const now = useNow(60_000);
  const day = useMemo(() => startOf(new Date(now)), [now]);
  return (
    <div className="glass mt-5 grid gap-1.5 rounded-[20px] p-3" data-phone-today>
      <div className="flex items-center text-[13px] font-semibold"><span className="flex-1">{day.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })}</span><button className="px-1 text-[12px] font-normal text-[var(--os-muted)]" onClick={() => open("desk")}>Desk</button></div>
      <DayList day={day} now={now} max={2} empty="Nothing planned today." />
      <div className="h-10 border-t border-[var(--border)] pt-1.5"><AskWidget /></div>
    </div>
  );
}

/** A question for AIOS Chat, from the desktop. */
export function AskWidget() {
  const [q, setQ] = useState("");
  const send = (e: React.FormEvent) => { e.preventDefault(); const p = q.trim(); if (!p) return; setQ(""); bus.emit("aios-chat:ask", { prompt: p }); };
  return (
    <form className="flex h-full items-center gap-2" onSubmit={send}>
      <Icon name="sparkles" size={16} style={{ color: "var(--accent-ink)" }} />
      <input className="ask-widget" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ask, or say what to do" aria-label="Ask AIOS Chat" />
      <button className="os-btn !px-2 !py-1" type="submit" disabled={!q.trim()} aria-label="Ask"><Icon name="play" size={12} /></button>
    </form>
  );
}
