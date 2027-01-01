"use client";

import { useCallback, useEffect, useState } from "react";
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { followTabs } from "@/kernel/follow-tabs";
import type { AppProps } from "@/kernel/types";
import { compass, forecastUrl, readForecast, readPlaces, searchUrl, sunUp, type Forecast, type Place, type Sky } from "@/lib/weather";
import { Icon } from "@/shell/icons";
import { ErrorNote, Empty, Spinner, Starters } from "./_ui";
import { cn } from "@/lib/cn";

/* Weather, from Open-Meteo: no key and no account. The place you pick is the only thing sent. */

const useWeather = create<{ places: Place[]; at: number; metric: boolean | null; set: (p: Partial<{ places: Place[]; at: number; metric: boolean }>) => void }>()(
  persist((set) => ({ places: [], at: 0, metric: null, set: (p) => set(p) }), {
    name: "webaios.weather.v1", storage: createJSONStorage(() => localStorage),
    merge: (raw, now) => { const p = (raw ?? {}) as Partial<typeof now>, places = (Array.isArray(p.places) ? p.places : []).filter((x) => x && Number.isFinite(x.lat) && Number.isFinite(x.lon) && typeof x.name === "string"); return { ...now, places, at: Math.min(Math.max(0, Number(p.at) || 0), Math.max(0, places.length - 1)), metric: typeof p.metric === "boolean" ? p.metric : null }; },
  }),
);
followTabs(useWeather, { own: ["at"] });

export function SkyArt({ sky, day = true, size }: { sky: Sky; day?: boolean; size: number }) {
  const cloud = (dx: number, dy: number, c: string, k = 1) => <path transform={`translate(${dx} ${dy}) scale(${k})`} d="M15 40a9 9 0 0 1 1-18 13 13 0 0 1 25-2 10 10 0 0 1 5 20z" fill={c} />;
  const sun = day ? <g className="weather-sun" style={{ transformOrigin: "24px 22px" }}><circle cx={24} cy={22} r={9} fill="#ffc94a" />{Array.from({ length: 8 }, (_, i) => <rect key={i} x={23} y={5} width={2} height={5} rx={1} fill="#ffc94a" transform={`rotate(${i * 45} 24 22)`} />)}</g> : <path d="M30 10a13 13 0 1 0 10 21A14 14 0 0 1 30 10z" fill="#d7e1f5" />;
  const drops = (n: number, c: string, round = false) => Array.from({ length: n }, (_, i) => (round ? <circle key={i} className="weather-fall" style={{ animationDelay: `${i * -0.43}s` }} cx={20 + i * 8} cy={46} r={1.8} fill={c} /> : <rect key={i} className="weather-fall" style={{ animationDelay: `${i * -0.31}s` }} x={19 + i * 8} y={43} width={2} height={7} rx={1} fill={c} />));
  return (
    <svg viewBox="0 0 60 60" width={size} height={size} aria-hidden>
      {sky === "clear" ? <g transform="translate(6 8)">{sun}</g> : sky === "partly" ? <>{sun}{cloud(6, 10, "#e8eef7")}</> : sky === "fog" ? <>{cloud(2, 2, "#c3cedd")}{[44, 49, 54].map((y, i) => <rect key={y} x={10 + i * 4} y={y} width={36} height={2.2} rx={1} fill="#9fb0c6" />)}</>
        : <>{cloud(8, -4, "#8fa1ba", 0.8)}{cloud(2, 2, sky === "storm" ? "#71829c" : "#d3ddeb")}{sky === "drizzle" && drops(3, "#7cc4ff")}{sky === "rain" && drops(4, "#4da3ff")}{sky === "snow" && drops(4, "#fff", true)}{sky === "storm" && <path className="weather-flash" d="M31 38l-7 11h5l-3 9 10-13h-6l4-7z" fill="#ffd84a" />}</>}
    </svg>
  );
}
const GLOW: Record<Sky, string> = { clear: "#2b7fd4", partly: "#3d78b5", cloud: "#56677f", fog: "#6b7787", drizzle: "#476788", rain: "#34557c", snow: "#6f8fb3", storm: "#3a3f63" };

export default function Weather(_: AppProps) {
  void _;
  const { places, at: chosenAt, metric: chosen, set } = useWeather();
  // Another tab may have removed places since this one was picked.
  const at = Math.min(chosenAt, Math.max(0, places.length - 1));
  const [guess] = useState(() => !/-(US|LR|MM)\b/.test(navigator.language));
  const metric = chosen ?? guess, here = places[at];
  const [got, setGot] = useState<{ key: string; f?: Forecast; err?: string } | null>(null);
  const [find, setFind] = useState(""), [hits, setHits] = useState<Place[] | null>(null), [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false), [turn, setTurn] = useState(0);
  const key = here ? `${here.lat},${here.lon},${metric}` : "", f = got?.key === key ? got.f : undefined;

  useEffect(() => {
    if (!key) return;
    const ac = new AbortController(), [lat, lon] = key.split(",").map(Number);
    fetch(forecastUrl(lat, lon, metric), { signal: ac.signal }).then(async (r) => { if (!r.ok) throw new Error(`The weather service answered ${r.status}.`); return readForecast(await r.json()); })
      .then((x) => setGot({ key, f: x }), (e: Error) => { if (e.name === "AbortError") return;
        const err = e instanceof TypeError ? "The weather service could not be reached. Check the connection and try again." : e.message;
        // A refresh that fails keeps the forecast that is on screen, which says how old it is.
        setGot((g) => ({ key, f: g?.key === key ? g.f : undefined, err }));
      });
    return () => ac.abort();
  }, [key, metric, turn]);
  // Fresh every quarter hour while it is open and looked at.
  useEffect(() => { const t = setInterval(() => { if (!document.hidden) setTurn((n) => n + 1); }, 900_000); return () => clearInterval(t); }, []);

  const look = useCallback(async (name: string) => {
    if (!name.trim()) return;
    setBusy(true); setErr(null);
    try { const r = await fetch(searchUrl(name.trim())); if (!r.ok) throw new Error(); setHits(readPlaces(await r.json())); } catch { setErr("The place search could not be reached."); } finally { setBusy(false); }
  }, []);
  const add = (p: Place) => { const i = places.findIndex((x) => x.lat === p.lat && x.lon === p.lon); set(i >= 0 ? { at: i } : { places: [...places, p], at: places.length }); setHits(null); setFind(""); };
  const locate = () => { setErr(null); navigator.geolocation?.getCurrentPosition((p) => add({ name: "My location", region: "", lat: Math.round(p.coords.latitude * 100) / 100, lon: Math.round(p.coords.longitude * 100) / 100 }), () => setErr("Location was not shared. Search for a place instead."), { maximumAge: 600_000, timeout: 10_000 }); };
  const T = (v: number) => `${Math.round(v)}°`;
  const hour = (t: string) => new Date(t).toLocaleTimeString([], { hour: "numeric" });
  const lo = f ? Math.min(...f.days.map((d) => d.lo)) : 0, hi = f ? Math.max(...f.days.map((d) => d.hi)) : 1;

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-[var(--border)] px-2.5 py-1.5">
        <form className="flex min-w-40 flex-1 gap-1.5" onSubmit={(e) => { e.preventDefault(); void look(find); }}>
          <input className="os-input min-w-0 flex-1 !py-1 text-[12px]" placeholder="Search for a place" aria-label="Search for a place" value={find} onChange={(e) => setFind(e.target.value)} />
          <button className="os-btn !py-1 text-[11.5px]" type="submit" disabled={busy}>Search</button>
        </form>
        <button className="os-btn !py-1 text-[11.5px]" onClick={locate} title="Rounded to about a kilometre before it is sent">My location</button>
        <button className="os-btn !py-1 text-[11.5px]" onClick={() => set({ metric: !metric })} aria-label={`Units: ${metric ? "Celsius" : "Fahrenheit"}`}>{metric ? "°C" : "°F"}</button>
      </div>
      <ErrorNote error={err ?? (got?.key === key ? got.err ?? null : null)} onDismiss={() => { setErr(null); setGot((g) => g && { ...g, err: undefined }); setTurn(turn + 1); }} />
      {hits && <div className="grid gap-0.5 border-b border-[var(--border)] p-1.5">{hits.length ? hits.map((p) => <button key={`${p.lat}${p.lon}`} className="rounded px-2 py-1.5 text-left text-[12.5px] hover:bg-[var(--hover)]" onClick={() => add(p)}>{p.name} <span className="text-[var(--muted)]">{p.region}</span></button>) : <span className="p-1 text-[12px] text-[var(--muted)]">No place by that name.</span>}</div>}
      {places.length > 0 && <div className="flex shrink-0 gap-1 overflow-x-auto px-2.5 py-1.5">{places.map((p, i) => (
        <span key={`${p.lat}${p.lon}`} className={cn("flex shrink-0 items-center rounded-full border border-[var(--border)] text-[11.5px]", i === at && "border-[var(--accent)] bg-[var(--hover)]")}>
          <button className="py-1 pl-2.5 pr-1" aria-pressed={i === at} onClick={() => set({ at: i })}>{p.name}</button>
          <button className="py-1 pl-0.5 pr-2 opacity-60 hover:opacity-100" aria-label={`Remove ${p.name}`} onClick={() => set({ places: places.filter((_, k) => k !== i), at: Math.max(0, at > i || at === places.length - 1 ? at - 1 : at) })}><Icon name="close" size={9} /></button>
        </span>))}</div>}
      <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
        {!here ? <Empty icon="partly" title="Where are you?" body="Search for a place, or share your location." action={<Starters items={[{ label: "Use my location", icon: "partly", primary: true, run: locate }, ...["Washington", "New York", "London", "Tokyo"].map((n) => ({ label: n, run: () => { setFind(n); void look(n); } }))]} />} /> : !f ? (got?.key === key && got.err ? null : <div className="grid h-40 place-items-center"><Spinner label="Looking outside" /></div>) : (
          <div className="weather-in mx-auto grid max-w-3xl gap-2.5">
            <div className="flex flex-wrap items-center justify-center gap-x-6 gap-y-1 rounded-[var(--radius)] p-4 text-white" style={{ background: `linear-gradient(160deg, ${f.isDay ? GLOW[f.sky] : "#17213f"}, ${f.isDay ? "#9cc6ea" : "#39457a"})` }}>
              <SkyArt sky={f.sky} day={f.isDay} size={112} />
              <div><div className="text-[14px] font-medium">{here.name}</div><div className="text-[58px] font-semibold leading-none tabular-nums">{T(f.temp)}</div><div className="text-[13.5px]">{f.words}, feels like {T(f.feels)}</div></div>
            </div>
            <div className="os-card !p-2"><div className="os-label mb-1">Next 24 hours</div><div className="flex gap-1 overflow-x-auto pb-1">{f.hours.map((h, i) => <div key={h.t} className="grid w-12 shrink-0 justify-items-center gap-0.5 text-[11px] tabular-nums"><span className="text-[var(--muted)]">{i ? hour(h.t) : "Now"}</span><SkyArt sky={h.sky} size={30} day={sunUp(h.t, f.days)} /><b>{T(h.temp)}</b><span className="h-3.5 text-[10px] text-[#5cb3ff]">{h.rain >= 10 ? `${h.rain}%` : ""}</span></div>)}</div></div>
            <div className="os-card !p-2"><div className="os-label mb-1">The week</div>{f.days.map((d, i) => (
              <div key={d.date} className="grid grid-cols-[74px_30px_38px_34px_1fr_34px] items-center gap-1.5 py-0.5 text-[12px] tabular-nums">
                <span>{i ? new Date(`${d.date}T12:00`).toLocaleDateString([], { weekday: "long" }) : "Today"}</span><SkyArt sky={d.sky} size={26} /><span className="text-[10.5px] text-[#5cb3ff]">{d.rain >= 10 ? `${d.rain}%` : ""}</span><span className="text-right text-[var(--muted)]">{T(d.lo)}</span>
                <span className="relative h-1.5 rounded-full bg-[var(--hover)]"><span className="absolute inset-y-0 rounded-full" style={{ left: `${((d.lo - lo) / (hi - lo || 1)) * 100}%`, right: `${((hi - d.hi) / (hi - lo || 1)) * 100}%`, background: "linear-gradient(90deg, #5cb3ff, #ffc94a)" }} /></span><span>{T(d.hi)}</span>
              </div>))}</div>
            <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(128px, 1fr))" }}>
              {[["Wind", `${Math.round(f.wind)} ${metric ? "km/h" : "mph"}`, `${compass(f.dir)}, gusts ${Math.round(f.gust)}`], ["Humidity", `${f.humidity}%`, ""], ["UV index", String(Math.round(f.uv)), f.uv < 3 ? "Low" : f.uv < 6 ? "Moderate" : f.uv < 8 ? "High" : "Very high"], ["Pressure", `${Math.round(f.pressure)} hPa`, "at ground level"], ["Sun", f.days[0]?.sunrise.slice(11) ?? "", `sets ${f.days[0]?.sunset.slice(11) ?? ""}`]].map(([k, v, s]) => <div key={k} className="os-card !p-2.5"><div className="os-label">{k}</div><div className="text-[18px] font-semibold tabular-nums">{v}</div><div className="text-[10.5px] text-[var(--muted)]">{s}</div></div>)}
            </div>
            <p className="text-center text-[10.5px] text-[var(--muted)]">As of {f.time.slice(11)} there. <a className="underline" href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer">Weather data by Open-Meteo.com</a> (CC BY 4.0)</p>
          </div>
        )}
      </div>
    </div>
  );
}
