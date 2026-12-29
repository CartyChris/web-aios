"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { followTabs } from "@/kernel/follow-tabs";
import type { AppProps } from "@/kernel/types";
import { bus } from "@/kernel/bus";
import { EMPTY, MAX_BEATS, PRESETS, STEPS, TRACKS, addBeats, barLength, beatFile, readBeat, readBeatFile, stepTime, wav, type Beat } from "@/lib/beats";
import { download } from "@/lib/format";
import { Icon } from "@/shell/icons";
import { useKeys } from "./_games";

/* Beats: a sixteen-step drum machine. Every sound is made here (no samples to license), and
   the same code plays live and renders the WAV, so the file is what you heard. */

interface BeatsState { now: Beat; saved: Beat[]; set: (p: Partial<{ now: Beat; saved: Beat[] }>) => void }
const useBeats = create<BeatsState>()(
  persist((set): BeatsState => ({ now: PRESETS[0], saved: [], set: (p) => set(p) }), {
    name: "webaios.beats.v1", storage: createJSONStorage(() => localStorage),
    merge: (raw, now) => { const p = (raw ?? {}) as { now?: unknown; saved?: unknown }; return { ...now, now: readBeat(p.now) ?? now.now, saved: (Array.isArray(p.saved) ? p.saved : []).map(readBeat).filter((b) => b !== null).slice(0, MAX_BEATS) }; },
  }),
);
followTabs(useBeats, { own: ["now"] });

const noise = new WeakMap<BaseAudioContext, AudioBuffer>();
function hiss(ac: BaseAudioContext) {
  let b = noise.get(ac);
  if (!b) { b = ac.createBuffer(1, ac.sampleRate, ac.sampleRate); const d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; noise.set(ac, b); }
  return b;
}
/** One hit of one drum at an exact time. */
function hit(ac: BaseAudioContext, out: AudioNode, track: number, at: number, loud: number) {
  const env = (peak: number, len: number, to: AudioNode = out) => { const g = ac.createGain(); g.gain.setValueAtTime(Math.max(0.0002, peak * loud), at); g.gain.exponentialRampToValueAtTime(0.0001, at + len); g.connect(to); return g; };
  const tone = (type: OscillatorType, from: number, to: number, slide: number, peak: number, len: number) => { const o = ac.createOscillator(); o.type = type; o.frequency.setValueAtTime(from, at); if (to !== from) o.frequency.exponentialRampToValueAtTime(to, at + slide); o.connect(env(peak, len)); o.start(at); o.stop(at + len + 0.02); };
  const air = (type: BiquadFilterType, freq: number, peak: number, len: number, when = at) => { const s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain(); s.buffer = hiss(ac); f.type = type; f.frequency.value = freq; g.gain.setValueAtTime(Math.max(0.0002, peak * loud), when); g.gain.exponentialRampToValueAtTime(0.0001, when + len); s.connect(f).connect(g).connect(out); s.start(when, 0.1); s.stop(when + len + 0.02); };
  switch (TRACKS[track].id) {
    case "kick": tone("sine", 155, 44, 0.09, 1, 0.36); air("lowpass", 2500, 0.25, 0.012); break;
    case "snare": tone("triangle", 230, 160, 0.06, 0.5, 0.14); air("highpass", 1600, 0.55, 0.19); break;
    case "clap": for (const d of [0, 0.011, 0.023]) air("bandpass", 1500, 0.8, d === 0.023 ? 0.17 : 0.02, at + d); break;
    case "hat": air("highpass", 8200, 0.34, 0.045); break;
    case "open": air("highpass", 7400, 0.32, 0.3); break;
    case "tom": tone("sine", 210, 88, 0.16, 0.8, 0.34); break;
    case "bass": tone("sawtooth", 55, 55, 0, 0.3, 0.24); tone("sine", 55, 55, 0, 0.6, 0.28); break;
    case "bell": tone("sine", 1318, 1318, 0, 0.25, 0.6); tone("sine", 1976, 1976, 0, 0.12, 0.4); break;
  }
}
function chain(ac: BaseAudioContext) { const g = ac.createGain(), c = ac.createDynamicsCompressor(); g.gain.value = 0.7; g.connect(c).connect(ac.destination); return g; }
const level = (b: Beat, t: number, v: number) => b.vol[t] * (v === 2 ? 1 : 0.62);

export default function Beats({ win }: AppProps) {
  const { now: beat, saved, set } = useBeats();
  const [playing, setPlaying] = useState(false);
  const live = useRef(beat), ac = useRef<AudioContext | null>(null), out = useRef<AudioNode | null>(null), grid = useRef<HTMLDivElement>(null);
  useEffect(() => { live.current = beat; }, [beat]);
  const put = (p: Partial<Beat>) => set({ now: { ...beat, ...p } });
  const audio = useCallback(() => { if (!ac.current) { ac.current = new AudioContext(); out.current = chain(ac.current); } void ac.current.resume(); return ac.current; }, []);

  /* Notes are scheduled a little ahead on the audio clock, which does not stutter when the
     page is busy; the lights follow that clock, not the other way round. */
  useEffect(() => {
    if (!playing) return;
    const a = audio(), queue: Array<[number, number]> = [];
    let bar = a.currentTime + 0.06, i = 0, raf = 0, lit = -1;
    const plan = () => {
      const b = live.current;
      for (;;) {
        const at = bar + stepTime(i, b.bpm, b.swing);
        if (at > a.currentTime + 0.14) break;
        if (at >= a.currentTime) { b.grid.forEach((row, t) => { if (row[i] && !b.mute[t]) hit(a, out.current!, t, at, level(b, t, row[i])); }); queue.push([at, i]); }
        if (++i === STEPS) { i = 0; bar += barLength(b.bpm); }
      }
    };
    const light = () => {
      raf = requestAnimationFrame(light);
      while (queue.length && queue[0][0] <= a.currentTime) { const n = queue.shift()![1]; if (n === lit) continue; grid.current?.querySelectorAll("[data-now]").forEach((e) => e.removeAttribute("data-now")); grid.current?.querySelectorAll(`[data-step="${n}"]`).forEach((e) => e.setAttribute("data-now", "")); lit = n; }
    };
    plan(); raf = requestAnimationFrame(light);
    const t = setInterval(plan, 30), g = grid.current;
    return () => { clearInterval(t); cancelAnimationFrame(raf); g?.querySelectorAll("[data-now]").forEach((e) => e.removeAttribute("data-now")); };
  }, [playing, audio]);
  useEffect(() => () => { void ac.current?.close(); ac.current = null; }, []);
  useKeys(win, (e) => { if (e.key === " ") { e.preventDefault(); if (!e.repeat) setPlaying((p) => !p); } });

  // Press and drag paints steps: the first one decides whether the stroke adds or clears.
  const paint = useRef<number | null>(null);
  const cell = (t: number, i: number, v: number) => { const b = useBeats.getState().now; if (b.grid[t][i] === v) return; set({ now: { ...b, grid: b.grid.map((r, k) => (k === t ? r.map((x, j) => (j === i ? v : x)) : r)) } }); if (v && !playing) { const a = audio(); hit(a, out.current!, t, a.currentTime + 0.005, level(b, t, v)); } };
  const over = (e: React.PointerEvent) => { if (paint.current === null) return; const el = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-track]"); if (el && grid.current?.contains(el)) cell(Number(el.dataset.track), Number(el.dataset.step), paint.current); };
  const render = async () => {
    const bars = 4, len = barLength(beat.bpm) * bars, off = new OfflineAudioContext(2, Math.ceil((len + 0.6) * 44100), 44100), to = chain(off);
    for (let b = 0; b < bars; b++) beat.grid.forEach((row, t) => row.forEach((v, i) => { if (v && !beat.mute[t]) hit(off, to, t, b * barLength(beat.bpm) + stepTime(i, beat.bpm, beat.swing), level(beat, t, v)); }));
    const r = await off.startRendering(), url = URL.createObjectURL(new Blob([wav(r.getChannelData(0), r.getChannelData(1), 44100)], { type: "audio/wav" })), a = document.createElement("a");
    a.href = url; a.download = `${beat.name.replace(/[^\w -]/g, "") || "beat"}.wav`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 2000);
    bus.emit("notify", { title: "Beat saved as a WAV", body: `${bars} bars at ${beat.bpm} beats a minute.`, kind: "success" });
  };

  const file = useRef<HTMLInputElement>(null);
  const say = (title: string, kind: "success" | "error" | "warn", body?: string) => bus.emit("notify", { title, body, kind });
  const importFile = async (f: File | undefined) => {
    if (!f) return;
    const found = f.size > 2_000_000 ? [] : readBeatFile(await f.text());
    if (!found.length) { say("No beats in that file", "error", "Open a file saved here with Export."); return; }
    const r = addBeats(useBeats.getState().saved, found);
    set({ saved: r.saved, now: r.added[0] ?? found[0] });
    say(`Added ${r.added.length} beat${r.added.length === 1 ? "" : "s"}`, r.full ? "warn" : "success", r.full ? `${r.full} did not fit. Delete some saved beats first.` : "They are in the Load list, under Yours.");
  };
  const saveBeat = () => {
    const i = saved.findIndex((s) => s.name === beat.name);
    if (i < 0 && saved.length >= MAX_BEATS) { say("Not saved", "error", `You have ${MAX_BEATS} saved beats, which is the most. Delete one, or export it first.`); return; }
    set({ saved: i >= 0 ? saved.map((s, k) => (k === i ? beat : s)) : [...saved, beat] }); say(`Saved ${beat.name}`, "success");
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border)] px-2.5 py-1.5 text-[11.5px]">
        <button className="os-btn min-w-20" data-variant="primary" onClick={() => setPlaying(!playing)} aria-pressed={playing}><Icon name={playing ? "stop" : "play"} size={12} /> {playing ? "Stop" : "Play"}</button>
        <label className="flex items-center gap-1.5">Tempo<input type="range" min={50} max={220} value={beat.bpm} onChange={(e) => put({ bpm: Number(e.target.value) })} className="w-24" /><span className="w-7 tabular-nums">{beat.bpm}</span></label>
        <label className="flex items-center gap-1.5">Swing<input type="range" min={0} max={100} value={Math.round(beat.swing * 100)} onChange={(e) => put({ swing: Number(e.target.value) / 100 })} className="w-16" /></label>
        <div className="flex-1" />
        <select className="os-input !w-auto !py-1 text-[11.5px]" aria-label="Load a beat" value="" onChange={(e) => { const [k, i] = e.target.value.split(":"); const b = k === "p" ? PRESETS[Number(i)] : saved[Number(i)]; if (b) set({ now: b }); }}>
          <option value="">Load</option><optgroup label="Starters">{PRESETS.map((p, i) => <option key={p.name} value={`p:${i}`}>{p.name}</option>)}</optgroup>{saved.length > 0 && <optgroup label="Yours">{saved.map((p, i) => <option key={i} value={`s:${i}`}>{p.name}</option>)}</optgroup>}
        </select>
        <button className="os-btn !py-1" onClick={() => set({ now: EMPTY })}>Clear</button>
        <button className="os-btn !py-1" onClick={() => void render()}><Icon name="download" size={11} /> WAV</button>
      </div>
      <div ref={grid} className="beats grid min-h-0 flex-1 content-center gap-1.5 overflow-auto p-3" onPointerMove={over} onPointerUp={() => { paint.current = null; }} onPointerLeave={() => { paint.current = null; }}>
        {TRACKS.map((t, r) => (
          <div key={t.id} className="flex items-center gap-2" style={{ opacity: beat.mute[r] ? 0.4 : 1 }}>
            <button className="w-16 shrink-0 truncate rounded-md px-1.5 py-1 text-left text-[11.5px] font-medium hover:bg-[var(--hover)]" style={{ borderLeft: `3px solid ${t.color}` }} onClick={() => put({ mute: beat.mute.map((m, i) => (i === r ? !m : m)) })} aria-pressed={beat.mute[r]} aria-label={`Mute ${t.name}`} title="Mute">{t.name}</button>
            <input type="range" min={0} max={100} value={Math.round(beat.vol[r] * 100)} onChange={(e) => put({ vol: beat.vol.map((v, i) => (i === r ? Number(e.target.value) / 100 : v)) })} className="hidden w-14 shrink-0 sm:block" aria-label={`${t.name} volume`} />
            <div className="grid min-w-[290px] flex-1 touch-none gap-[3px]" style={{ gridTemplateColumns: "repeat(16, minmax(0, 1fr))" }}>
              {beat.grid[r].map((v, i) => (
                <button key={i} data-track={r} data-step={i} aria-label={`${t.name} step ${i + 1}${v === 2 ? ", accent" : v ? ", on" : ""}`} aria-pressed={v > 0} className="beats-step h-9 rounded-[5px]" style={{ "--c": t.color, background: v === 2 ? t.color : v ? `color-mix(in srgb, ${t.color} 62%, #10192b)` : `color-mix(in srgb, var(--text) ${Math.floor(i / 4) % 2 ? 7 : 13}%, transparent)`, marginLeft: i && i % 4 === 0 ? 3 : 0 } as React.CSSProperties}
                  onPointerDown={(e) => { if (e.button) return; (e.target as Element).releasePointerCapture?.(e.pointerId); const next = e.shiftKey ? (v === 2 ? 1 : 2) : v ? 0 : 1; paint.current = next; cell(r, i, next); }}
                  onClick={(e) => { if (e.detail === 0) cell(r, i, v ? 0 : 1); }} />
              ))}
            </div>
          </div>
        ))}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-[var(--border)] px-2.5 py-1.5 text-[10.5px] text-[var(--muted)]">
        <input className="os-input !w-36 !py-1 text-[11.5px]" aria-label="Beat name" value={beat.name} maxLength={60} onChange={(e) => put({ name: e.target.value })} />
        <button className="os-btn !py-1 text-[11.5px]" onClick={saveBeat}>Save</button>
        {saved.some((s) => s.name === beat.name) && <button className="os-btn !py-1 text-[11.5px]" onClick={() => set({ saved: saved.filter((s) => s.name !== beat.name) })}>Delete saved</button>}
        <button className="os-btn !py-1 text-[11.5px]" onClick={() => download(`${beat.name.replace(/[^\w -]/g, "") || "beat"}.beat.json`, beatFile([beat]), "application/json")} title="Save this beat as a file">Export</button>
        {saved.length > 1 && <button className="os-btn !py-1 text-[11.5px]" onClick={() => download("my-beats.beat.json", beatFile(saved), "application/json")} title="Save all your beats as one file">Export all</button>}
        <button className="os-btn !py-1 text-[11.5px]" onClick={() => file.current?.click()} title="Open beats from a file">Import</button>
        <input ref={file} type="file" accept=".json,application/json" className="hidden" aria-label="Beats file to open" onChange={(e) => { void importFile(e.target.files?.[0]); e.target.value = ""; }} />
        <span>Drag across steps to paint. Shift makes an accent. Space plays.</span>
      </div>
    </div>
  );
}
