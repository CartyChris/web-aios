"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { useWM } from "@/kernel/wm";
import type { AppProps } from "@/kernel/types";
import { Icon } from "@/shell/icons";
import { insertScore, TABLE_SIZE, type ScoreEntry } from "@/lib/leaderboard";
import { motionOn } from "@/shell/motion";

/** What every game shares: the scoreboard, the frame around the board, sound, swipes, and
 *  knowing when the player has looked away. */

interface ScoreState {
  best: Record<string, number>;
  /** Top scores per game, with when they were set. Added later than `best`,
   *  so an older save simply starts with empty tables. */
  tables: Record<string, ScoreEntry[]>;
  submit: (game: string, score: number) => boolean;
  sound: boolean;
  setSound: (on: boolean) => void;
}

export const useScores = create<ScoreState>()(
  persist(
    (set, get) => ({
      best: {},
      tables: {},
      sound: true,
      setSound: (sound) => set({ sound }),
      /** True when it is a new record, so the caller can say so. */
      submit: (game, score) => {
        const { list } = insertScore(get().tables?.[game] ?? [], { score, at: Date.now() });
        set((s) => ({ tables: { ...(s.tables ?? {}), [game]: list } }));
        if (score <= (get().best[game] ?? 0)) return false;
        set((s) => ({ best: { ...s.best, [game]: score } }));
        return true;
      },
    }),
    { name: "webaios.arcade.v1", storage: createJSONStorage(() => localStorage) },
  ),
);

/** Pauses the game when the player looks away. */
export function useAway(win: AppProps["win"] | undefined) {
  /* Pause when the player looks away: another OS window takes focus, the
     browser window blurs, or the tab is hidden. Resuming is always a click or
     a key, never automatic, so coming back is not an instant death. */
  const focusedId = useWM((s) => s.focused);
  const [manual, setManual] = useState(false);
  const [away, setAway] = useState(false);
  const osFocused = !win || focusedId === win.id;
  const [wasFocused, setWasFocused] = useState(osFocused);
  if (osFocused !== wasFocused) {
    setWasFocused(osFocused);
    if (!osFocused) setAway(true);
  }
  useEffect(() => {
    const onBlur = () => setAway(true);
    const onVis = () => { if (document.hidden) setAway(true); };
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVis);
    return () => { window.removeEventListener("blur", onBlur); document.removeEventListener("visibilitychange", onVis); };
  }, []);
  const paused = manual || away;
  const togglePause = useCallback(() => {
    // Only the focused arcade window can resume; a P typed elsewhere must not.
    if (paused) { if (!osFocused) return; setManual(false); setAway(false); } else setManual(true);
  }, [paused, osFocused]);
  const pause = { paused, onTogglePause: togglePause };
  return { pause, osFocused };
}

/** Keys for a game, only while its window is the one in use and nobody is typing in a field. */
export function useKeys(win: AppProps["win"] | undefined, onKey: (e: KeyboardEvent) => void, up?: (e: KeyboardEvent) => void) {
  const fns = useRef({ onKey, up });
  useEffect(() => { fns.current = { onKey, up }; });
  useEffect(() => {
    const mine = (e: KeyboardEvent) => (!win || useWM.getState().focused === win.id) && !(e.target as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable], [role=dialog]:not([data-window-id])");
    const down = (e: KeyboardEvent) => { if (mine(e) && !e.metaKey && !e.ctrlKey && !e.altKey) fns.current.onKey(e); };
    // Releases are always heard: a key held while focus leaves must not stay held.
    const release = (e: KeyboardEvent) => fns.current.up?.(e);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", release);
    return () => { window.removeEventListener("keydown", down); window.removeEventListener("keyup", release); };
  }, [win]);
}

/** The size of a box, for a board drawn to fit it. */
export function useSize(ref: React.RefObject<HTMLElement | null>) {
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

/* ── Sound ────────────────────────────────────────────────────────────────── */

type Wave = OscillatorType;
/** [from Hz, to Hz, milliseconds, loudness, shape], played one after another. */
const SFX: Record<string, Array<[number, number, number, number, Wave]>> = {
  tap: [[520, 420, 45, 0.05, "triangle"]],
  place: [[220, 130, 80, 0.09, "triangle"]],
  flip: [[700, 980, 60, 0.04, "sine"]],
  good: [[523, 523, 70, 0.06, "triangle"], [784, 784, 110, 0.06, "triangle"]],
  bad: [[190, 130, 170, 0.06, "sawtooth"]],
  shoot: [[880, 320, 55, 0.018, "square"]],
  boom: [[150, 38, 260, 0.11, "sawtooth"]],
  clear: [[392, 392, 60, 0.06, "square"], [523, 523, 60, 0.06, "square"], [784, 784, 130, 0.06, "square"]],
  win: [[523, 523, 100, 0.07, "triangle"], [659, 659, 100, 0.07, "triangle"], [784, 784, 100, 0.07, "triangle"], [1047, 1047, 260, 0.07, "triangle"]],
  lose: [[392, 370, 160, 0.06, "triangle"], [311, 294, 160, 0.06, "triangle"], [233, 174, 340, 0.06, "triangle"]],
};
let audio: AudioContext | null = null;
export function sfx(name: keyof typeof SFX & string) {
  if (!useScores.getState().sound) return;
  try {
    audio ??= new AudioContext();
    if (audio.state === "suspended") void audio.resume();
    let at = audio.currentTime;
    for (const [from, to, ms, gain, type] of SFX[name]) {
      const o = audio.createOscillator(), g = audio.createGain(), end = at + ms / 1000;
      o.type = type;
      o.frequency.setValueAtTime(from, at);
      if (to !== from) o.frequency.exponentialRampToValueAtTime(to, end);
      g.gain.setValueAtTime(0.0001, at);
      g.gain.exponentialRampToValueAtTime(gain, at + 0.006);
      g.gain.exponentialRampToValueAtTime(0.0001, end);
      o.connect(g).connect(audio.destination);
      o.start(at); o.stop(end + 0.02);
      at += (ms / 1000) * 0.85;
    }
  } catch { /* no audio here: the game is complete without it */ }
}

/** A number that pops when it goes up. */
function CountUp({ n }: { n: number }) {
  const ref = useRef<HTMLSpanElement>(null), was = useRef(n);
  useEffect(() => {
    if (n > was.current && motionOn()) ref.current?.animate([{ transform: "scale(1.45)", color: "var(--accent-ink)" }, { transform: "none" }], { duration: 240, easing: "ease-out" });
    was.current = n;
  }, [n]);
  return <span ref={ref} className="inline-block">{n}</span>;
}

/* ── Shared chrome ────────────────────────────────────────────────────────── */

export interface PauseProps { paused?: boolean; onTogglePause?: () => void }
export interface GameProps extends PauseProps { onScore: (n: number) => boolean; best: number; table?: ScoreEntry[] }

export function Board({ title, score, best, status, onRestart, children, footer, paused, onTogglePause, table, extra, newLabel }: {
  title: string; /** Leave out for a game that has no points. */ score?: number; best?: number; status?: string;
  /** Controls of the game's own, before the shared ones. */ extra?: React.ReactNode; newLabel?: string;
  onRestart: () => void; children: React.ReactNode; footer?: string;
  table?: ScoreEntry[];
} & PauseProps) {
  const [showTable, setShowTable] = useState(false);
  const sound = useScores((s) => s.sound), setSound = useScores((s) => s.setSound);
  return (
    <div className="flex h-full flex-col" role="group" aria-label={title}>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-[var(--border)] px-2.5 py-1.5">
        {score !== undefined && <span className="os-chip tabular-nums">score <CountUp n={score} /></span>}
        {best !== undefined && <span className="os-chip tabular-nums">best {best}</span>}
        {status && <span className="os-chip !border-[var(--accent)] !text-[var(--accent-ink)]">{status}</span>}
        <div className="flex-1" />
        {extra}
        {score !== undefined && (
          <button className="os-btn !py-1 text-[11px]" onClick={() => setShowTable((v) => !v)} aria-expanded={showTable} title={`Top ${TABLE_SIZE} scores on this device`}>
            <Icon name="trophy" size={11} />Top {TABLE_SIZE}
          </button>
        )}
        <button className="os-btn !py-1 text-[11px]" onClick={() => setSound(!sound)} aria-pressed={sound} aria-label="Game sounds" title={sound ? "Sound is on" : "Sound is off"}>
          <Icon name="speaker" size={11} style={{ opacity: sound ? 1 : 0.35 }} />
        </button>
        {onTogglePause && (
          <button className="os-btn !py-1 text-[11px]" onClick={onTogglePause} title="Pause or resume (P)">
            <Icon name={paused ? "play" : "pause"} size={11} className="mr-1" />{paused ? "Resume" : "Pause"}
          </button>
        )}
        <button className="os-btn !py-1 text-[11px]" onClick={onRestart}>
          <Icon name="refresh" size={11} className="mr-1" />{newLabel || "New game"}
        </button>
      </div>
      {showTable && (
        <div className="shrink-0 border-b border-[var(--border)] px-2.5 py-1.5 text-[11px]">
          {!table?.length ? (
            <span className="text-[var(--muted)]">No finished games yet. A score is recorded when a round ends.</span>
          ) : (
            <ol className="grid gap-0.5">
              {table.map((e, i) => (
                <li key={`${e.at}-${i}`} className="flex items-center gap-2 tabular-nums">
                  <span className="w-4 text-[var(--muted)]">{i + 1}.</span>
                  <span className="w-16 font-medium">{e.score}</span>
                  <span className="text-[var(--muted)]">{new Date(e.at).toLocaleDateString()} {new Date(e.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
      <div className="relative grid min-h-0 flex-1 place-items-center overflow-hidden p-2">
        {children}
        {paused && onTogglePause && (
          <button
            className="absolute inset-0 grid place-items-center"
            style={{ background: "color-mix(in srgb, var(--bg) 55%, transparent)" }}
            onClick={onTogglePause}
            aria-label="Paused. Resume"
          >
            <span className="glass flex items-center gap-2 px-4 py-2 text-[13px] font-medium" style={{ borderRadius: "var(--radius)" }}>
              <Icon name="play" size={14} />Paused. Click or press P to resume
            </span>
          </button>
        )}
      </div>
      {footer && <div className="shrink-0 border-t border-[var(--border)] px-2.5 py-1 text-[10.5px] text-[var(--muted)]">{footer}</div>}
    </div>
  );
}

/** Read a live theme token, so a game repaints with the OS instead of being
 *  the one surface that ignores the palette. */
export function token(name: string, fallback: string) {
  if (typeof window === "undefined") return fallback;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

/** Swipe detection shared by the two grid games — this OS runs on phones, and
 *  arrow keys are not available there. */
export function useSwipe(el: React.RefObject<HTMLElement | null>, onSwipe: (dir: "up" | "down" | "left" | "right") => void) {
  useEffect(() => {
    const node = el.current;
    if (!node) return;
    let sx = 0, sy = 0, active = false;
    const down = (e: PointerEvent) => { sx = e.clientX; sy = e.clientY; active = true; };
    const up = (e: PointerEvent) => {
      if (!active) return;
      active = false;
      const dx = e.clientX - sx, dy = e.clientY - sy;
      if (Math.abs(dx) < 24 && Math.abs(dy) < 24) return;
      onSwipe(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right" : "left") : dy > 0 ? "down" : "up");
    };
    node.addEventListener("pointerdown", down);
    node.addEventListener("pointerup", up);
    return () => { node.removeEventListener("pointerdown", down); node.removeEventListener("pointerup", up); };
  }, [el, onSwipe]);
}
