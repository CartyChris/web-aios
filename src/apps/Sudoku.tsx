"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import type { AppProps } from "@/kernel/types";
import { bus } from "@/kernel/bus";
import { LEVELS, conflicts, generate, peers } from "@/lib/games/sudoku";
import { Board, sfx, useAway, useKeys, useScores, useSize } from "./_games";
import { cn } from "@/lib/cn";

/* Sudoku. Puzzles are made here and each has exactly one answer (lib/games/sudoku.ts). */

interface Saved { puzzle: number[]; answer: number[]; grid: number[]; notes: number[]; level: number; secs: number; hints: number }
const make = (level: number): Saved => { const { puzzle, answer } = generate(Math.random, LEVELS[level].clues); return { puzzle, answer, grid: [...puzzle], notes: new Array(81).fill(0), level, secs: 0, hints: 0 }; };
const whole = (x: unknown): x is number[] => Array.isArray(x) && x.length === 81 && x.every((n) => Number.isInteger(n));
const useSudoku = create<{ g: Saved | null; set: (g: Saved) => void }>()(
  persist((set) => ({ g: null, set: (g) => set({ g }) }), {
    name: "webaios.sudoku.v1", storage: createJSONStorage(() => localStorage),
    merge: (raw, now) => { const g = (raw as { g?: Saved } | undefined)?.g; return { ...now, g: g && whole(g.puzzle) && whole(g.answer) && whole(g.grid) && whole(g.notes) && LEVELS[g.level] ? g : null }; },
  }),
);

export default function Sudoku({ win }: AppProps) {
  const saved = useSudoku((s) => s.g), save = useSudoku((s) => s.set);
  const [first] = useState(() => make(0));
  const g = saved ?? first;
  const [at, setAt] = useState(40);
  const [pencil, setPencil] = useState(false);
  const [past, setPast] = useState<Saved[]>([]);
  const wrap = useRef<HTMLDivElement>(null), { w, h } = useSize(wrap);
  const { pause } = useAway(win);
  const submit = useScores((s) => s.submit), best = useScores((s) => s.best.sudoku ?? 0), table = useScores((s) => s.tables?.sudoku);
  const bad = useMemo(() => conflicts(g.grid), [g.grid]);
  const done = g.grid.every((v, i) => v === g.answer[i]);
  const score = Math.max(50, (g.level + 1) * 1000 - g.secs - g.hints * 100);

  useEffect(() => {
    if (done || pause.paused) return;
    const t = setInterval(() => { const s = useSudoku.getState().g ?? first; save({ ...s, secs: s.secs + 1 }); }, 1000);
    return () => clearInterval(t);
  }, [done, pause.paused, save, first]);

  const write = useCallback((n: Saved) => {
    setPast((p) => [...p.slice(-100), g]);
    save(n);
    if (n.grid.every((v, i) => v === n.answer[i])) { submit("sudoku", Math.max(50, (n.level + 1) * 1000 - n.secs - n.hints * 100)); sfx("win"); bus.emit("celebrate"); }
  }, [g, save, submit]);
  const put = (d: number) => {
    if (done || g.puzzle[at]) return;
    if (pencil && d) { if (g.grid[at]) return; const notes = [...g.notes]; notes[at] ^= 1 << d; write({ ...g, notes }); sfx("tap"); return; }
    const grid = [...g.grid], notes = [...g.notes];
    grid[at] = grid[at] === d ? 0 : d;
    if (grid[at]) { notes[at] = 0; for (let i = 0; i < 81; i++) if (peers(i, at)) notes[i] &= ~(1 << d); }
    sfx(grid[at] && conflicts(grid).has(at) ? "bad" : "place");
    write({ ...g, grid, notes });
  };
  const reveal = () => {
    const i = !g.grid[at] || g.grid[at] !== g.answer[at] ? at : g.grid.findIndex((v, k) => v !== g.answer[k]);
    if (i < 0) return;
    const grid = [...g.grid]; grid[i] = g.answer[i]; setAt(i); write({ ...g, grid, hints: g.hints + 1 }); sfx("good");
  };
  const undo = () => { const p = past.at(-1); if (p) { save({ ...p, secs: g.secs, hints: g.hints }); setPast(past.slice(0, -1)); sfx("flip"); } };
  const fresh = (level = g.level) => { save(make(level)); setPast([]); sfx("flip"); };

  useKeys(win, (e) => {
    const step = { ArrowUp: -9, ArrowDown: 9, ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (step) { e.preventDefault(); setAt((a) => (a + step + 81) % 81); }
    else if (/^[1-9]$/.test(e.key)) put(Number(e.key));
    else if (e.key === "Backspace" || e.key === "Delete" || e.key === "0") put(0);
    else if (e.key === "n") setPencil((p) => !p); else if (e.key === "u") undo();
  });

  const wide = w > h * 1.15, size = Math.floor(Math.min(wide ? w - 170 : w, wide ? h : h - 112, 620) / 9) * 9, same = g.grid[at];
  const left = (d: number) => 9 - g.grid.filter((v) => v === d).length;
  return (
    <Board
      title="Sudoku" score={score} best={best} table={table} status={done ? "Solved" : `${Math.floor(g.secs / 60)}:${String(g.secs % 60).padStart(2, "0")}`}
      paused={!done && pause.paused} onTogglePause={pause.onTogglePause} onRestart={() => fresh()} newLabel="New puzzle"
      footer="Arrows and 1 to 9, or tap. N switches to pencil marks. Faster is worth more; a hint costs 100."
      extra={<>
        <select className="os-input !w-auto !py-0.5 text-[11px]" aria-label="Difficulty" value={g.level} onChange={(e) => fresh(Number(e.target.value))}>{LEVELS.map((l, i) => <option key={l.id} value={i}>{l.name}</option>)}</select>
        <button className="os-btn !py-1 text-[11px]" onClick={undo} disabled={!past.length || done}>Undo</button>
        <button className="os-btn !py-1 text-[11px]" onClick={reveal} disabled={done}>Hint</button>
      </>}
    >
      <div ref={wrap} className={cn("flex h-full w-full items-center justify-center gap-4", !wide && "flex-col gap-2")}>
        {size > 0 && <>
          <div className="grid shrink-0 grid-cols-9 overflow-hidden rounded-lg border-2 border-[var(--muted)]" style={{ width: size, height: size }} role="grid" aria-label="Sudoku grid" data-solved={done}>
            {g.grid.map((v, i) => {
              const given = g.puzzle[i] > 0, r = Math.floor(i / 9), c = i % 9;
              return (
                <button
                  key={i} onClick={() => { setAt(i); sfx("tap"); }} aria-pressed={i === at}
                  aria-label={`Row ${r + 1} column ${c + 1}, ${v || "empty"}${given ? ", given" : ""}${bad.has(i) ? ", clashes" : ""}`}
                  className={cn("sudoku-cell relative grid place-items-center p-0 tabular-nums", given ? "font-semibold" : "text-[var(--accent)]", bad.has(i) && "!text-[var(--danger)]", done && "sudoku-done")}
                  style={{
                    fontSize: size / 9 * 0.52, animationDelay: `${(r + c) * 35}ms`,
                    borderRight: c === 8 ? 0 : `${c % 3 === 2 ? 2 : 1}px solid ${c % 3 === 2 ? "var(--muted)" : "var(--border)"}`, borderBottom: r === 8 ? 0 : `${r % 3 === 2 ? 2 : 1}px solid ${r % 3 === 2 ? "var(--muted)" : "var(--border)"}`,
                    background: i === at ? "color-mix(in srgb, var(--accent) 38%, var(--panel-solid))" : v && v === same ? "color-mix(in srgb, var(--accent) 22%, var(--panel-solid))" : peers(i, at) ? "color-mix(in srgb, var(--accent) 9%, var(--panel-solid))" : "var(--panel-solid)",
                  }}
                >
                  {v || (g.notes[i] ? <span className="grid h-full w-full grid-cols-3 p-[6%] text-[var(--muted)]" style={{ fontSize: size / 9 * 0.23 }}>{[1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => <span key={d} className="grid place-items-center leading-none">{g.notes[i] & (1 << d) ? d : ""}</span>)}</span> : "")}
                </button>
              );
            })}
          </div>
          <div className={cn("grid gap-1.5", wide ? "w-[150px] grid-cols-3" : "w-full max-w-[460px] grid-cols-9")}>
            {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => <button key={d} className="os-btn !flex-col !gap-0 !px-0 text-[17px]" onClick={() => put(d)} disabled={!left(d) && !pencil} aria-label={`Put ${d}, ${left(d)} left`}>{d}<span className="text-[9px] text-[var(--muted)]">{left(d)}</span></button>)}
            <button className={cn("os-btn text-[11.5px]", wide ? "col-span-3" : "col-span-5")} data-variant={pencil ? "primary" : undefined} aria-pressed={pencil} onClick={() => setPencil(!pencil)}>Pencil</button>
            <button className={cn("os-btn text-[11.5px]", wide ? "col-span-3" : "col-span-4")} onClick={() => put(0)}>Erase</button>
          </div>
        </>}
      </div>
    </Board>
  );
}
