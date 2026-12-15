"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AppProps } from "@/kernel/types";
import { bus } from "@/kernel/bus";
import { W, H, HIDDEN, start, shift, rotate, fall, drop, hold, ghost, cells, shape, speed, fits, type Blocks as Game } from "@/lib/games/blocks";
import { Board, sfx, token, useAway, useKeys, useScores, useSize } from "./_games";
import { motionOn } from "@/shell/motion";

/* Falling blocks. Rules in lib/games/blocks.ts; this file is the clock, the keys and the paint. */

const HUE = ["", "#4cc9f0", "#f9c74f", "#b388ff", "#80ed99", "#ff6b81", "#5b8cff", "#ff9f45"];
const ROWS = H - HIDDEN;
/** How long a piece rests before it sets, so it can still be slid into a gap at any speed. */
const REST = 450;

function tile(g: CanvasRenderingContext2D, x: number, y: number, s: number, color: string, alpha = 1) {
  g.globalAlpha = alpha;
  g.fillStyle = color;
  g.beginPath(); g.roundRect(x + 1, y + 1, s - 2, s - 2, s * 0.16); g.fill();
  g.fillStyle = "rgba(255,255,255,.28)"; g.fillRect(x + s * 0.16, y + s * 0.12, s * 0.68, s * 0.1);
  g.fillStyle = "rgba(0,0,0,.2)"; g.fillRect(x + s * 0.16, y + s * 0.8, s * 0.68, s * 0.08);
  g.globalAlpha = 1;
}
function Mini({ kind, label }: { kind: number | null; label: string }) {
  const c = kind ? shape(kind) : [];
  return (
    <div className="rounded-lg border border-[var(--border)] p-1.5 text-center">
      <div className="os-label">{label}</div>
      <svg viewBox="-0.2 -0.2 4.4 2.400" className="mx-auto h-8 w-full" role="img" aria-label={`${label}: ${kind ? "IOTSZJL"[kind - 1] : "nothing"}`}>{c.map(([x, y], i) => <rect key={i} x={x + (kind === 1 ? 0 : kind === 2 ? 1 : 0.5)} y={kind === 1 ? 0.500 : y} width={0.92} height={0.92} rx={0.15} fill={HUE[kind!]} />)}</svg>
    </div>
  );
}

type Act = "left" | "right" | "turn" | "back" | "drop" | "hold" | "soft";
const KEYS: Record<string, Act | undefined> = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "turn", x: "turn", z: "back", " ": "drop", c: "hold", ArrowDown: "soft" };

export default function Blocks({ win }: AppProps) {
  const canvas = useRef<HTMLCanvasElement>(null), wrap = useRef<HTMLDivElement>(null), { w, h } = useSize(wrap), cell = Math.floor(Math.min((w - 96) / W, h / ROWS));
  const game = useRef<Game | null>(null), fx = useRef<{ rows: number[]; at: number }>({ rows: [], at: 0 }), clock = useRef({ down: 0, rest: 0 });
  // What the panel shows. The board itself is painted from the ref, sixty times a second.
  const [hud, setHud] = useState({ score: 0, lines: 0, level: 1, hold: null as number | null, next: [] as number[], over: false });
  const { pause } = useAway(win);
  const submit = useScores((s) => s.submit), best = useScores((s) => s.best.blocks ?? 0), table = useScores((s) => s.tables?.blocks);
  const over = hud.over, paused = !!pause.paused && !over;

  const apply = useCallback((n: Game) => {
    const was = game.current;
    if (!was || n === was) return false;
    game.current = n;
    const landed = n.well !== was.well;
    if (landed) {
      clock.current = { down: 0, rest: 0 };
      if (n.cleared.length) { fx.current = { rows: n.cleared, at: performance.now() }; sfx(n.cleared.length === 4 ? "win" : "clear"); } else sfx("place");
      if (n.cleared.length === 4) bus.emit("celebrate");
    }
    if (landed || n.score !== was.score || n.hold !== was.hold) setHud({ score: n.score, lines: n.lines, level: n.level, hold: n.hold, next: n.bag.slice(0, 3), over: n.over });
    if (n.over && !was.over) { sfx("lose"); if (submit("blocks", n.score)) bus.emit("celebrate"); }
    return true;
  }, [submit]);
  const fresh = useCallback(() => { const n = start(Math.random); game.current = n; clock.current = { down: 0, rest: 0 }; setHud({ score: 0, lines: 0, level: 1, hold: null, next: n.bag.slice(0, 3), over: false }); }, []);

  const keys = useRef({ dir: 0, since: 0, last: 0, soft: false });
  const act = useCallback((what: Act) => {
    const g = game.current;
    if (!g || g.over) return;
    const n = what === "left" ? shift(g, -1) : what === "right" ? shift(g, 1) : what === "turn" ? rotate(g) : what === "back" ? rotate(g, -1) : what === "drop" ? drop(g) : what === "hold" ? hold(g) : fits(g.well, { ...g.now, y: g.now.y + 1 }) ? fall(g, true) : g;
    if (apply(n) && what !== "drop" && what !== "soft") { clock.current.rest = 0; sfx("tap"); }
  }, [apply]);

  useKeys(win, (e) => {
    if (e.key === "p" || e.key === "P") { pause.onTogglePause?.(); return; }
    const a = KEYS[e.key];
    if (!a) return;
    e.preventDefault();
    if (paused || e.repeat) return;
    if (a === "left" || a === "right") keys.current = { ...keys.current, dir: a === "left" ? -1 : 1, since: performance.now(), last: 0 };
    if (a === "soft") keys.current.soft = true;
    act(a);
  }, (e) => { if (e.key === "ArrowDown") keys.current.soft = false; if ((e.key === "ArrowLeft" && keys.current.dir < 0) || (e.key === "ArrowRight" && keys.current.dir > 0)) keys.current.dir = 0; });

  useEffect(() => {
    const el = canvas.current, g = el?.getContext("2d");
    if (!el || !g) return;
    if (!game.current) fresh();
    let raf = 0, last = performance.now();
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(100, now - last), s = game.current!;
      last = now;
      if (!paused && !s.over) {
        const k = keys.current, c = clock.current;
        // Held left or right repeats after a moment, then quickly: measured here, not by the keyboard.
        if (k.dir && now - k.since > 160 && now - k.last > 38) { k.last = now; act(k.dir < 0 ? "left" : "right"); }
        const grounded = !fits(game.current!.well, { ...game.current!.now, y: game.current!.now.y + 1 });
        if (grounded) { c.rest += dt; c.down = 0; if (c.rest > REST) apply(fall(game.current!)); }
        else { c.rest = 0; c.down += dt; const each = k.soft ? Math.min(38, speed(s.level)) : speed(s.level); while (c.down >= each) { c.down -= each; if (!fits(game.current!.well, { ...game.current!.now, y: game.current!.now.y + 1 })) break; apply(fall(game.current!, k.soft)); } }
      }
      const dpr = Math.min(2, devicePixelRatio || 1), cw = el.clientWidth, ch = el.clientHeight;
      if (!cw) return;
      if (el.width !== Math.round(cw * dpr) || el.height !== Math.round(ch * dpr)) { el.width = Math.round(cw * dpr); el.height = Math.round(ch * dpr); }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      const t = cw / W, n = game.current!;
      g.fillStyle = token("--bg2", "#132845"); g.fillRect(0, 0, cw, ch);
      g.strokeStyle = "rgba(128,150,180,.13)"; g.lineWidth = 1; g.beginPath();
      for (let x = 1; x < W; x++) { g.moveTo(x * t, 0); g.lineTo(x * t, ch); } for (let y = 1; y < ROWS; y++) { g.moveTo(0, y * t); g.lineTo(cw, y * t); } g.stroke();
      n.well.forEach((v, i) => { if (v) tile(g, (i % W) * t, (Math.floor(i / W) - HIDDEN) * t, t, HUE[v], n.over ? 0.45 : 1); });
      if (!n.over) {
        g.lineWidth = 2; g.strokeStyle = HUE[n.now.kind]; g.globalAlpha = 0.5;
        for (const [x, y] of cells(ghost(n))) g.strokeRect(x * t + 2, (y - HIDDEN) * t + 2, t - 4, t - 4);
        g.globalAlpha = 1;
        for (const [x, y] of cells(n.now)) tile(g, x * t, (y - HIDDEN) * t, t, HUE[n.now.kind]);
      }
      const age = now - fx.current.at;
      if (age < 260 && motionOn()) { g.fillStyle = `rgba(255,255,255,${0.85 * (1 - age / 260)})`; const wd = cw * (1 - (age / 260) * 0.5); for (const y of fx.current.rows) g.fillRect((cw - wd) / 2, (y - HIDDEN) * t, wd, t); }
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [paused, apply, act, fresh]);

  // A finger on the board: slide to move, tap to turn, flick down to drop, flick up to hold.
  const touch = useRef<{ x: number; y: number; steps: number; moved: boolean; at: number } | null>(null);
  return (
    <Board
      title="Blocks" score={hud.score} best={best} table={table} status={over ? "Game over" : `Level ${hud.level}`} paused={paused} onTogglePause={pause.onTogglePause} onRestart={fresh}
      footer="Arrows move, Up or X turns, Z turns back, Space drops, C holds. On a phone: slide, tap, flick down, flick up."
    >
      <div ref={wrap} className="flex h-full w-full items-center justify-center gap-3">
        <canvas
          ref={canvas} role="img" aria-label="Blocks board" data-lines={hud.lines} className="shrink-0 touch-none rounded-lg outline outline-1 outline-[var(--border)]" style={{ width: Math.max(0, cell * W), height: Math.max(0, cell * ROWS) }}
          onPointerDown={(e) => { touch.current = { x: e.clientX, y: e.clientY, steps: 0, moved: false, at: performance.now() }; e.currentTarget.setPointerCapture(e.pointerId); }}
          onPointerMove={(e) => { const t = touch.current; if (!t || paused) return; const want = Math.round((e.clientX - t.x) / (e.currentTarget.clientWidth / W)); while (t.steps !== want) { const d = Math.sign(want - t.steps); act(d < 0 ? "left" : "right"); t.steps += d; t.moved = true; } }}
          onPointerUp={(e) => { const t = touch.current; touch.current = null; if (!t || paused) return; const dy = e.clientY - t.y, quick = performance.now() - t.at < 350; if (dy > 50 && quick && !t.moved) act("drop"); else if (dy < -50 && quick && !t.moved) act("hold"); else if (!t.moved && Math.abs(dy) < 12) act("turn"); }}
        />
        <div className="grid w-[84px] shrink-0 gap-2">
          <Mini kind={hud.hold} label="Hold" />
          {hud.next.map((k, i) => <Mini key={i} kind={k} label={i ? "Then" : "Next"} />)}
          <div className="rounded-lg border border-[var(--border)] p-1.5 text-center"><div className="os-label">Lines</div><div className="text-[16px] font-semibold tabular-nums">{hud.lines}</div></div>
        </div>
      </div>
    </Board>
  );
}
