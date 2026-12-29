/* A chess game as its list of moves ("e2e4", "a7a8q"): replaying it, adding to it, and PGN, the
   text format every other chess program reads. PURE. */
import { START, fromFen, make, moves, san, sq, type ChessMove, type Pos, type Result } from "./chess";

export const uci = (m: ChessMove) => sq(m.from) + sq(m.to) + (m.promo ? "nbrq"[m.promo - 2] : "");
export interface Ply { pos: Pos; san: string; last: ChessMove | null; /** Which piece stands where, so it can slide instead of reappear. */ ids: number[] }

/** Play a saved game through, or null if any move in it is not legal. */
export function replay(line: string[]): Ply[] | null {
  const pos = fromFen(START), out: Ply[] = [{ pos, san: "", last: null, ids: [...pos.b].map((v, i) => (v ? i + 1 : 0)) }];
  for (const u of line) {
    const at = out[out.length - 1], m = moves(at.pos).find((x) => uci(x) === u);
    if (!m) return null;
    const next = make(at.pos, m), ids = [...at.ids];
    ids[m.to] = ids[m.from]; ids[m.from] = 0;
    if (Math.abs(at.pos.b[m.from]) === 6 && Math.abs(m.to - m.from) === 2) { const k = m.to > m.from, r = k ? m.to + 1 : m.to - 2; ids[k ? m.to - 1 : m.to + 1] = ids[r]; ids[r] = 0; }
    out.push({ pos: next, san: san(at.pos, m), last: m, ids: ids.map((id, i) => (next.b[i] ? id : 0)) });
  }
  return out;
}

/** The game with one more move, or null when it may not be played here: a promotion chosen after
 *  Undo, say, whose pawn is no longer there. One illegal move in the list loses the whole game. */
export const addMove = (line: string[], pos: Pos, m: ChessMove): string[] | null => (moves(pos).some((x) => uci(x) === uci(m)) ? [...line, uci(m)] : null);

const SCORE = (end: Result, turn: 1 | -1) => (!end ? "*" : end !== "checkmate" ? "1/2-1/2" : turn === 1 ? "0-1" : "1-0");

export function toPgn(plies: Ply[], end: Result, names: { white: string; black: string; date: string }): string {
  const score = SCORE(end, plies[plies.length - 1].pos.turn), clean = (s: string) => s.replace(/[\\"\r\n]/g, " ");
  const tags = [["Event", "Casual game"], ["Site", "Web-AIOS"], ["Date", names.date], ["Round", "-"], ["White", names.white], ["Black", names.black], ["Result", score]];
  const words = [...plies.slice(1).flatMap((p, i) => (i % 2 ? [p.san] : [`${i / 2 + 1}.`, p.san])), score];
  // The format asks for lines under 80 characters.
  const lines = [""];
  for (const w of words) { const at = lines.length - 1; if (lines[at].length + w.length > 78) lines.push(w); else lines[at] += (lines[at] && " ") + w; }
  return `${tags.map(([k, v]) => `[${k} "${clean(v)}"]`).join("\n")}\n\n${lines.join("\n")}\n`;
}

const TAG = /\[\s*(\w+)\s+"((?:[^"\\]|\\.)*)"\s*\]/y;
const MAX_TEXT = 500_000, MAX_PLIES = 1200;
export type Loaded = { line: string[]; white: string; black: string } | { error: string };

/** The first game in a PGN file. Comments and side lines are skipped. */
export function fromPgn(text: string): Loaded {
  if (text.length > MAX_TEXT) return { error: "That file is too large. Open one game at a time." };
  const tags = new Map<string, string>(), words: string[] = [];
  let i = 0, deep = 0, over = false;
  const past = (ch: string) => { const at = text.indexOf(ch, i); i = at < 0 ? text.length : at + 1; };
  while (i < text.length && !over) {
    const c = text[i];
    if (c === "{") past("}");
    else if (c === ";" || (c === "%" && (i === 0 || text[i - 1] === "\n"))) past("\n");
    else if (c === "(") { deep++; i++; }
    else if (c === ")") { deep = Math.max(0, deep - 1); i++; }
    else if (c === "[" && !deep) {
      if (words.length) break; // The next game's tags.
      TAG.lastIndex = i;
      const tag = TAG.exec(text);
      if (tag) { tags.set(tag[1].toLowerCase(), tag[2].replace(/\\(.)/g, "$1").slice(0, 80)); i = TAG.lastIndex; } else past("\n");
    } else if (/\s/.test(c)) i++;
    else {
      const from = i; while (i < text.length && !/[\s{}();[\]]/.test(text[i])) i++;
      if (from === i) { i++; continue; }
      if (deep) continue;
      const w = text.slice(from, i).replace(/^\d+\.+/, "");
      if (/^(1-0|0-1|1\/2-1\/2|\*)$/.test(w)) over = true; else if (w && !/^(\d+|\.+|\$\d+|[!?]+|e\.p\.)$/.test(w)) words.push(w);
    }
  }
  if (tags.has("fen")) return { error: "That game starts from a set-up position, which this board cannot open." };
  if (!words.length) return { error: "No moves were found in that file." };
  if (words.length > MAX_PLIES) return { error: "That game is too long to open." };
  const line: string[] = [];
  let pos = fromFen(START);
  for (const w of words) {
    const m = readSan(pos, w);
    if (!m) return { error: `Move ${Math.floor(line.length / 2) + 1}${line.length % 2 ? " for Black" : ""} (${w.slice(0, 12)}) cannot be played, so the game was not opened.` };
    line.push(uci(m)); pos = make(pos, m);
  }
  return { line, white: tags.get("white") ?? "", black: tags.get("black") ?? "" };
}

/** One written move. More of the starting square than is needed is fine: programs differ. */
export function readSan(p: Pos, word: string): ChessMove | null {
  const w = word.replace(/[+#!?]+$/, ""), all = moves(p);
  if (/^[O0]-[O0](-[O0])?$/.test(w)) return all.find((m) => Math.abs(p.b[m.from]) === 6 && m.to - m.from === (w.length > 3 ? -2 : 2)) ?? null;
  const x = /^([KQRBN])?([a-h])?([1-8])?[x-]?([a-h][1-8])(?:=?([QRBN]))?$/.exec(w);
  if (!x) return null;
  const piece = x[1] ? " PNBRQK".indexOf(x[1]) : 1, promo = x[5] ? " PNBRQK".indexOf(x[5]) : undefined;
  const fit = all.filter((m) => sq(m.to) === x[4] && Math.abs(p.b[m.from]) === piece && m.promo === promo && (!x[2] || sq(m.from)[0] === x[2]) && (!x[3] || sq(m.from)[1] === x[3]));
  return fit.length === 1 ? fit[0] : null;
}

