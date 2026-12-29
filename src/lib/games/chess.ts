/* Chess: the full rules and an opponent. PURE, so it runs the same in a worker and in a test.
   Squares are 0..63 from a8. Pieces are 1..6 (pawn knight bishop rook queen king), negative
   for black. The move generator is pinned by perft counts in tests/games.test.mjs. */

export interface Pos { b: Int8Array; turn: 1 | -1; /** Castling rights: 1 K, 2 Q, 4 k, 8 q. */ castle: number; ep: number; half: number; full: number }
export interface ChessMove { from: number; to: number; promo?: number }
export const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const LETTERS = " pnbrqk";

export function fromFen(fen: string): Pos {
  const [rows, t, c, ep, half, full] = fen.split(" "), b = new Int8Array(64);
  let i = 0;
  for (const ch of rows) { if (ch === "/") continue; const d = Number(ch); if (d) i += d; else { const v = LETTERS.indexOf(ch.toLowerCase()); b[i++] = ch === ch.toLowerCase() ? -v : v; } }
  return { b, turn: t === "b" ? -1 : 1, castle: [..."KQkq"].reduce((a, x, k) => a | (c?.includes(x) ? 1 << k : 0), 0), ep: ep && ep !== "-" ? parseSq(ep) : -1, half: Number(half) || 0, full: Number(full) || 1 };
}
export function toFen(p: Pos): string {
  const rows: string[] = [];
  for (let r = 0; r < 8; r++) {
    let s = "", gap = 0;
    for (let f = 0; f < 8; f++) { const v = p.b[r * 8 + f]; if (!v) { gap++; continue; } if (gap) { s += gap; gap = 0; } const l = LETTERS[Math.abs(v)]; s += v > 0 ? l.toUpperCase() : l; }
    rows.push(s + (gap || ""));
  }
  return `${rows.join("/")} ${p.turn === 1 ? "w" : "b"} ${[..."KQkq"].filter((_, k) => p.castle & (1 << k)).join("") || "-"} ${p.ep < 0 ? "-" : sq(p.ep)} ${p.half} ${p.full}`;
}
export const sq = (i: number) => "abcdefgh"[i & 7] + (8 - (i >> 3));
export const parseSq = (s: string) => "abcdefgh".indexOf(s[0]) + (8 - Number(s[1])) * 8;

const KNIGHT = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
const DIAG = [[1, 1], [1, -1], [-1, 1], [-1, -1]], LINE = [[1, 0], [-1, 0], [0, 1], [0, -1]], ALL = [...DIAG, ...LINE];
const jumps = (d: number[][]) => Array.from({ length: 64 }, (_, i) => d.map(([r, f]) => [(i >> 3) + r, (i & 7) + f]).filter(([r, f]) => r >= 0 && r < 8 && f >= 0 && f < 8).map(([r, f]) => r * 8 + f));
const rays = (d: number[][]) => Array.from({ length: 64 }, (_, i) => d.map(([dr, df]) => { const out: number[] = []; for (let r = (i >> 3) + dr, f = (i & 7) + df; r >= 0 && r < 8 && f >= 0 && f < 8; r += dr, f += df) out.push(r * 8 + f); return out; }).filter((x) => x.length));
const N_TO = jumps(KNIGHT), K_TO = jumps(ALL), B_RAY = rays(DIAG), R_RAY = rays(LINE);

export function attacked(b: Int8Array, s: number, by: 1 | -1): boolean {
  for (const t of N_TO[s]) if (b[t] === 2 * by) return true;
  for (const t of K_TO[s]) if (b[t] === 6 * by) return true;
  for (const ray of B_RAY[s]) for (const t of ray) { const v = b[t] * by; if (v === 3 || v === 5) return true; if (b[t]) break; }
  for (const ray of R_RAY[s]) for (const t of ray) { const v = b[t] * by; if (v === 4 || v === 5) return true; if (b[t]) break; }
  // A pawn attacks towards its own far side: white pawns sit below the square they hit.
  const r = (s >> 3) + by, f = s & 7;
  return r >= 0 && r < 8 && ((f > 0 && b[r * 8 + f - 1] === by) || (f < 7 && b[r * 8 + f + 1] === by));
}
export const inCheck = (p: Pos, side: 1 | -1 = p.turn) => attacked(p.b, p.b.indexOf(6 * side), -side as 1 | -1);

const RIGHTS: Record<number, number> = { 0: 8, 4: 12, 7: 4, 56: 2, 60: 3, 63: 1 };
export function make(p: Pos, m: ChessMove): Pos {
  const b = p.b.slice(), v = b[m.from], pawn = Math.abs(v) === 1, took = b[m.to] !== 0;
  b[m.to] = m.promo ? m.promo * p.turn : v;
  b[m.from] = 0;
  if (pawn && m.to === p.ep) b[m.to + 8 * p.turn] = 0;
  if (Math.abs(v) === 6 && Math.abs(m.to - m.from) === 2) { const k = m.to > m.from; b[k ? m.to + 1 : m.to - 2] = 0; b[k ? m.to - 1 : m.to + 1] = 4 * p.turn; }
  return {
    b, turn: -p.turn as 1 | -1, castle: p.castle & ~((RIGHTS[m.from] ?? 0) | (RIGHTS[m.to] ?? 0)),
    ep: pawn && Math.abs(m.to - m.from) === 16 ? (m.to + m.from) / 2 : -1,
    half: pawn || took ? 0 : p.half + 1, full: p.full + (p.turn === -1 ? 1 : 0),
  };
}

function pseudo(p: Pos, loud: boolean): ChessMove[] {
  const { b, turn } = p, out: ChessMove[] = [];
  const add = (from: number, to: number) => { if (b[to] * turn <= 0 && (!loud || b[to])) out.push({ from, to }); };
  for (let i = 0; i < 64; i++) {
    const v = b[i] * turn;
    if (v <= 0) continue;
    if (v === 1) {
      const r = i >> 3, f = i & 7, one = i - 8 * turn, last = turn === 1 ? r === 1 : r === 6;
      const push = (to: number) => { if (last) for (const promo of [5, 2, 4, 3]) out.push({ from: i, to, promo }); else out.push({ from: i, to }); };
      if (!b[one] && (!loud || last)) { push(one); if (!loud && r === (turn === 1 ? 6 : 1) && !b[one - 8 * turn]) push(one - 8 * turn); }
      for (const df of [-1, 1]) if (f + df >= 0 && f + df < 8) { const to = one + df; if (b[to] * turn < 0 || to === p.ep) push(to); }
    } else if (v === 2) for (const t of N_TO[i]) add(i, t);
    else if (v === 6) {
      for (const t of K_TO[i]) add(i, t);
      if (!loud) {
        const bits = turn === 1 ? p.castle & 3 : p.castle >> 2, foe = -turn as 1 | -1;
        if (bits && !attacked(b, i, foe)) {
          if (bits & 1 && !b[i + 1] && !b[i + 2] && !attacked(b, i + 1, foe)) out.push({ from: i, to: i + 2 });
          if (bits & 2 && !b[i - 1] && !b[i - 2] && !b[i - 3] && !attacked(b, i - 1, foe)) out.push({ from: i, to: i - 2 });
        }
      }
    } else for (const set of v === 3 ? [B_RAY] : v === 4 ? [R_RAY] : [B_RAY, R_RAY]) for (const ray of set[i]) for (const t of ray) { add(i, t); if (b[t]) break; }
  }
  return out;
}
export const moves = (p: Pos): ChessMove[] => pseudo(p, false).filter((m) => !inCheck(make(p, m), p.turn));
export function perft(p: Pos, depth: number): number {
  if (!depth) return 1;
  let n = 0;
  for (const m of moves(p)) n += depth === 1 ? 1 : perft(make(p, m), depth - 1);
  return n;
}

/** The same position for the repetition rule: board, side, rights, and en passant only where a
 *  pawn can really take. After 1.e4 no pawn can, so that position is the same one it is later. */
export const key = (p: Pos) => {
  const takes = p.ep >= 0 && moves(p).some((m) => m.to === p.ep && Math.abs(p.b[m.from]) === 1);
  return toFen(takes ? p : { ...p, ep: -1 }).split(" ").slice(0, 4).join(" ");
};
export type Result = "checkmate" | "stalemate" | "repetition" | "fifty" | "material" | null;
export function result(p: Pos, seen: readonly string[] = []): Result {
  if (!moves(p).length) return inCheck(p) ? "checkmate" : "stalemate";
  if (p.half >= 100) return "fifty";
  const k = key(p);
  if (seen.filter((x) => x === k).length >= 3) return "repetition";
  const rest = [...p.b].map(Math.abs).filter((v) => v && v !== 6);
  return rest.length === 0 || (rest.length === 1 && (rest[0] === 2 || rest[0] === 3)) ? "material" : null;
}

export function san(p: Pos, m: ChessMove): string {
  const v = Math.abs(p.b[m.from]), n = make(p, m);
  const end = inCheck(n) ? (moves(n).length ? "+" : "#") : "";
  if (v === 6 && Math.abs(m.to - m.from) === 2) return (m.to > m.from ? "O-O" : "O-O-O") + end;
  const took = p.b[m.to] !== 0 || (v === 1 && m.to === p.ep);
  if (v === 1) return (took ? `${sq(m.from)[0]}x` : "") + sq(m.to) + (m.promo ? `=${LETTERS[m.promo].toUpperCase()}` : "") + end;
  const twins = moves(p).filter((x) => x.to === m.to && x.from !== m.from && p.b[x.from] === p.b[m.from]);
  const own = sq(m.from), which = !twins.length ? "" : !twins.some((x) => sq(x.from)[0] === own[0]) ? own[0] : !twins.some((x) => sq(x.from)[1] === own[1]) ? own[1] : own;
  return LETTERS[v].toUpperCase() + which + (took ? "x" : "") + sq(m.to) + end;
}

/* ── The opponent ─────────────────────────────────────────────────────────── */

const VALUE = [0, 100, 320, 330, 500, 900, 0];
/** Where each piece likes to stand, for white: the centre for most, the corner for a king. */
const PLACE = Array.from({ length: 7 }, (_, v) => Array.from({ length: 64 }, (_, i) => {
  const r = i >> 3, f = i & 7, mid = 7 - Math.abs(2 * f - 7) / 2 - Math.abs(2 * r - 7) / 2, up = 6 - r;
  return v === 1 ? (r === 0 || r === 7 ? 0 : up * up * 2 + (f > 2 && f < 5 ? 8 + up * 4 : 0) - (f > 2 && f < 5 && up === 0 ? 14 : 0))
    : v === 2 ? mid * 9 - 38 : v === 3 ? mid * 5 - 18 - (r === 7 ? 8 : 0) : v === 4 ? (r === 1 ? 14 : 0) + (f > 2 && f < 5 ? 5 : 0) : v === 5 ? mid * 2 - 6 - (r === 7 ? 2 : 0) : v === 6 ? (r === 7 ? (f > 5 || f < 2 ? 28 : f === 2 ? 14 : 0) : -22 * Math.min(3, 7 - r)) : 0;
}));
export function evaluate(p: Pos): number {
  let s = 0, heavy = 0;
  for (let i = 0; i < 64; i++) { const v = p.b[i]; if (!v) continue; const a = Math.abs(v); if (a > 1 && a < 6) heavy += VALUE[a]; if (a !== 6) s += v > 0 ? VALUE[a] + PLACE[a][i] : -VALUE[a] - PLACE[a][i ^ 56]; }
  const mid = (i: number) => 7 - Math.abs(2 * (i & 7) - 7) / 2 - Math.abs(2 * (i >> 3) - 7) / 2, w = p.b.indexOf(6), k = p.b.indexOf(-6);
  // With few pieces left a king should walk to the middle instead of hiding.
  s += heavy > 2600 ? PLACE[6][w] - PLACE[6][k ^ 56] : (mid(w) - mid(k)) * 10;
  return s * p.turn;
}

const MATE = 100_000;
/** The best move found within a budget of positions. A budget, not a clock, so it is pure. */
export function think(p: Pos, opts: { depth: number; nodes: number; seen?: readonly string[]; noise?: number; rand?: () => number }): { move: ChessMove | null; score: number; depth: number; nodes: number } {
  let nodes = 0;
  const OUT = {};
  const gain = (q: Pos, m: ChessMove) => (q.b[m.to] ? VALUE[Math.abs(q.b[m.to])] * 10 - VALUE[Math.abs(q.b[m.from])] + 10_000 : 0) + (m.promo ? VALUE[m.promo] : 0);
  const sorted = (q: Pos, list: ChessMove[]) => list.map((m) => [gain(q, m), m] as const).sort((a, b) => b[0] - a[0]).map((x) => x[1]);
  const quiet = (q: Pos, a: number, b: number, left: number): number => {
    if (++nodes > opts.nodes) throw OUT;
    const still = evaluate(q);
    if (still >= b || !left) return still;
    a = Math.max(a, still);
    for (const m of sorted(q, pseudo(q, true))) {
      const n = make(q, m);
      if (inCheck(n, q.turn)) continue;
      a = Math.max(a, -quiet(n, -b, -a, left - 1));
      if (a >= b) break;
    }
    return a;
  };
  const search = (q: Pos, d: number, a: number, b: number, ply: number): number => {
    if (q.half >= 100) return 0;
    const check = inCheck(q);
    if (d <= 0 && !check) return quiet(q, a, b, 8);
    if (++nodes > opts.nodes) throw OUT;
    let any = false;
    for (const m of sorted(q, pseudo(q, false))) {
      const n = make(q, m);
      if (inCheck(n, q.turn)) continue;
      any = true;
      a = Math.max(a, -search(n, check && ply < 12 ? d : d - 1, -b, -a, ply + 1));
      if (a >= b) return a;
    }
    return any ? a : check ? -MATE + ply : 0;
  };
  let root = sorted(p, moves(p)), best = { move: root[0] ?? null, score: 0, depth: 0 };
  try {
    for (let d = 1; d <= opts.depth && root.length; d++) {
      const scored: Array<[number, ChessMove]> = [];
      let a = -MATE * 2;
      for (const m of root) {
        const n = make(p, m), noise = opts.noise ? ((opts.rand ?? (() => 0.5))() - 0.5) * opts.noise : 0;
        const k = key(n), again = (opts.seen ?? []).filter((x) => x === k).length;
        // Noise needs every score exact, so a weak opponent searches with an open window.
        const s = (again >= 2 ? 0 : -search(n, d - 1, -MATE * 2, opts.noise ? MATE * 2 : -a, 1)) + noise;
        scored.push([s, m]);
        a = Math.max(a, s);
      }
      scored.sort((x, y) => y[0] - x[0]);
      root = scored.map((x) => x[1]);
      best = { move: root[0], score: scored[0][0], depth: d };
      if (Math.abs(best.score) > MATE - 100) break;
    }
  } catch (e) { if (e !== OUT) throw e; }
  return { ...best, nodes };
}

export const LEVELS = [
  { id: "easy", name: "Easy", depth: 1, nodes: 20_000, noise: 160 },
  { id: "medium", name: "Medium", depth: 2, nodes: 120_000, noise: 40 },
  { id: "hard", name: "Hard", depth: 4, nodes: 500_000, noise: 0 },
  { id: "expert", name: "Expert", depth: 7, nodes: 2_000_000, noise: 0 },
] as const;
