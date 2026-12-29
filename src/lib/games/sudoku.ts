/* Sudoku: a solver, and puzzles with exactly one answer. PURE. 0 is an empty cell. */
import { shuffle } from "./solitaire";

const BITS = 0x3fe;
const box = (i: number) => Math.floor(i / 27) * 3 + Math.floor((i % 9) / 3);

/** Fill the grid; stops after `max` solutions. Always works on the cell with fewest choices. */
export function solve(grid: readonly number[], max = 1, order: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8, 9]): number[][] {
  const g = [...grid], row = new Int16Array(9), col = new Int16Array(9), bx = new Int16Array(9), out: number[][] = [];
  for (let i = 0; i < 81; i++) if (g[i]) {
    const b = 1 << g[i], r = Math.floor(i / 9);
    if ((row[r] | col[i % 9] | bx[box(i)]) & b) return [];
    row[r] |= b; col[i % 9] |= b; bx[box(i)] |= b;
  }
  const go = (): void => {
    let at = -1, free = 0, few = 10;
    for (let i = 0; i < 81 && few > 1; i++) {
      if (g[i]) continue;
      const f = BITS & ~(row[Math.floor(i / 9)] | col[i % 9] | bx[box(i)]);
      let n = 0;
      for (let x = f; x; x &= x - 1) n++;
      if (n < few) { few = n; at = i; free = f; }
    }
    if (at < 0) { out.push([...g]); return; }
    const r = Math.floor(at / 9), c = at % 9, k = box(at);
    for (const d of order) {
      const b = 1 << d;
      if (!(free & b)) continue;
      g[at] = d; row[r] |= b; col[c] |= b; bx[k] |= b;
      go();
      g[at] = 0; row[r] &= ~b; col[c] &= ~b; bx[k] &= ~b;
      if (out.length >= max) return;
    }
  };
  go();
  return out;
}

export const LEVELS = [{ id: "easy", name: "Easy", clues: 42 }, { id: "medium", name: "Medium", clues: 34 }, { id: "hard", name: "Hard", clues: 28 }] as const;

export function generate(rand: () => number, clues: number): { puzzle: number[]; answer: number[] } {
  const seed = new Array<number>(81).fill(0);
  shuffle([1, 2, 3, 4, 5, 6, 7, 8, 9], rand).forEach((d, i) => { seed[i] = d; });
  const answer = solve(seed, 1, shuffle([1, 2, 3, 4, 5, 6, 7, 8, 9], rand))[0], puzzle = [...answer];
  let left = 81;
  // Cells go in opposite pairs, as printed puzzles do; a pair that allows a second answer stays.
  for (const i of shuffle(Array.from({ length: 41 }, (_, k) => k), rand)) {
    if (left <= clues) break;
    const j = 80 - i, a = puzzle[i], b = puzzle[j];
    puzzle[i] = puzzle[j] = 0;
    if (solve(puzzle, 2).length === 1) left -= i === j ? 1 : 2;
    else { puzzle[i] = a; puzzle[j] = b; }
  }
  return { puzzle, answer };
}

/** Cells that break a rule right now. Says nothing about whether the rest is right. */
export function conflicts(g: readonly number[]): Set<number> {
  const bad = new Set<number>();
  for (let i = 0; i < 81; i++) for (let j = i + 1; j < 81; j++)
    if (g[i] && g[i] === g[j] && (Math.floor(i / 9) === Math.floor(j / 9) || i % 9 === j % 9 || box(i) === box(j))) { bad.add(i); bad.add(j); }
  return bad;
}
export const peers = (a: number, b: number) => Math.floor(a / 9) === Math.floor(b / 9) || a % 9 === b % 9 || box(a) === box(b);

export type KeyMove = { step: number } | { put: number } | "pencil" | "undo" | "pause" | null;
/** What a key does. While paused only P works: the clock is stopped, so solving on would be free. */
export function keyMove(key: string, paused: boolean): KeyMove {
  if (key === "p" || key === "P") return "pause";
  if (paused) return null;
  const step = { ArrowUp: -9, ArrowDown: 9, ArrowLeft: -1, ArrowRight: 1 }[key];
  if (step) return { step };
  if (/^[0-9]$/.test(key)) return { put: Number(key) };
  return key === "Backspace" || key === "Delete" ? { put: 0 } : key === "n" ? "pencil" : key === "u" ? "undo" : null;
}
