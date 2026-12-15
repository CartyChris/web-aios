/* Falling blocks. PURE: every move returns a new game, or the same one if it does not fit.
   Pieces come from a shuffled bag of all seven, so a drought is never longer than 12. */
import { shuffle } from "./solitaire";

export const W = 10, H = 22, HIDDEN = 2;
export interface Piece { kind: number; rot: number; x: number; y: number }
export interface Blocks { well: number[]; now: Piece; bag: number[]; hold: number | null; held: boolean; score: number; lines: number; level: number; over: boolean; /** Rows cleared by the last landing, for the flash. */ cleared: number[]; rand: () => number }

/** Cells in a 4x4 (I), 2x2 (O) or 3x3 box, first rotation. Kinds: 1 I, 2 O, 3 T, 4 S, 5 Z, 6 J, 7 L. */
const BASE: Array<[number, Array<[number, number]>]> = [[0, []], [4, [[0, 1], [1, 1], [2, 1], [3, 1]]], [2, [[0, 0], [1, 0], [0, 1], [1, 1]]], [3, [[1, 0], [0, 1], [1, 1], [2, 1]]], [3, [[1, 0], [2, 0], [0, 1], [1, 1]]], [3, [[0, 0], [1, 0], [1, 1], [2, 1]]], [3, [[0, 0], [0, 1], [1, 1], [2, 1]]], [3, [[2, 0], [0, 1], [1, 1], [2, 1]]]];
const SHAPES = BASE.map(([n, c]) => { const r = [c]; for (let i = 0; i < 3; i++) r.push(r[i].map(([x, y]) => [n - 1 - y, x] as [number, number])); return r; });
/** Wall kicks (the standard rotation system), y pointing down, by the rotation being left. */
const KICK = [[[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]], [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]], [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]], [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]]];
const KICK_I = [[[0, 0], [-2, 0], [1, 0], [-2, 1], [1, -2]], [[0, 0], [-1, 0], [2, 0], [-1, -2], [2, 1]], [[0, 0], [2, 0], [-1, 0], [2, -1], [-1, 2]], [[0, 0], [1, 0], [-2, 0], [1, 2], [-2, -1]]];

export const cells = (p: Piece): Array<[number, number]> => SHAPES[p.kind][p.rot].map(([x, y]) => [x + p.x, y + p.y]);
export const shape = (kind: number) => SHAPES[kind][0];
export const fits = (well: readonly number[], p: Piece) => cells(p).every(([x, y]) => x >= 0 && x < W && y < H && (y < 0 || !well[y * W + x]));
const spawn = (kind: number): Piece => ({ kind, rot: 0, x: kind === 2 ? 4 : 3, y: kind === 1 ? 0 : HIDDEN - 2 });
const fill = (bag: number[], rand: () => number) => (bag.length > 5 ? bag : [...bag, ...shuffle([1, 2, 3, 4, 5, 6, 7], rand)]);

export function start(rand: () => number, level = 1): Blocks {
  const [first, ...bag] = fill([], rand);
  return { well: new Array(W * H).fill(0), now: spawn(first), bag: fill(bag, rand), hold: null, held: false, score: 0, lines: 0, level, over: false, cleared: [], rand };
}
const put = (g: Blocks, now: Piece): Blocks => (!g.over && fits(g.well, now) ? { ...g, now } : g);
export const shift = (g: Blocks, dx: number) => put(g, { ...g.now, x: g.now.x + dx });
export function rotate(g: Blocks, dir: 1 | -1 = 1): Blocks {
  if (g.over || g.now.kind === 2) return g;
  const rot = (g.now.rot + dir + 4) % 4, table = g.now.kind === 1 ? KICK_I : KICK;
  for (let i = 0; i < 5; i++) {
    const [kx, ky] = dir === 1 ? table[g.now.rot][i] : table[rot][i].map((v) => -v);
    const now = { ...g.now, rot, x: g.now.x + kx, y: g.now.y + ky };
    if (fits(g.well, now)) return { ...g, now };
  }
  return g;
}
export function ghost(g: Blocks): Piece { let p = g.now; while (fits(g.well, { ...p, y: p.y + 1 })) p = { ...p, y: p.y + 1 }; return p; }

function land(g: Blocks): Blocks {
  const well = [...g.well];
  for (const [x, y] of cells(g.now)) if (y >= 0) well[y * W + x] = g.now.kind;
  const cleared: number[] = [], rows: number[][] = [];
  for (let y = 0; y < H; y++) { const r = well.slice(y * W, y * W + W); if (r.every(Boolean)) cleared.push(y); else rows.push(r); }
  while (rows.length < H) rows.unshift(new Array(W).fill(0));
  const lines = g.lines + cleared.length, bag = [...g.bag], now = spawn(bag.shift()!), next = rows.flat();
  return {
    ...g, well: next, now, bag: fill(bag, g.rand), held: false, cleared, lines,
    score: g.score + [0, 100, 300, 500, 800][cleared.length] * g.level,
    level: Math.max(g.level, 1 + Math.floor(lines / 10)),
    over: !fits(next, now) || cells(g.now).every(([, y]) => y < HIDDEN),
  };
}
/** One row down, landing if there is nowhere to go. */
export function fall(g: Blocks, soft = false): Blocks {
  if (g.over) return g;
  const n = put(g, { ...g.now, y: g.now.y + 1 });
  return n === g ? land(g) : soft ? { ...n, score: n.score + 1 } : n;
}
export function drop(g: Blocks): Blocks { if (g.over) return g; const p = ghost(g); return land({ ...g, now: p, score: g.score + 2 * (p.y - g.now.y) }); }
export function hold(g: Blocks): Blocks {
  if (g.over || g.held) return g;
  const bag = [...g.bag], kind = g.hold ?? bag.shift()!, now = spawn(kind);
  return { ...g, now, hold: g.now.kind, held: true, bag: fill(bag, g.rand), over: !fits(g.well, now) };
}
/** Milliseconds a row takes. */
export const speed = (level: number) => Math.max(45, Math.round(1000 * Math.pow(0.8 - (Math.min(level, 20) - 1) * 0.007, Math.min(level, 20) - 1)));
