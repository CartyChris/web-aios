"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AppProps } from "@/kernel/types";
import { bus } from "@/kernel/bus";
import { useAlarms, newId } from "@/kernel/alarms";
import { columns, dated, dayAt, dayKey, fits, importSummary, monthGrid, occurrences, readIcs, repeatText, reshaped, writeIcs, type Event, type Occurrence, type Repeat } from "@/lib/calendar";
import { toLocalIso, fromLocalIso } from "@/lib/quickadd";
import { download } from "@/lib/format";
import { Icon } from "@/shell/icons";
import { useAsked } from "./_asked";
import { cn } from "@/lib/cn";
import { useTasks } from "@/kernel/tasks";
import { doneColumn, parseEntry } from "@/lib/tasks";
import { useKeys, useSize } from "./_games";
import { motionOn } from "@/shell/motion";

/* Calendar: month, week and day, with the dated tasks from Tasks shown beside events. What
   happens when is in lib/calendar.ts; reminders ring from kernel/alarms.ts. */

type View = "month" | "week" | "day";
const COLORS = ["#4cc9f0", "#80ed99", "#f9c74f", "#ff9f45", "#ff6b81", "#b388ff"];
const REPEATS: Array<[Repeat, string]> = [["none", "Does not repeat"], ["daily", "Every day"], ["weekdays", "Every weekday"], ["weekly", "Every week"], ["monthly", "Every month"], ["yearly", "Every year"]];
const REMIND: Array<[number | null, string]> = [[null, "No reminder"], [0, "When it starts"], [5, "5 minutes before"], [15, "15 minutes before"], [60, "1 hour before"], [1440, "1 day before"]];
const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const midnight = (d: Date) => dayAt(d);
const shortDate = (ms: number) => new Date(ms).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
const HOUR = 44;

export default function Calendar({ args, win }: AppProps) {
  const events = useAlarms((s) => s.events), set = useAlarms((s) => s.set), tasks = useTasks((s) => s.tasks), columnsOf = useTasks((s) => s.columns);
  const [view, setView] = useState<View>("month");
  const [at, setAt] = useState(() => midnight(new Date()));
  const [now, setNow] = useState(() => new Date());
  const [edit, setEdit] = useState<Event | null>(null);
  const [quick, setQuick] = useState("");
  const wrap = useRef<HTMLDivElement>(null), page = useRef<HTMLDivElement>(null), file = useRef<HTMLInputElement>(null), { w } = useSize(wrap), small = w < 620;
  const [first] = useState(() => { try { const l = new Intl.Locale(navigator.language) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } }; return (l.getWeekInfo?.() ?? l.weekInfo)?.firstDay === 1 ? 1 : 0; } catch { return 0; } });
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 30_000); return () => clearInterval(t); }, []);

  // Open one event: { id }. One that repeats is shown on its next day.
  useAsked({ win, args }, useCallback((id: string) => {
    const ev = useAlarms.getState().events.find((x) => x.id === id);
    if (!ev) return;
    const today = midnight(new Date());
    setAt(midnight(new Date(occurrences([ev], today.getTime(), dayAt(today, 366).getTime())[0]?.start ?? ev.start)));
    setEdit(ev);
  }, []), "id");

  const days = view === "month" ? monthGrid(at.getFullYear(), at.getMonth(), first) : view === "week" ? Array.from({ length: 7 }, (_, i) => dayAt(at, i - ((at.getDay() - first + 7) % 7))) : [at];
  const from = days[0].getTime(), to = dayAt(days[days.length - 1], 1).getTime();
  const done = doneColumn(columnsOf);
  const due: Occurrence[] = tasks.filter((t) => t.due !== undefined && !t.archivedAt && t.column !== done && t.due >= from && t.due < to)
      .map((t) => ({ start: t.due!, end: t.due! + (t.dueHasTime ? 1_800_000 : 0), ev: { id: `task:${t.id}`, title: t.title, start: t.due!, end: t.due!, allDay: !t.dueHasTime, repeat: "none", color: -1, remind: null } }));
  const all = [...occurrences(events, from, to), ...due].sort((a, b) => Number(b.ev.allDay) - Number(a.ev.allDay) || a.start - b.start);
  const on = (d: Date) => { const a = d.getTime(), b = dayAt(d, 1).getTime(); return all.filter((o) => o.start < b && (o.ev.allDay ? o.end >= a : Math.max(o.end, o.start + 1) > a)); };

  const go = (n: number) => {
    setAt(n === 0 ? midnight(new Date()) : view === "month" ? new Date(at.getFullYear(), at.getMonth() + n, 1) : dayAt(at, n * (view === "week" ? 7 : 1)));
    if (n && motionOn()) page.current?.animate([{ opacity: 0.3, transform: `translateX(${n * 26}px)` }, { opacity: 1, transform: "none" }], { duration: 170, easing: "ease-out" });
  };
  const draft = (d: Date, hour?: number): Event => { const s = new Date(d.getFullYear(), d.getMonth(), d.getDate(), hour ?? Math.min(22, now.getHours() + 1)).getTime(); return { id: "", title: "", start: s, end: s + 3_600_000, allDay: false, repeat: "none", color: 0, remind: 15 }; };
  const open = (o: Occurrence) => { if (o.ev.color < 0) bus.emit("app:open", { appId: "tasks", args: { id: o.ev.id.slice("task:".length) } }); else setEdit(o.ev); };
  const save = (e: Event) => { set({ events: e.id ? events.map((x) => (x.id === e.id ? dated(reshaped(x, e)) : x)) : [...events, dated({ ...e, id: newId() })] }); setEdit(null); };
  const add = () => {
    const q = parseEntry(quick, new Date());
    if (!q.title) return;
    const d = q.due === null ? at : new Date(q.due), start = q.hasTime ? d.getTime() : midnight(d).getTime();
    set({ events: [...events, dated({ id: newId(), title: q.title, start, end: q.hasTime ? start + 3_600_000 : start, allDay: !q.hasTime, repeat: q.repeat, rule: q.rule, color: 0, remind: q.hasTime ? 15 : null })] });
    setAt(midnight(d)); setQuick("");
  };
  const bring = async (f: File) => {
    const r = readIcs(await f.text());
    if (r.events.length) set({ events: [...events, ...r.events.map((e, i) => dated({ ...e, id: `${newId()}${i}`, color: 1 }))] });
    bus.emit("notify", { ...importSummary(r), kind: r.events.length ? "success" : "warn" });
  };
  useKeys(win, (e) => { if (edit) return; const k = e.key; if (k === "ArrowLeft") go(-1); else if (k === "ArrowRight") go(1); else if (k === "t") go(0); else if (k === "m") setView("month"); else if (k === "w") setView("week"); else if (k === "d") setView("day"); else if (k === "n") { e.preventDefault(); setEdit(draft(at)); } });

  const title = view === "day" ? at.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" }) : (view === "week" ? days[0] : at).toLocaleDateString([], { month: "long", year: "numeric" });
  const color = (o: Occurrence) => (o.ev.color < 0 ? "var(--muted)" : COLORS[o.ev.color] ?? COLORS[0]);
  return (
    <div ref={wrap} className="relative flex h-full flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-[var(--border)] px-2.5 py-1.5">
        <button className="os-btn !px-2 !py-1" onClick={() => go(-1)} aria-label="Earlier"><Icon name="chevronRight" size={12} style={{ transform: "rotate(180deg)" }} /></button>
        <button className="os-btn !py-1 text-[11.5px]" onClick={() => go(0)}>Today</button>
        <button className="os-btn !px-2 !py-1" onClick={() => go(1)} aria-label="Later"><Icon name="chevronRight" size={12} /></button>
        <h2 className="min-w-0 truncate px-1 text-[14px] font-semibold">{title}</h2>
        <div className="flex-1" />
        {(["month", "week", "day"] as const).map((v) => <button key={v} className="os-btn !py-1 text-[11.5px] capitalize" data-variant={view === v ? "primary" : undefined} aria-pressed={view === v} onClick={() => setView(v)}>{v}</button>)}
        <button className="os-btn !py-1 text-[11.5px]" data-variant="primary" onClick={() => setEdit(draft(at))}><Icon name="plus" size={11} /> Event</button>
      </div>
      <div className="flex shrink-0 gap-1.5 border-b border-[var(--border)] px-2.5 py-1.5">
        <input className="os-input min-w-0 flex-1 !py-1 text-[12px]" value={quick} onChange={(e) => setQuick(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} placeholder="Quick add: dentist friday 2pm, or gym every mon and thu 6pm" aria-label="Quick add an event in plain words" />
        <button className="os-btn !py-1 text-[11.5px]" onClick={() => file.current?.click()}>Import</button>
        <button className="os-btn !py-1 text-[11.5px]" disabled={!events.length} onClick={() => download("calendar.ics", writeIcs(events, new Date().toISOString().replace(/[-:]|\.\d+/g, "")), "text/calendar")}>Export</button>
        <input ref={file} type="file" accept=".ics,text/calendar" className="hidden" aria-label="Calendar file" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void bring(f); }} />
      </div>
      <div ref={page} className="min-h-0 flex-1 overflow-auto">
        {view === "month" ? (
          <div className="grid h-full min-h-[330px] grid-cols-7" style={{ gridTemplateRows: "auto repeat(6, minmax(0, 1fr))" }}>
            {days.slice(0, 7).map((d) => <div key={d.getDay()} className="os-label px-1.5 py-1 text-center">{d.toLocaleDateString([], { weekday: small ? "narrow" : "short" })}</div>)}
            {days.map((d) => {
              const list = on(d), today = dayKey(d) === dayKey(now), room = small ? 3 : 3;
              return (
                <div key={d.getTime()} className={cn("relative min-h-0 overflow-hidden border-l border-t border-[var(--border)] p-1", d.getMonth() !== at.getMonth() && "opacity-45")} style={dayKey(d) === dayKey(at) ? { background: "color-mix(in srgb, var(--accent) 8%, transparent)" } : undefined}>
                  <button className="absolute inset-0" aria-label={`${d.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })}, ${list.length} ${list.length === 1 ? "event" : "events"}`} onClick={() => { setAt(d); if (small) setView("day"); }} onDoubleClick={() => setEdit(draft(d))} />
                  <span className={cn("pointer-events-none relative inline-grid h-5 min-w-5 place-items-center rounded-full px-1 text-[11px] tabular-nums", today && "bg-[var(--accent)] font-bold text-[var(--on-accent)]")}>{d.getDate()}</span>
                  {small ? <div className="pointer-events-none relative flex flex-wrap gap-0.5">{list.slice(0, 5).map((o, i) => <span key={i} className="h-1.5 w-1.5 rounded-full" style={{ background: color(o) }} />)}</div> : <>
                    {list.slice(0, room).map((o) => <button key={`${o.ev.id}${o.start}`} className="relative mb-0.5 block w-full truncate rounded px-1 py-px text-left text-[10.5px] hover:brightness-125" style={{ background: `color-mix(in srgb, ${color(o)} 28%, var(--panel-solid))`, borderLeft: `3px solid ${color(o)}` }} onClick={() => open(o)} title={o.ev.title}>{!o.ev.allDay && <span className="text-[var(--muted)]">{clock(o.start)} </span>}{o.ev.title}</button>)}
                    {list.length > room && <button className="relative text-[10px] text-[var(--muted)] underline" onClick={() => { setAt(d); setView("day"); }}>{list.length - room} more</button>}
                  </>}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="flex min-w-0" style={{ minWidth: view === "week" ? Math.max(0, small ? 560 : 0) : undefined }}>
            <div className="sticky left-0 z-10 w-12 shrink-0 bg-[var(--panel-solid)] pt-[58px] text-right text-[10px] text-[var(--muted)]">{Array.from({ length: 24 }, (_, h) => <div key={h} className="pr-1.5" style={{ height: HOUR }}>{h ? new Date(2026, 0, 1, h).toLocaleTimeString([], { hour: "numeric" }) : ""}</div>)}</div>
            {days.map((d) => {
              const list = on(d), timed = list.filter((o) => !o.ev.allDay), a = d.getTime(), y = (ms: number) => { const t = new Date(ms); return (dayKey(t) < dayKey(d) ? 0 : dayKey(t) > dayKey(d) ? 24 : t.getHours() + t.getMinutes() / 60) * HOUR; };
              return (
                <div key={a} className="min-w-0 flex-1 border-l border-[var(--border)]">
                  <div className="sticky top-0 z-[5] h-[58px] overflow-hidden border-b border-[var(--border)] bg-[var(--panel-solid)] p-1 text-center text-[11px]">
                    <span className={cn("rounded px-1", dayKey(d) === dayKey(now) && "bg-[var(--accent)] font-bold text-[var(--on-accent)]")}>{d.toLocaleDateString([], { weekday: "short", day: "numeric" })}</span>
                    {list.filter((o) => o.ev.allDay).slice(0, 2).map((o) => <button key={`${o.ev.id}${o.start}`} className="mt-0.5 block w-full truncate rounded px-1 text-left text-[10px]" style={{ background: `color-mix(in srgb, ${color(o)} 30%, transparent)` }} onClick={() => open(o)}>{o.ev.title}</button>)}
                  </div>
                  <div className="relative" style={{ height: 24 * HOUR, backgroundImage: "linear-gradient(var(--border) 1px, transparent 1px)", backgroundSize: `100% ${HOUR}px` }}>
                    {Array.from({ length: 24 }, (_, h) => <button key={h} className="absolute inset-x-0 hover:bg-[var(--hover)]" style={{ top: h * HOUR, height: HOUR }} aria-label={`New event ${d.toLocaleDateString([], { weekday: "long" })} at ${h}:00`} onClick={() => setEdit(draft(d, h))} />)}
                    {columns(timed).map(({ o, col, of }) => { const top = y(o.start), tall = Math.max(20, y(o.end) - top); return <button key={`${o.ev.id}${o.start}`} className="absolute overflow-hidden rounded px-1 py-0.5 text-left text-[10.5px] leading-tight shadow hover:z-[4] hover:brightness-110" style={{ top, height: tall, left: `calc(${(col / of) * 100}% + 1px)`, width: `calc(${100 / of}% - 3px)`, background: `color-mix(in srgb, ${color(o)} 34%, var(--panel-solid))`, borderLeft: `3px solid ${color(o)}` }} onClick={() => open(o)}><b className="block truncate">{o.ev.title}</b>{tall > 30 && clock(o.start)}</button>; })}
                    {dayKey(d) === dayKey(now) && <div className="pointer-events-none absolute inset-x-0 z-[5] h-0.5 bg-[var(--danger)]" style={{ top: y(now.getTime()) }} />}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      {edit && <Editor key={edit.id || edit.start} ev={edit} onSave={save} onClose={() => setEdit(null)} onDelete={edit.id ? () => { set({ events: events.filter((x) => x.id !== edit.id) }); setEdit(null); } : undefined} />}
    </div>
  );
}

function Editor({ ev, onSave, onClose, onDelete }: { ev: Event; onSave: (e: Event) => void; onClose: () => void; onDelete?: () => void }) {
  const [e, set] = useState(ev);
  const put = (p: Partial<Event>) => set({ ...e, ...p });
  const when = (k: "start" | "end", v: string) => { const t = fromLocalIso(v); if (t === null) return; if (k === "start") put({ start: t, end: t + Math.max(0, e.end - e.start) }); else put({ end: t }); };
  const wrong = e.end < e.start, detailed = Boolean(e.rule || e.tz);
  const iso = (ms: number) => (e.allDay ? toLocalIso(ms).slice(0, 10) : toLocalIso(ms));
  return (
    <div className="absolute inset-0 z-20 grid place-items-center bg-black/40 p-3" onClick={onClose}>
      <form className="calendar-editor grid max-h-full w-full max-w-sm gap-2 overflow-auto rounded-[var(--radius)] border border-[var(--border)] bg-[var(--panel-solid)] p-3 text-[12px]" role="dialog" aria-label={ev.id ? "Edit event" : "New event"} onClick={(x) => x.stopPropagation()} onKeyDown={(x) => { if (x.key === "Escape") { x.stopPropagation(); onClose(); } }} onSubmit={(x) => { x.preventDefault(); if (!wrong) onSave({ ...e, title: e.title.trim() || "Untitled" }); }}>
        <input className="os-input text-[14px] font-medium" autoFocus={matchMedia("(pointer: fine)").matches} placeholder="Title" aria-label="Title" value={e.title} onChange={(x) => put({ title: x.target.value })} />
        <label className="flex items-center gap-2"><input type="checkbox" checked={e.allDay} onChange={(x) => put({ allDay: x.target.checked })} /> All day</label>
        <label className="grid grid-cols-[52px_1fr] items-center gap-2">Starts<input className="os-input !py-1" type={e.allDay ? "date" : "datetime-local"} value={iso(e.start)} onChange={(x) => when("start", x.target.value)} /></label>
        <label className="grid grid-cols-[52px_1fr] items-center gap-2">Ends<input className="os-input !py-1" type={e.allDay ? "date" : "datetime-local"} value={iso(e.end)} onChange={(x) => when("end", x.target.value)} /></label>
        {wrong && <p className="text-[var(--os-danger)]">It ends before it starts.</p>}
        <select className="os-input !py-1" aria-label="Repeat" value={detailed ? "kept" : e.repeat} onChange={(x) => { if (x.target.value !== "kept") put({ repeat: x.target.value as Repeat, rule: undefined, tz: undefined }); }}>{detailed && <option value="kept">{repeatText(e, shortDate)}</option>}{REPEATS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        {detailed && <p className="text-[11px] text-[var(--muted)]">{repeatText(e, shortDate)}.{!fits(e) && " The start is not one of these dates, so the first one after it comes first."}</p>}
        <select className="os-input !py-1" aria-label="Reminder" value={String(e.remind)} onChange={(x) => put({ remind: x.target.value === "null" ? null : Number(x.target.value) })}>{[...REMIND, ...(REMIND.some(([v]) => v === e.remind) ? [] : [[e.remind, `${e.remind} minutes before`] as [number, string]])].map(([v, l]) => <option key={String(v)} value={String(v)}>{l}</option>)}</select>
        <textarea className="os-input min-h-14" placeholder="Notes" aria-label="Notes" value={e.notes ?? ""} onChange={(x) => put({ notes: x.target.value || undefined })} />
        <div className="flex gap-1.5" role="group" aria-label="Colour">{COLORS.map((c, i) => <button key={c} type="button" aria-label={["Blue", "Green", "Yellow", "Orange", "Red", "Purple"][i]} aria-pressed={e.color === i} className="h-6 w-6 rounded-full" style={{ background: c, outline: e.color === i ? "2px solid var(--text)" : undefined, outlineOffset: 2 }} onClick={() => put({ color: i })} />)}</div>
        <p className="text-[10.5px] text-[var(--muted)]">Reminders ring while Web-AIOS is open in a tab. What you missed is listed when you come back.</p>
        <div className="flex gap-1.5">
          {onDelete && <button type="button" className="os-btn" onClick={onDelete}>Delete</button>}
          <div className="flex-1" />
          <button type="button" className="os-btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="os-btn" data-variant="primary" disabled={wrong}>Save</button>
        </div>
      </form>
    </div>
  );
}
