"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AppProps } from "@/kernel/types";
import { bus } from "@/kernel/bus";
import { FW, FH, begin, step, type Starfall as Game, type Input } from "@/lib/games/starfall";
import { Board, sfx, token, useAway, useKeys, useScores, useSize } from "./_games";
import { motionOn } from "@/shell/motion";

/* Starfall. The game is lib/games/starfall.ts; this file is input, sound and paint. */

const HUE = { rock: "#f4a261", chaser: "#ff5d8f", gunner: "#a78bfa", boss: "#ff3b5c" };
const POWER = { spread: ["#ffd166", "S"], shield: ["#4cc9f0", "O"], rapid: ["#80ed99", "R"] } as const;
/** Fixed stars at three depths: the same sky every time, so no randomness while painting. */
const STARS = Array.from({ length: 90 }, (_, i) => ({ x: (i * 137.5) % FW, y: (i * 271.3) % FH, d: 1 + (i % 3) }));

export default function Starfall({ win }: AppProps) {
  const canvas = useRef<HTMLCanvasElement>(null), game = useRef<Game | null>(null);
  const wrap = useRef<HTMLDivElement>(null), { w, h } = useSize(wrap), width = Math.floor(Math.min(w, (h * FW) / FH));
  const input = useRef<Input>({ dx: 0, dy: 0, to: null }), held = useRef(new Set<string>());
  const [hud, setHud] = useState({ score: 0, lives: 3, wave: 1, combo: 1, over: false, ready: false });
  const { pause } = useAway(win);
  const submit = useScores((s) => s.submit), best = useScores((s) => s.best.starfall ?? 0), table = useScores((s) => s.tables?.starfall);
  const paused = !!pause.paused && !hud.over && hud.ready;
  const fresh = useCallback(() => { game.current = begin(Math.random); setHud({ score: 0, lives: 3, wave: 1, combo: 1, over: false, ready: true }); sfx("good"); }, []);

  useKeys(win, (e) => {
    const k = e.key.toLowerCase();
    if (k === "p") { pause.onTogglePause?.(); return; }
    if ((k === " " || k === "enter") && (hud.over || !hud.ready)) { e.preventDefault(); fresh(); return; }
    if (/^(arrow(up|down|left|right)|[wasd])$/.test(k)) { e.preventDefault(); held.current.add(k); input.current.to = null; }
  }, (e) => held.current.delete(e.key.toLowerCase()));

  useEffect(() => {
    const el = canvas.current, c = el?.getContext("2d");
    if (!el || !c) return;
    let raf = 0, last = performance.now(), sky = 0, shown = "";
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.1, (now - last) / 1000), g = game.current;
      last = now;
      const live = g && hud.ready && !paused && !g.over;
      if (live) {
        const h = held.current, on = (...k: string[]) => (k.some((x) => h.has(x)) ? 1 : 0);
        input.current.dx = on("arrowright", "d") - on("arrowleft", "a"); input.current.dy = on("arrowdown", "s") - on("arrowup", "w");
        const was = { lives: g.lives, shield: g.shield, foes: g.foes.length, score: g.score, shots: g.shots.length, powers: g.powers.length, wave: g.wave };
        step(g, input.current, dt);
        if (g.lives < was.lives || (was.shield && !g.shield)) sfx("boom"); else if (g.score > was.score) sfx(g.wave > was.wave ? "good" : "boom"); else if (g.shots.length > was.shots) sfx("shoot");
        const say = `${g.score}/${g.lives}/${g.wave}/${g.combo}/${g.over}`;
        if (say !== shown) { shown = say; setHud({ score: g.score, lives: g.lives, wave: g.wave, combo: g.combo, over: g.over, ready: true }); }
        if (g.over) { sfx("lose"); if (submit("starfall", g.score)) bus.emit("celebrate"); }
      }
      if (!paused) sky += dt;
      const dpr = Math.min(2, devicePixelRatio || 1), w = el.clientWidth;
      if (!w) return;
      if (el.width !== Math.round(w * dpr)) { el.width = Math.round(w * dpr); el.height = Math.round((w * FH) / FW * dpr); }
      const k = (w * dpr) / FW;
      c.setTransform(k, 0, 0, k, 0, 0);
      const bg = c.createLinearGradient(0, 0, 0, FH); bg.addColorStop(0, "#050914"); bg.addColorStop(1, "#131a38"); c.fillStyle = bg; c.fillRect(0, 0, FW, FH);
      for (const s of STARS) { c.globalAlpha = 0.25 * s.d; c.fillStyle = "#dbe9ff"; c.fillRect(s.x, (s.y + sky * 22 * s.d * s.d) % FH, s.d * 0.7, s.d * (live ? 1.8 : 0.8)); }
      c.globalAlpha = 1;
      if (!g) return;
      if (g.shake && motionOn()) c.translate(Math.sin(now / 13) * g.shake * 16, Math.cos(now / 11) * g.shake * 16);
      for (const s of g.sparks) { c.globalAlpha = Math.min(1, s.life * 2.200); c.fillStyle = `hsl(${s.hue} 95% 66%)`; c.fillRect(s.x - 1.5, s.y - 1.5, 3, 3); }
      c.globalAlpha = 1;
      for (const s of g.shots) { c.fillStyle = s.mine ? token("--accent", "#67e8f9") : "#ff8fa3"; if (s.mine) c.fillRect(s.x - 1.5, s.y - 7, 3, 12); else { c.beginPath(); c.arc(s.x, s.y, 4, 0, 7); c.fill(); } }
      for (const p of g.powers) { const [col, l] = POWER[p.kind]; c.strokeStyle = c.fillStyle = col; c.lineWidth = 2; c.beginPath(); c.arc(p.x, p.y, 11 + Math.sin(now / 130), 0, 7); c.stroke(); c.font = "bold 12px sans-serif"; c.textAlign = "center"; c.fillText(l, p.x, p.y + 4); }
      for (const f of g.foes) {
        c.save(); c.translate(f.x, f.y); c.fillStyle = f.hit ? "#fff" : HUE[f.kind]; c.beginPath();
        if (f.kind === "rock") { c.rotate(f.t * 1.2); for (let i = 0; i < 8; i++) { const a = i * 0.785, r = f.r * (i % 2 ? 0.78 : 1.05); c.lineTo(Math.cos(a) * r, Math.sin(a) * r); } }
        else if (f.kind === "chaser") { c.moveTo(0, f.r + 3); c.lineTo(-f.r, -f.r); c.lineTo(0, -f.r * 0.4); c.lineTo(f.r, -f.r); }
        else if (f.kind === "gunner") { for (let i = 0; i < 6; i++) c.lineTo(Math.cos(i * 1.047) * f.r * 1.1, Math.sin(i * 1.047) * f.r * 1.1); }
        else { c.moveTo(0, f.r); c.lineTo(-f.r * 1.2, 0); c.lineTo(-f.r * 0.7, -f.r * 0.8); c.lineTo(f.r * 0.7, -f.r * 0.8); c.lineTo(f.r * 1.2, 0); }
        c.closePath(); c.fill(); c.fillStyle = "rgba(0,0,0,.35)"; c.beginPath(); c.arc(0, 0, f.r * 0.32, 0, 7); c.fill(); c.restore();
        if (f.max > 3) { c.fillStyle = "rgba(255,255,255,.2)"; c.fillRect(f.x - f.r, f.y - f.r - 9, f.r * 2, 3); c.fillStyle = "#ff6b81"; c.fillRect(f.x - f.r, f.y - f.r - 9, f.r * 2 * (f.hp / f.max), 3); }
      }
      if (!g.over && (g.safe <= 0 || Math.floor(now / 90) % 2)) {
        c.save(); c.translate(g.x, g.y);
        c.fillStyle = "#ffb454"; c.beginPath(); c.moveTo(-4, 9); c.lineTo(0, 16 + Math.sin(now / 30) * 4); c.lineTo(4, 9); c.fill();
        c.fillStyle = "#eaf6ff"; c.beginPath(); c.moveTo(0, -14); c.lineTo(11, 10); c.lineTo(0, 5); c.lineTo(-11, 10); c.closePath(); c.fill();
        c.fillStyle = token("--accent", "#67e8f9"); c.beginPath(); c.arc(0, -1, 2.800, 0, 7); c.fill();
        if (g.shield) { c.strokeStyle = "#4cc9f0"; c.lineWidth = 2; c.beginPath(); c.arc(0, 0, 18, 0, 7); c.stroke(); }
        c.restore();
      }
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [paused, hud.ready, submit]);

  const point = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect(), touch = e.pointerType !== "mouse";
    // A finger would cover the ship, so on a touch screen the ship flies a little above it.
    input.current.to = { x: ((e.clientX - r.left) / r.width) * FW, y: ((e.clientY - r.top) / r.height) * FH - (touch ? 46 : 0) };
  };
  return (
    <Board
      title="Starfall" score={hud.score} best={best} table={table} paused={paused} onTogglePause={pause.onTogglePause} onRestart={fresh}
      status={hud.over ? "Game over" : `Wave ${hud.wave}, ${hud.lives} ${hud.lives === 1 ? "life" : "lives"}${hud.combo > 1 ? `, x${hud.combo}` : ""}`}
      footer="Arrows, WASD, the mouse or a finger. The ship fires by itself. S spreads shots, R fires faster, O is a shield. Every fifth wave is a boss."
    >
      <div ref={wrap} className="relative grid h-full w-full place-items-center">
        <canvas ref={canvas} role="img" aria-label="Starfall" data-score={hud.score} className="cursor-crosshair touch-none rounded-lg outline outline-1 outline-[var(--border)]" style={{ width, height: (width * FH) / FW }} onPointerMove={point} onPointerDown={(e) => { point(e); e.currentTarget.setPointerCapture(e.pointerId); }} />
        {(!hud.ready || hud.over) && (
          <div className="absolute grid justify-items-center gap-2 text-center text-white">
            <div className="text-[26px] font-bold tracking-wide">{hud.over ? hud.score : "Starfall"}</div>
            {hud.over && <div className="text-[12px] opacity-80">You reached wave {hud.wave}</div>}
            <button className="os-btn" data-variant="primary" onClick={fresh}>{hud.over ? "Fly again" : "Launch"}</button>
          </div>
        )}
      </div>
    </Board>
  );
}
