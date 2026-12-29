/* Klondike solitaire. PURE: the caller brings the randomness, every move returns a new game.
   Cards are 0..51: suit = card / 13 (spade, heart, diamond, club), rank = card % 13 (ace 0). */

export interface Column { cards: number[]; /** How many at the bottom are still face down. */ down: number }
export interface Solitaire { stock: number[]; waste: number[]; home: number[][]; cols: Column[]; draw: 1 | 3; moves: number; score: number }
/** "w" the waste, "f0".."f3" the foundations (one per suit), "c0".."c6" the columns. */
export type Pile = string;
export interface Move { from: Pile; to: Pile; count: number }

export const suitOf = (c: number) => Math.floor(c / 13);
export const rankOf = (c: number) => c % 13;
export const isRed = (c: number) => suitOf(c) === 1 || suitOf(c) === 2;
export const RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
export const SUITS = ["spades", "hearts", "diamonds", "clubs"];

export function shuffle<T>(list: readonly T[], rand: () => number): T[] {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

export function deal(rand: () => number, draw: 1 | 3 = 1): Solitaire {
  const deck = shuffle(Array.from({ length: 52 }, (_, i) => i), rand);
  const cols = Array.from({ length: 7 }, (_, i) => ({ cards: deck.splice(0, i + 1), down: i }));
  return { stock: deck, waste: [], home: [[], [], [], []], cols, draw, moves: 0, score: 0 };
}

const at = (p: Pile) => Number(p.slice(1));

/** The cards a move would lift, or null if they may not be lifted together. */
export function lift(g: Solitaire, from: Pile, count = 1): number[] | null {
  if (count < 1) return null;
  if (from === "w") return count === 1 && g.waste.length ? g.waste.slice(-1) : null;
  if (from[0] === "f") { const h = g.home[at(from)]; return count === 1 && h?.length ? h.slice(-1) : null; }
  const c = g.cols[at(from)];
  return c && c.cards.length - c.down >= count ? c.cards.slice(-count) : null;
}

export function canPlace(g: Solitaire, cards: readonly number[], to: Pile): boolean {
  const c = cards[0];
  if (to[0] === "f") return cards.length === 1 && at(to) === suitOf(c) && g.home[at(to)].length === rankOf(c);
  if (to[0] !== "c") return false;
  const col = g.cols[at(to)];
  if (!col) return false;
  const top = col.cards.at(-1);
  return top === undefined ? rankOf(c) === 12 : isRed(top) !== isRed(c) && rankOf(top) === rankOf(c) + 1;
}

export function play(g: Solitaire, m: Move): Solitaire | null {
  const cards = lift(g, m.from, m.count);
  if (!cards || m.from === m.to || !canPlace(g, cards, m.to)) return null;
  const n: Solitaire = { ...g, waste: [...g.waste], home: g.home.map((h) => [...h]), cols: g.cols.map((c) => ({ cards: [...c.cards], down: c.down })), moves: g.moves + 1 };
  let score = 0;
  if (m.from === "w") n.waste.pop();
  else if (m.from[0] === "f") { n.home[at(m.from)].pop(); score -= 15; }
  else {
    const c = n.cols[at(m.from)];
    c.cards.splice(-m.count);
    if (c.cards.length && c.down === c.cards.length) { c.down--; score += 5; }
  }
  if (m.to[0] === "f") { n.home[at(m.to)].push(cards[0]); score += 10; }
  else { n.cols[at(m.to)].cards.push(...cards); if (m.from === "w") score += 5; }
  n.score = Math.max(0, g.score + score);
  return n;
}

/** Turn cards over from the stock, or turn the waste back into it. */
export function turn(g: Solitaire): Solitaire | null {
  if (!g.stock.length) return g.waste.length ? { ...g, stock: [...g.waste].reverse(), waste: [], moves: g.moves + 1, score: Math.max(0, g.score - (g.draw === 1 ? 100 : 20)) } : null;
  const k = Math.min(g.draw, g.stock.length);
  return { ...g, stock: g.stock.slice(0, -k), waste: [...g.waste, ...g.stock.slice(-k).reverse()], moves: g.moves + 1 };
}

export const won = (g: Solitaire) => g.home.every((h) => h.length === 13);
/** Nothing hidden and nothing left to draw: the rest plays itself. */
export const finishable = (g: Solitaire) => !won(g) && !g.stock.length && !g.waste.length && g.cols.every((c) => c.down === 0);

/** The best place for these cards: home first, then a column (a filled one before an empty one). */
export function bestMove(g: Solitaire, from: Pile, count = 1): Move | null {
  const cards = lift(g, from, count);
  if (!cards) return null;
  const spots = [...(from[0] === "f" ? [] : [`f${suitOf(cards[0])}`]), ...g.cols.map((c, i) => [c.cards.length ? 0 : 1, `c${i}`] as const).sort((a, b) => a[0] - b[0]).map((x) => x[1])];
  // A king alone at the bottom of its column gains nothing by moving to another empty one.
  const idle = from[0] === "c" && g.cols[at(from)].cards.length === count;
  const to = spots.find((p) => p !== from && canPlace(g, cards, p) && !(idle && p[0] === "c" && !g.cols[at(p)].cards.length));
  return to ? { from, to, count } : null;
}

/** A move worth making: one that turns a card over, goes home, or uses the waste. */
export function hint(g: Solitaire): Move | "turn" | null {
  for (let i = 0; i < 7; i++) {
    const c = g.cols[i], up = c.cards.length - c.down;
    if (up && c.down) { const m = bestMove(g, `c${i}`, up); if (m) return m; }
  }
  for (const p of ["w", ...g.cols.map((_, i) => `c${i}`)]) { const m = bestMove(g, p); if (m?.to[0] === "f") return m; }
  const w = bestMove(g, "w");
  if (w) return w;
  for (let i = 0; i < 7; i++) { const c = g.cols[i], up = c.cards.length - c.down; if (up > 0 && !c.down) { const m = bestMove(g, `c${i}`, up); if (m) return m; } }
  return g.stock.length || g.waste.length ? "turn" : null;
}

/* ── Saving ───────────────────────────────────────────────────────────────── */

/** `scored`: this deal's win is in the table already. Undo after a win and the game finishes
 *  itself again, which must not count twice. */
export interface Table { g: Solitaire; past: Solitaire[]; scored: boolean }
/** Undo steps kept across a reload: about 300 bytes each. */
export const KEEP = 60;

/** A saved game, or null unless it holds each of the 52 cards once, each where it may lie. */
export function readGame(x: unknown): Solitaire | null {
  const g = x as Partial<Solitaire> | null, list = (v: unknown): v is number[] => Array.isArray(v) && v.every((c) => Number.isInteger(c) && c >= 0 && c < 52), whole = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;
  if (!g || typeof g !== "object" || !list(g.stock) || !list(g.waste) || !Array.isArray(g.home) || g.home.length !== 4 || !Array.isArray(g.cols) || g.cols.length !== 7) return null;
  if (!g.home.every((h, suit) => list(h) && h.every((c, i) => c === suit * 13 + i))) return null;
  if (!g.cols.every((c) => c && list(c.cards) && whole(c.down) && (c.cards.length ? c.down < c.cards.length : c.down === 0))) return null;
  const all = [...g.stock, ...g.waste, ...g.home.flat(), ...g.cols.flatMap((c) => c.cards)];
  if (all.length !== 52 || new Set(all).size !== 52 || !whole(g.moves) || !whole(g.score)) return null;
  return { stock: g.stock, waste: g.waste, home: g.home, cols: g.cols.map((c) => ({ cards: c.cards, down: c.down })), draw: g.draw === 3 ? 3 : 1, moves: g.moves, score: g.score };
}
export function readTable(x: unknown): Table | null {
  const t = (x ?? {}) as { g?: unknown; past?: unknown; scored?: unknown }, g = readGame(t.g);
  return g && { g, past: (Array.isArray(t.past) ? t.past : []).slice(-KEEP).map(readGame).filter((p) => p !== null), scored: t.scored === true };
}

/** The table after a move. `win` is true the first time this deal is won. */
export function advance(t: Table, next: Solitaire): { table: Table; win: boolean } {
  const done = won(next);
  return { table: { g: next, past: [...t.past.slice(-200), t.g], scored: t.scored || done }, win: done && !t.scored };
}
