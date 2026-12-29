"use client";

import { useEffect, useRef, useState } from "react";
import type { AppProps } from "@/kernel/types";
import { addTimer, newId, useAlarms, type Timer } from "@/kernel/alarms";
import { nextRing, spell } from "@/lib/calendar";
import { Icon } from "@/shell/icons";
import { cn } from "@/lib/cn";
import { Empty, Tabs } from "./_ui";

/* World clock, alarms, timers and a stopwatch. Alarms and timers live in kernel/alarms.ts, so
   they ring with this window closed. */

const DAYS = ["S", "M", "T", "W", "T", "F", "S"], LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** Re-renders on a beat: every second for clocks, faster for a running stopwatch. */
function useNow(ms: number, on = true) {
  const [now, set] = useState(() => Date.now());
  useEffect(() => { if (!on) return; const t = setInterval(() => set(Date.now()), ms); return () => clearInterval(t); }, [ms, on]);
  return now;
}

export default function Clock({ args }: AppProps) {
  const [tab, setTab] = useState(typeof args?.tab === "string" ? args.tab : "world");
  return (
    <div className="flex h-full flex-col">
      <Tabs tabs={[{ id: "world", label: "World", icon: "network" }, { id: "alarm", label: "Alarms", icon: "bell" }, { id: "timer", label: "Timers", icon: "clock" }, { id: "watch", label: "Stopwatch", icon: "play" }]} active={tab} onChange={setTab} />
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {tab === "world" && <World />}
        {tab === "alarm" && <Alarms />}
        {tab === "timer" && <Timers />}
        {/* Kept alive while hidden, so a stopwatch is not lost by looking at another tab. */}
        <div hidden={tab !== "watch"}><Stopwatch shown={tab === "watch"} /></div>
      </div>
    </div>
  );
}

function Face({ h, m, s, size, night }: { h: number; m: number; s: number; size: number; night: boolean }) {
  const hand = (deg: number, len: number, w: number, c: string) => <line x1={50} y1={50} x2={50 + Math.sin(deg * 0.01745) * len} y2={50 - Math.cos(deg * 0.01745) * len} stroke={c} strokeWidth={w} strokeLinecap="round" />;
  return (
    <svg viewBox="0 0 100 100" width={size} height={size} aria-hidden>
      <circle cx={50} cy={50} r={47} fill={night ? "#101828" : "#f5f8fc"} stroke="var(--border)" strokeWidth={2} />
      {Array.from({ length: 12 }, (_, i) => <line key={i} x1={50} y1={i % 3 ? 8 : 7} x2={50} y2={i % 3 ? 11 : 14} stroke={night ? "#8fa3bf" : "#5b6b80"} strokeWidth={i % 3 ? 1.5 : 2.5} transform={`rotate(${i * 30} 50 50)`} />)}
      {hand(h * 30 + m / 2, 23, 4.5, night ? "#f5f8fc" : "#101828")}{hand(m * 6 + s / 10, 35, 3, night ? "#f5f8fc" : "#101828")}{hand(s * 6, 38, 1.3, "#ff5d6c")}
      <circle cx={50} cy={50} r={2.6} fill="#ff5d6c" />
    </svg>
  );
}
function World() {
  const now = useNow(1000), zones = useAlarms((s) => s.zones), set = useAlarms((s) => s.set), [find, setFind] = useState("");
  const [local] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [every] = useState<string[]>(() => { try { return Intl.supportedValuesOf("timeZone"); } catch { return ["UTC"]; } });
  const parts = (tz: string) => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(now).map((x) => [x.type, Number(x.value)])); return { ...p, utc: Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) } as Record<"hour" | "minute" | "second" | "day" | "utc", number>; };
  const here = parts(local), city = (z: string) => z.split("/").pop()!.replace(/_/g, " ");
  const hits = find.trim() ? every.filter((z) => z.replace(/_/g, " ").toLowerCase().includes(find.trim().toLowerCase()) && !zones.includes(z)).slice(0, 6) : [];
  return (
    <div className="grid gap-3">
      <div className="grid justify-items-center gap-1 py-1">
        <Face h={here.hour} m={here.minute} s={here.second} size={150} night={here.hour < 6 || here.hour >= 19} />
        <div className="text-[30px] font-semibold tabular-nums">{new Date(now).toLocaleTimeString()}</div>
        <div className="text-[12px] text-[var(--muted)]">{new Date(now).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })}, {city(local)}</div>
      </div>
      <div className="relative">
        <input className="os-input !py-1.5 text-[12.5px]" placeholder="Add a city" aria-label="Add a city" value={find} onChange={(e) => setFind(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && hits[0]) { set({ zones: [...zones, hits[0]] }); setFind(""); } }} />
        {hits.length > 0 && <div className="mt-1 grid rounded-lg border border-[var(--border)] bg-[var(--panel-solid)] p-1">{hits.map((z) => <button key={z} className="rounded px-2 py-1 text-left text-[12px] hover:bg-[var(--hover)]" onClick={() => { set({ zones: [...zones, z] }); setFind(""); }}>{z.replace(/_/g, " ")}</button>)}</div>}
      </div>
      {zones.map((z) => {
        let p; try { p = parts(z); } catch { return null; }
        const off = Math.round((p.utc - here.utc) / 60_000), hrs = Math.abs(off) / 60, rel = off === 0 ? "Same time" : `${hrs % 1 ? hrs.toFixed(2).replace(/0$/, "") : hrs} ${hrs === 1 ? "hour" : "hours"} ${off > 0 ? "ahead" : "behind"}`;
        return (
          <div key={z} className="os-card flex items-center gap-3">
            <Face h={p.hour} m={p.minute} s={p.second} size={46} night={p.hour < 6 || p.hour >= 19} />
            <div className="min-w-0 flex-1"><div className="truncate text-[13.5px] font-medium">{city(z)}</div><div className="text-[11px] text-[var(--muted)]">{p.day === here.day ? "Today" : p.utc > here.utc ? "Tomorrow" : "Yesterday"}, {rel.toLowerCase()}</div></div>
            <div className="text-[20px] font-semibold tabular-nums">{new Date(now).toLocaleTimeString([], { timeZone: z, hour: "numeric", minute: "2-digit" })}</div>
            <button className="os-btn !p-1.5" aria-label={`Remove ${city(z)}`} onClick={() => set({ zones: zones.filter((x) => x !== z) })}><Icon name="close" size={11} /></button>
          </div>
        );
      })}
    </div>
  );
}

function Alarms() {
  const alarms = useAlarms((s) => s.alarms), set = useAlarms((s) => s.set), now = useNow(15_000);
  const [time, setTime] = useState("07:00"), [label, setLabel] = useState("");
  const patch = (id: string, p: object) => set({ alarms: alarms.map((a) => (a.id === id ? { ...a, ...p } : a)) });
  const add = () => { const [h, m] = time.split(":").map(Number); if (Number.isInteger(h) && Number.isInteger(m)) { set({ alarms: [...alarms, { id: newId(), h, m, days: [], label: label.trim(), on: true }].sort((a, b) => a.h * 60 + a.m - b.h * 60 - b.m) }); setLabel(""); } };
  return (
    <div className="grid gap-2">
      <form className="flex flex-wrap gap-1.5" onSubmit={(e) => { e.preventDefault(); add(); }}>
        <input type="time" className="os-input !w-auto !py-1.5 text-[15px]" aria-label="Alarm time" value={time} onChange={(e) => setTime(e.target.value)} required />
        <input className="os-input min-w-28 flex-1 !py-1.5 text-[12.5px]" aria-label="Alarm name" placeholder="Name (optional)" value={label} onChange={(e) => setLabel(e.target.value)} />
        <button className="os-btn" data-variant="primary" type="submit">Add alarm</button>
      </form>
      {!alarms.length && <Empty icon="bell" title="No alarms" body="Alarms ring while Web-AIOS is open in a tab. A web page cannot wake a sleeping computer, so missed ones are listed when you come back." />}
      {alarms.map((a) => {
        const next = nextRing(a, now);
        return (
          <div key={a.id} className={cn("os-card flex flex-wrap items-center gap-3", !a.on && "opacity-60")}>
            <div className="min-w-0 flex-1">
              <div className="text-[24px] font-semibold leading-tight tabular-nums">{new Date(2026, 0, 1, a.h, a.m).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</div>
              <div className="truncate text-[11px] text-[var(--muted)]">{a.label || "Alarm"}{next ? `, rings in ${Math.floor((next - now) / 3_600_000)} h ${Math.ceil(((next - now) % 3_600_000) / 60_000)} min` : ", off"}</div>
            </div>
            <div className="flex gap-1" role="group" aria-label="Repeat on">{DAYS.map((d, i) => <button key={i} className="h-7 w-7 rounded-full border border-[var(--border)] text-[10.5px]" aria-label={LONG[i]} aria-pressed={a.days.includes(i)} style={a.days.includes(i) ? { background: "var(--accent)", color: "var(--on-accent)" } : undefined} onClick={() => patch(a.id, { days: a.days.includes(i) ? a.days.filter((x) => x !== i) : [...a.days, i].sort(), on: true })}>{d}</button>)}</div>
            <button className="os-btn !py-1 text-[11.5px]" role="switch" aria-checked={a.on} aria-label={`${a.label || "Alarm"} on`} onClick={() => patch(a.id, { on: !a.on })}>{a.on ? "On" : "Off"}</button>
            <button className="os-btn !p-1.5" aria-label={`Delete ${a.label || "alarm"}`} onClick={() => set({ alarms: alarms.filter((x) => x.id !== a.id) })}><Icon name="trash" size={12} /></button>
          </div>
        );
      })}
    </div>
  );
}

function Timers() {
  const timers = useAlarms((s) => s.timers), set = useAlarms((s) => s.set), now = useNow(200, timers.some((t) => t.end !== null));
  const [min, setMin] = useState("10"), [label, setLabel] = useState("");
  const start = (minutes: number, name = label) => { if (!(minutes > 0 && minutes <= 6000)) return; addTimer(minutes, name.trim()); setLabel(""); };
  const patch = (id: string, p: Partial<Timer>) => set({ timers: timers.map((t) => (t.id === id ? { ...t, ...p } : t)) });
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap gap-1.5">{[1, 3, 5, 10, 15, 25, 45, 60].map((m) => <button key={m} className="os-btn text-[12px]" onClick={() => start(m)}>{m} min</button>)}</div>
      <form className="flex flex-wrap gap-1.5" onSubmit={(e) => { e.preventDefault(); start(Number(min)); }}>
        <input className="os-input !w-20 !py-1.5 text-[12.5px]" type="number" min={0.1} max={6000} step="any" aria-label="Minutes" value={min} onChange={(e) => setMin(e.target.value)} />
        <input className="os-input min-w-28 flex-1 !py-1.5 text-[12.5px]" aria-label="Timer name" placeholder="Name (optional)" value={label} onChange={(e) => setLabel(e.target.value)} />
        <button className="os-btn" data-variant="primary" type="submit">Start</button>
      </form>
      <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(170px, 1fr))" }}>
        {timers.map((t) => {
          const left = t.end === null ? t.left : Math.max(0, t.end - now), part = left / t.len;
          return (
            <div key={t.id} className="os-card grid justify-items-center gap-2">
              <svg viewBox="0 0 100 100" className="h-32 w-32" role="timer" aria-label={`${t.label || "Timer"}, ${spell(left)} left`}>
                <circle cx={50} cy={50} r={44} fill="none" stroke="var(--border)" strokeWidth={6} />
                <circle cx={50} cy={50} r={44} fill="none" stroke={part < 0.1 ? "var(--danger)" : "var(--accent)"} strokeWidth={6} strokeLinecap="round" strokeDasharray={276.5} strokeDashoffset={276.5 * (1 - part)} transform="rotate(-90 50 50)" style={{ transition: "stroke-dashoffset 220ms linear" }} />
                <text x={50} y={56} textAnchor="middle" fontSize={left >= 3_600_000 ? 16 : 20} fontWeight={600} fill="var(--text)">{spell(left)}</text>
              </svg>
              <div className="max-w-full truncate text-[12px]">{t.label || `${Math.round(t.len / 6000) / 10} min`}</div>
              <div className="flex gap-1.5">
                <button className="os-btn !py-1 text-[11.5px]" onClick={() => patch(t.id, t.end === null ? { end: Date.now() + t.left } : { end: null, left: Math.max(0, t.end - Date.now()) })}>{t.end === null ? "Resume" : "Pause"}</button>
                <button className="os-btn !py-1 text-[11.5px]" onClick={() => set({ timers: timers.filter((x) => x.id !== t.id) })}>Cancel</button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Stopwatch({ shown }: { shown: boolean }) {
  const [since, setSince] = useState<number | null>(null), [kept, setKept] = useState(0), [laps, setLaps] = useState<number[]>([]);
  const out = useRef<HTMLDivElement>(null);
  const total = () => kept + (since === null ? 0 : Date.now() - since);
  const say = (ms: number) => `${spell(Math.floor(ms / 1000) * 1000)}.${String(Math.floor((ms % 1000) / 10)).padStart(2, "0")}`;
  // Painted directly, so hundredths do not re-render the app sixty times a second.
  useEffect(() => {
    if (since === null || !shown) return;
    let raf = 0;
    const tick = () => { if (out.current) out.current.textContent = say(kept + Date.now() - since); raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [since, kept, shown]);
  const splits = laps.map((t, i) => t - (laps[i - 1] ?? 0)), fast = Math.min(...splits), slow = Math.max(...splits);
  return (
    <div className="grid justify-items-center gap-3 pt-4">
      <div ref={out} className="text-[clamp(38px,11vw,62px)] font-semibold tabular-nums">{say(kept)}</div>
      <div className="flex gap-2">
        <button className="os-btn min-w-24" data-variant="primary" onClick={() => { if (since === null) setSince(Date.now()); else { setKept(total()); setSince(null); } }}>{since === null ? (kept ? "Resume" : "Start") : "Stop"}</button>
        {since !== null ? <button className="os-btn min-w-24" onClick={() => setLaps([...laps, total()])}>Lap</button> : <button className="os-btn min-w-24" disabled={!kept} onClick={() => { setKept(0); setLaps([]); }}>Reset</button>}
      </div>
      <ol className="w-full max-w-xs">{splits.map((s, i) => ({ s, i })).reverse().map(({ s, i }) => <li key={i} className="flex border-b border-[var(--border)] py-1 text-[12.5px] tabular-nums"><span className="flex-1 text-[var(--muted)]">Lap {i + 1}</span><span style={laps.length > 1 ? { color: s === fast ? "var(--os-ok)" : s === slow ? "var(--os-danger)" : undefined } : undefined}>{say(s)}</span></li>)}</ol>
    </div>
  );
}
