/* Starfall: a small arcade shooter. PURE: step(game, input, seconds) changes the game it is
   given (it runs sixty times a second) and takes its randomness from the caller. The field is
   360 x 480 whatever the window is. */

export const FW = 360, FH = 480;
export type Kind = "rock" | "chaser" | "gunner" | "boss";
export interface Foe { kind: Kind; x: number; y: number; vx: number; vy: number; r: number; hp: number; max: number; t: number; hit: number }
export interface Shot { x: number; y: number; vx: number; vy: number; mine: boolean }
export interface Power { kind: "spread" | "shield" | "rapid"; x: number; y: number }
export interface Spark { x: number; y: number; vx: number; vy: number; life: number; hue: number }
export interface Starfall {
  x: number; y: number; lives: number; safe: number; shield: boolean; spread: number; rapid: number; cool: number;
  foes: Foe[]; shots: Shot[]; powers: Power[]; sparks: Spark[];
  score: number; combo: number; comboT: number; wave: number; left: number; nextIn: number; shake: number; over: boolean; rand: () => number;
}
export interface Input { /** -1..1, or a place to go for a finger or mouse. */ dx: number; dy: number; to?: { x: number; y: number } | null }

const STATS: Record<Kind, { r: number; hp: number; points: number }> = { rock: { r: 14, hp: 2, points: 10 }, chaser: { r: 11, hp: 1, points: 20 }, gunner: { r: 13, hp: 3, points: 40 }, boss: { r: 40, hp: 60, points: 500 } };

export const begin = (rand: () => number): Starfall => ({ x: FW / 2, y: FH - 60, lives: 3, safe: 2, shield: false, spread: 0, rapid: 0, cool: 0, foes: [], shots: [], powers: [], sparks: [], score: 0, combo: 1, comboT: 0, wave: 1, left: 8, nextIn: 1, shake: 0, over: false, rand });

function burst(g: Starfall, x: number, y: number, n: number, hue: number) {
  for (let i = 0; i < n && g.sparks.length < 240; i++) { const a = g.rand() * 6.283, v = 30 + g.rand() * 150; g.sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0.3 + g.rand() * 0.5, hue }); }
}
function arrive(g: Starfall) {
  const boss = g.wave % 5 === 0, pick = g.rand();
  const kind: Kind = boss ? "boss" : g.wave > 2 && pick < 0.25 ? "gunner" : g.wave > 1 && pick < 0.55 ? "chaser" : "rock";
  const s = STATS[kind], hp = kind === "boss" ? s.hp + g.wave * 6 : s.hp + Math.floor(g.wave / 6), v = 55 + g.wave * 6;
  g.foes.push({ kind, x: boss ? FW / 2 : 20 + g.rand() * (FW - 40), y: -s.r, vx: kind === "boss" ? 60 : (g.rand() - 0.5) * 50, vy: kind === "boss" ? 40 : kind === "gunner" ? v * 0.7 : v + g.rand() * 40, r: s.r, hp, max: hp, t: 0, hit: 0 });
}
function hurt(g: Starfall) {
  if (g.safe > 0) return;
  g.shake = 0.35;
  burst(g, g.x, g.y, 30, 190);
  g.combo = 1;
  if (g.shield) { g.shield = false; g.safe = 1; return; }
  g.lives--; g.safe = 2; g.spread = 0; g.rapid = 0;
  if (g.lives <= 0) g.over = true;
}

export function step(g: Starfall, input: Input, dt: number): void {
  if (g.over) return;
  // A long frame is cut into short ones, so nothing passes through anything.
  if (dt > 0.034) { const n = Math.min(8, Math.ceil(dt / 0.034)); for (let i = 0; i < n; i++) step(g, input, Math.min(dt, 0.27) / n); return; }
  const V = 270;
  let { dx, dy } = input;
  if (input.to) { const ex = input.to.x - g.x, ey = input.to.y - g.y, d = Math.hypot(ex, ey), k = d > 1 ? Math.min(1, d / (V * 2 * dt)) * 2 : 0; dx = d ? (ex / d) * k : 0; dy = d ? (ey / d) * k : 0; }
  else { const d = Math.hypot(dx, dy); if (d > 1) { dx /= d; dy /= d; } }
  g.x = Math.max(12, Math.min(FW - 12, g.x + dx * V * dt));
  g.y = Math.max(FH * 0.35, Math.min(FH - 16, g.y + dy * V * dt));
  for (const k of ["safe", "spread", "rapid", "cool", "comboT", "shake"] as const) g[k] = Math.max(0, g[k] - dt);
  if (!g.comboT) g.combo = 1;

  if (!g.cool) {
    g.cool = g.rapid ? 0.09 : 0.17;
    for (const vx of g.spread ? [-90, 0, 90] : [0]) g.shots.push({ x: g.x, y: g.y - 14, vx, vy: -520, mine: true });
  }

  if (g.left > 0) { g.nextIn -= dt; if (g.nextIn <= 0) { arrive(g); g.left = g.wave % 5 === 0 ? 0 : g.left - 1; g.nextIn = Math.max(0.28, 1 - g.wave * 0.05); } }
  else if (!g.foes.length) { g.wave++; g.left = 7 + g.wave; g.nextIn = 1.2; g.score += 50; }

  for (const f of g.foes) {
    f.t += dt; f.hit = Math.max(0, f.hit - dt);
    if (f.kind === "chaser") f.vx += Math.sign(g.x - f.x) * 130 * dt;
    if (f.kind === "boss" && f.y > 80) f.vy = 0;
    f.x += f.vx * dt; f.y += f.vy * dt;
    if ((f.x < f.r && f.vx < 0) || (f.x > FW - f.r && f.vx > 0)) f.vx *= -1;
    if (f.kind === "gunner" || f.kind === "boss") {
      const every = f.kind === "boss" ? 0.8 : 1.6;
      if (Math.floor(f.t / every) !== Math.floor((f.t - dt) / every)) {
        const a = Math.atan2(g.y - f.y, g.x - f.x);
        for (const o of f.kind === "boss" ? [-0.4, -0.2, 0, 0.2, 0.4] : [0]) g.shots.push({ x: f.x, y: f.y, vx: Math.cos(a + o) * 170, vy: Math.sin(a + o) * 170, mine: false });
      }
    }
    if (Math.hypot(f.x - g.x, f.y - g.y) < f.r + 8 && g.safe <= 0) { hurt(g); if (f.kind !== "boss") f.hp = 0; }
  }
  for (const s of g.shots) {
    s.x += s.vx * dt; s.y += s.vy * dt;
    if (!s.mine) { if (Math.hypot(s.x - g.x, s.y - g.y) < 9) { s.y = -99; hurt(g); } continue; }
    const f = g.foes.find((e) => e.hp > 0 && Math.hypot(e.x - s.x, e.y - s.y) < e.r + 5);
    if (!f) continue;
    s.y = -99; f.hp--; f.hit = 0.08;
    if (f.hp > 0) continue;
    g.score += STATS[f.kind].points * g.combo;
    g.combo = Math.min(8, g.combo + 1); g.comboT = 2;
    burst(g, f.x, f.y, f.kind === "boss" ? 90 : 14, f.kind === "rock" ? 30 : f.kind === "chaser" ? 320 : 265);
    if (f.kind === "boss") { g.shake = 0.5; g.lives = Math.min(5, g.lives + 1); }
    if (f.kind === "boss" || g.rand() < 0.09) g.powers.push({ kind: (["spread", "shield", "rapid"] as const)[Math.floor(g.rand() * 3)], x: f.x, y: f.y });
  }
  for (const p of g.powers) {
    p.y += 80 * dt;
    if (Math.hypot(p.x - g.x, p.y - g.y) < 22) { p.y = FH + 99; if (p.kind === "shield") g.shield = true; else g[p.kind] = 9; }
  }
  for (const s of g.sparks) { s.x += s.vx * dt; s.y += s.vy * dt; s.life -= dt; }
  g.foes = g.foes.filter((f) => f.hp > 0 && f.y < FH + f.r);
  g.shots = g.shots.filter((s) => s.y > -20 && s.y < FH + 20 && s.x > -20 && s.x < FW + 20);
  g.powers = g.powers.filter((p) => p.y < FH + 20);
  g.sparks = g.sparks.filter((s) => s.life > 0);
}
