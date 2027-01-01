"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import type { AppProps } from "@/kernel/types";
import { bus } from "@/kernel/bus";
import { LEVELS, toFen, make, moves, sq, key, inCheck, result, type ChessMove } from "@/lib/games/chess";
import { addMove, fromPgn, replay, toPgn } from "@/lib/games/chess-game";
import { download } from "@/lib/format";
import { Icon } from "@/shell/icons";
import { Board, sfx, useKeys, useSize } from "./_games";
import { cn } from "@/lib/cn";

/* Chess against the machine or a friend at the same screen. Rules and the opponent are in
   lib/games/chess.ts; the opponent runs in a worker. A game is its list of moves, which is
   what is saved, so it survives a reload and undo is just a shorter list. */

type Side = "w" | "b" | "two";
const useGame = create<{ line: string[]; side: Side; level: number; set: (p: Partial<{ line: string[]; side: Side; level: number }>) => void }>()(
  persist((set) => ({ line: [], side: "w", level: 1, set: (p) => set(p) }), {
    name: "webaios.chess.v1", storage: createJSONStorage(() => localStorage),
    merge: (raw, now) => {
      const p = (raw ?? {}) as Partial<typeof now>;
      return { ...now, side: p.side === "b" || p.side === "two" ? p.side : "w", level: LEVELS[p.level ?? -1] ? p.level! : 1, line: Array.isArray(p.line) && replay(p.line) ? p.line : [] };
    },
  }),
);

const NAMES = ["", "pawn", "knight", "bishop", "rook", "queen", "king"];
const BASE = "M11 39h23v-3.500H11zM14 35.500h17l-2-4.500H16z";
const PIECE = [
  "",
  "M22.500 9a5 5 0 0 0-3.200 8.800C16.500 19.200 15 22 15 24.500c0 2 .9 3.600 2.200 4.800C14 30.800 11.500 34 11.500 39h22c0-5-2.500-8.200-5.700-9.700 1.300-1.200 2.200-2.800 2.200-4.800 0-2.500-1.500-5.300-4.300-6.700A5 5 0 0 0 22.500 9z",
  "M21 9.500l-1.500-3-2 4C12 13 9 19 8.500 25.500c-.2 2 2.500 3.500 4.300 2.200l3.700-2.900c2.500.3 4.500-.5 6-2-.5 4.700-7.500 7-7.500 16.200h19c0-13 .5-27.500-13-29.500zM16 17.500a1.300 1.300 0 1 1 .1-2.600 1.300 1.300 0 0 1-.1 2.600z",
  `M22.500 5.500a2.700 2.700 0 0 0-1.700 4.800C17 13 13.500 17.500 13.500 22.500c0 3 1.400 5.300 3.300 6.500h11.400c1.900-1.200 3.300-3.500 3.300-6.500 0-5-3.500-9.500-7.300-12.200a2.700 2.700 0 0 0-1.700-4.800zM21.500 15h2v3h3v2h-3v4h-2v-4h-3v-2h3z${BASE}`,
  `M12 9v7.500l3.500 3V31h14V19.500l3.500-3V9h-4v3h-4V9h-5v3h-4V9z${BASE}`,
  `M8.500 13.500a2.300 2.300 0 1 1 2.600 2.200l4.400 8L16 12.600a2.300 2.300 0 1 1 2 0l3.300 10.600L21.800 11a2.300 2.300 0 1 1 1.400 0l.5 12.200L27 12.600a2.300 2.300 0 1 1 2 0l.5 11.100 4.400-8a2.300 2.300 0 1 1 1.400.5L31 31H14L9.500 15.800a2.300 2.300 0 0 1-1-2.300z${BASE}`,
  `M21.500 5h2v2.500H26v2h-2.500v3.200c1.500.6 2.500 2 2.500 3.800 0 .8-.3 1.700-.7 2.500 2-1.500 4.500-2 6.700-1.300 4.500 1.500 5 7 1.500 10.300L30 31H15l-3.500-3c-3.500-3.300-3-8.800 1.500-10.300 2.200-.7 4.700-.2 6.700 1.300-.4-.8-.7-1.700-.7-2.500 0-1.800 1-3.200 2.500-3.800V9.500H19v-2h2.500z${BASE}`,
];
function PieceArt({ v }: { v: number }) {
  return <svg viewBox="0 0 45 45" className="pointer-events-none h-full w-full" aria-hidden><path d={PIECE[Math.abs(v)]} fillRule="evenodd" fill={v > 0 ? "#f8fafc" : "#1b2431"} stroke={v > 0 ? "#1b2431" : "#dbe4f0"} strokeWidth={1.300} strokeLinejoin="round" /></svg>;
}

/** What one side has lost, as small pieces. */
function Taken({ b, c }: { b: Int8Array; c: 1 | -1 }) {
  const left = [...b].filter((v) => v * c > 0).map(Math.abs);
  const lost = [5, 4, 3, 2, 1].flatMap((v) => Array.from({ length: Math.max(0, [0, 8, 2, 2, 2, 1][v] - left.filter((x) => x === v).length) }, () => v * c));
  return <div className="flex h-5 flex-wrap items-center">{lost.map((v, i) => <span key={i} className="-mr-1.5 h-5 w-5"><PieceArt v={v} /></span>)}</div>;
}

export default function Chess({ win }: AppProps) {
  const { line, side, level, set } = useGame();
  const wrap = useRef<HTMLDivElement>(null), { w, h } = useSize(wrap);
  const plies = useMemo(() => replay(line)!, [line]);
  const { pos } = plies[plies.length - 1];
  /** The move being looked back at, or null for the game as it stands. */
  const [view, setView] = useState<number | null>(null);
  const at = view === null ? line.length : Math.min(view, line.length), { pos: shown, last, ids } = plies[at];
  const look = (n: number) => { setPick(null); setPromo(null); setTip(null); setView(n >= line.length ? null : Math.max(0, n)); };
  const [pick, setPick] = useState<number | null>(null);
  const [promo, setPromo] = useState<ChessMove[] | null>(null);
  const [flip, setFlip] = useState(false);
  const [tip, setTip] = useState<ChessMove | null>(null);
  const [busy, setBusy] = useState<"reply" | "hint" | null>(null);
  /** What came of opening a file, and the game it replaced. */
  const [note, setNote] = useState<{ text: string; back?: { line: string[]; side: Side } } | null>(null);
  const seen = useMemo(() => plies.map((p) => key(p.pos)), [plies]);
  const legal = useMemo(() => moves(pos), [pos]);
  const end = useMemo(() => result(pos, seen), [pos, seen]);
  const mine = side === "two" || (pos.turn === 1) === (side === "w");
  const black = side === "b" !== flip;

  const go = (m: ChessMove) => {
    const played = addMove(line, pos, m);
    if (!played) { setPromo(null); return; }
    const next = make(pos, m), took = pos.b[m.to] !== 0, over = result(next, [...seen, key(next)]);
    set({ line: played });
    setPick(null); setPromo(null); setTip(null);
    sfx(over === "checkmate" ? (side === "two" || mine ? "win" : "lose") : over ? "lose" : inCheck(next) ? "good" : took ? "boom" : "place");
    if (over === "checkmate" && mine) bus.emit("celebrate");
  };
  const choose = (from: number, to: number) => {
    const found = legal.filter((m) => m.from === from && m.to === to);
    if (found.length > 1) setPromo(found); else if (found[0]) go(found[0]);
    return found.length > 0;
  };
  const tap = (s: number) => {
    if (view !== null) { setView(null); return; }
    if (end || !mine || busy === "reply") return;
    if (pick !== null && pick !== s && choose(pick, s)) return;
    setPick(pos.b[s] * pos.turn > 0 && pick !== s ? s : null);
  };

  // One worker per window. An answer to a position that is no longer on the board is dropped.
  const worker = useRef<Worker | null>(null), asked = useRef(0), drop = useCallback(() => ++asked.current, []), act = useRef(go);
  useEffect(() => { act.current = go; });
  useEffect(() => {
    worker.current = new Worker(new URL("./_chess.worker.ts", import.meta.url), { type: "module" });
    return () => { worker.current?.terminate(); worker.current = null; };
  }, []);
  const ask = (kind: "reply" | "hint") => {
    const w = worker.current, id = drop();
    if (!w) return;
    const l = LEVELS[kind === "hint" ? 2 : level];
    setBusy(kind);
    const started = performance.now();
    w.onmessage = (e: MessageEvent<{ id: number; move: ChessMove | null }>) => {
      if (e.data.id !== asked.current) return;
      const m = e.data.move;
      // A beat before replying: an instant answer is hard to follow on the board.
      setTimeout(() => { if (id !== asked.current) return; setBusy(null); if (!m) return; if (kind === "hint") setTip(m); else act.current(m); }, kind === "reply" ? Math.max(0, 420 - (performance.now() - started)) : 0);
    };
    w.postMessage({ id, fen: toFen(pos), depth: l.depth, nodes: l.nodes, noise: l.noise, seen });
  };
  const asking = useRef(ask);
  useEffect(() => { asking.current = ask; });
  const fen = toFen(pos);
  useEffect(() => {
    if (mine || end) return;
    const t = setTimeout(() => asking.current("reply"), 0);
    return () => { clearTimeout(t); drop(); };
  }, [mine, end, fen, drop]);

  const reset = (p: Partial<{ side: Side; level: number }> = {}) => { drop(); setBusy(null); setPick(null); setPromo(null); setTip(null); setView(null); setNote(null); set({ line: [], ...p }); sfx("flip"); };
  const undo = () => { drop(); setBusy(null); setPick(null); setPromo(null); setTip(null); setView(null); set({ line: line.slice(0, side === "two" || !mine ? -1 : -2) }); sfx("flip"); };

  // PGN, the text format other chess programs read. A game opened from a file has no opponent, or
  // the machine would move in it at once; the game it replaced can be put back.
  const file = useRef<HTMLInputElement>(null);
  const savePgn = () => {
    const d = new Date(), date = `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, "0")}.${String(d.getDate()).padStart(2, "0")}`, foe = `Computer (${LEVELS[level].name})`;
    download("chess-game.pgn", toPgn(plies, end, { white: side === "b" ? foe : "White", black: side === "w" ? foe : "Black", date }), "application/x-chess-pgn");
  };
  const openPgn = async (f: File | undefined) => {
    if (!f) return;
    const r = f.size > 500_000 ? { error: "That file is too large. Open one game at a time." } : fromPgn(await f.text());
    if ("error" in r) { setNote({ text: r.error }); return; }
    const back = useGame.getState(), names = [r.white, r.black].filter((n) => n && n !== "?").join(" against ");
    reset({ side: "two" }); set({ line: r.line }); setView(0);
    setNote({ text: `Opened ${names || "a game"}, ${Math.ceil(r.line.length / 2)} moves. Step through it with the arrows.`, back: back.line.length ? { line: back.line, side: back.side } : undefined });
  };
  useKeys(win, (e) => { if (e.key === "ArrowLeft") { e.preventDefault(); look(at - 1); } else if (e.key === "ArrowRight") { e.preventDefault(); look(at + 1); } });

  // Dragging a piece: the element follows the pointer, and the square under it on release decides.
  const held = useRef<{ from: number; px: number; py: number; moved: boolean } | null>(null);
  const size = Math.floor(Math.min(w > 560 ? w - 190 : w, w > 560 ? h : h - 100) / 8) * 8, cell = size / 8;
  const xy = (s: number) => { const f = s & 7, r = s >> 3; return { x: (black ? 7 - f : f) * cell, y: (black ? 7 - r : r) * cell }; };
  const targets = pick === null ? [] : legal.filter((m) => m.from === pick).map((m) => m.to);
  const checked = inCheck(shown) ? shown.b.indexOf(6 * shown.turn) : -1;
  const label = view !== null ? `Looking back, ${at === 0 ? "the start" : `move ${Math.ceil(at / 2)}`}` : end ? { checkmate: `Checkmate, ${pos.turn === 1 ? "Black" : "White"} wins`, stalemate: "Stalemate, a draw", repetition: "Draw by repetition", fifty: "Draw, fifty moves", material: "Draw, not enough pieces" }[end] : busy === "reply" ? "Thinking" : `${pos.turn === 1 ? "White" : "Black"} to move${checked >= 0 ? ", check" : ""}`;
  const pieces = ids.map((id, s) => ({ id, s, v: shown.b[s] })).filter((p) => p.id).sort((a, b) => a.id - b.id);

  return (
    <Board
      title="Chess" status={label} onRestart={() => reset()}
      footer="Click or drag a piece. Left and right arrows look back through the game. Games are saved as you play."
      extra={<>
        <select className="os-input !w-auto !py-0.5 text-[11px]" value={side} aria-label="Who plays" onChange={(e) => reset({ side: e.target.value as Side })}><option value="w">Play White</option><option value="b">Play Black</option><option value="two">Two players</option></select>
        {side !== "two" && <select className="os-input !w-auto !py-0.5 text-[11px]" value={level} aria-label="Opponent" onChange={(e) => set({ level: Number(e.target.value) })}>{LEVELS.map((l, i) => <option key={l.id} value={i}>{l.name}</option>)}</select>}
        <button className="os-btn !py-1 text-[11px]" onClick={undo} disabled={!line.length || (side === "b" && line.length < 2)}>Undo</button>
        <button className="os-btn !py-1 text-[11px]" onClick={() => ask("hint")} disabled={!!end || !mine || !!busy}>{busy === "hint" ? "Looking" : "Hint"}</button>
        <button className="os-btn !py-1 text-[11px]" onClick={() => setFlip(!flip)} aria-pressed={flip}>Flip</button>
        <button className="os-btn !py-1 text-[11px]" onClick={() => file.current?.click()} title="Open a game saved as PGN">Open</button>
        <button className="os-btn !py-1 text-[11px]" onClick={savePgn} disabled={!line.length} title="Save this game as a PGN file">Save</button>
        <input ref={file} type="file" accept=".pgn,text/plain,application/x-chess-pgn" className="hidden" aria-label="Chess game to open" onChange={(e) => { void openPgn(e.target.files?.[0]); e.target.value = ""; }} />
      </>}
    >
      <div ref={wrap} className={cn("flex h-full w-full items-center justify-center gap-3", w <= 560 && "flex-col gap-1")}>
        {size > 0 && <>
          <div className="relative shrink-0 touch-none select-none overflow-hidden rounded-[6px] shadow-lg" style={{ width: size, height: size }} role="group" aria-label="Chess board" data-chess={line.length}>
            {Array.from({ length: 64 }, (_, s) => {
              const { x, y } = xy(s), dark = ((s >> 3) + (s & 7)) % 2 === 1, v = shown.b[s], on = targets.includes(s);
              const tint = s === checked ? "#e5484d" : last && (last.from === s || last.to === s) ? "var(--accent)" : tip && (tip.from === s || tip.to === s) ? "#f5c04a" : null;
              return (
                <button
                  key={s} className="absolute left-0 top-0 p-0 focus-visible:z-10" onClick={(e) => { if (e.detail === 0) tap(s); }}
                  aria-label={`${sq(s)}${v ? `, ${v > 0 ? "white" : "black"} ${NAMES[Math.abs(v)]}` : ""}${on ? ", can move here" : ""}`} aria-pressed={pick === s}
                  style={{ width: cell, height: cell, transform: `translate(${x}px, ${y}px)`, background: `color-mix(in srgb, ${pick === s ? "var(--accent) 65%" : tint ? `${tint} 45%` : "transparent 0%"}, ${dark ? "#6b8299" : "#dfe7ee"})` }}
                  onPointerDown={(e) => {
                    if (e.button) return;
                    const own = view === null && !end && mine && !busy && v * pos.turn > 0;
                    if (own && pick !== s) { setPick(s); sfx("tap"); } else tap(s);
                    if (own) { held.current = { from: s, px: e.clientX, py: e.clientY, moved: false }; e.currentTarget.setPointerCapture(e.pointerId); }
                  }}
                  onPointerMove={(e) => {
                    const d = held.current, art = d && e.currentTarget.parentElement?.querySelector<HTMLElement>(`[data-at="${d.from}"]`);
                    if (!d || !art) return;
                    const dx = e.clientX - d.px, dy = e.clientY - d.py;
                    if (!d.moved && Math.hypot(dx, dy) < 5) return;
                    d.moved = true; setPick(d.from);
                    const at = xy(d.from); art.style.transition = "none"; art.style.zIndex = "20"; art.style.transform = `translate(${at.x + dx}px, ${at.y + dy}px) scale(1.12)`;
                  }}
                  onPointerUp={(e) => {
                    const d = held.current; held.current = null;
                    const board = e.currentTarget.parentElement!, art = d && board.querySelector<HTMLElement>(`[data-at="${d.from}"]`);
                    if (!d?.moved || !art) return;
                    const at = xy(d.from); art.style.transition = ""; art.style.zIndex = ""; art.style.transform = `translate(${at.x}px, ${at.y}px)`;
                    const b = board.getBoundingClientRect(), f = Math.floor((e.clientX - b.left) / cell), r = Math.floor((e.clientY - b.top) / cell);
                    if (f >= 0 && f < 8 && r >= 0 && r < 8) choose(d.from, black ? (7 - r) * 8 + 7 - f : r * 8 + f);
                  }}
                >
                  {on && <span className="pointer-events-none absolute inset-0 z-10 grid place-items-center"><span className={v ? "h-[88%] w-[88%] rounded-full border-[4px] border-black/30" : "h-[28%] w-[28%] rounded-full bg-black/30"} /></span>}
                  {(black ? (s & 7) === 7 : (s & 7) === 0) && <span className="pointer-events-none absolute left-[3px] top-[1px] text-[9px] text-black/80">{8 - (s >> 3)}</span>}
                  {(black ? s < 8 : s > 55) && <span className="pointer-events-none absolute bottom-0 right-[3px] text-[9px] text-black/80">{sq(s)[0]}</span>}
                </button>
              );
            })}
            {pieces.map(({ id, s, v }) => { const { x, y } = xy(s); return <div key={id} data-at={s} className="chess-piece pointer-events-none absolute left-0 top-0 p-[3%]" style={{ width: cell, height: cell, transform: `translate(${x}px, ${y}px)` }}><PieceArt v={v} /></div>; })}
            {note && <div className="absolute inset-x-2 top-2 z-30 flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--panel-solid)] p-2 text-[11.5px] shadow-lg" role="status"><span className="min-w-[140px] flex-1">{note.text}</span>{note.back && <button className="os-btn min-h-[28px] !py-1 text-[11px]" onClick={() => { const b = note.back!; reset({ side: b.side }); set({ line: b.line }); }}>Put my game back</button>}<button className="os-btn min-h-[28px] min-w-[28px] !p-1" aria-label="Close" onClick={() => setNote(null)}><Icon name="close" size={11} /></button></div>}
            {promo && <div className="absolute inset-0 z-30 grid place-items-center bg-black/45"><div className="flex gap-1 rounded-lg bg-[var(--panel-solid)] p-2" role="group" aria-label="Promote to">{promo.map((m) => <button key={m.promo} className="os-btn !p-1" style={{ width: cell, height: cell }} aria-label={NAMES[m.promo!]} onClick={() => go(m)}><PieceArt v={m.promo! * pos.turn} /></button>)}</div></div>}
          </div>
          <div className={cn("flex min-h-0 flex-col gap-1", w > 560 ? "w-[170px]" : "w-full flex-row flex-wrap items-center justify-between")} style={w > 560 ? { height: size } : undefined}>
            <Taken b={shown.b} c={black ? 1 : -1} />
            <ol className={cn("min-h-0 flex-1 overflow-auto rounded-lg border border-[var(--border)] p-1.5 text-[11.5px] tabular-nums", w <= 560 && "max-h-8 flex gap-2 whitespace-nowrap")} aria-label="Moves">
              {line.length === 0 && <li className="text-[var(--muted)]">Moves appear here.</li>}
              {Array.from({ length: Math.ceil(line.length / 2) }, (_, i) => <li key={i} className="flex items-center gap-2"><span className="w-5 text-[var(--muted)]">{i + 1}.</span>{[i * 2 + 1, i * 2 + 2].map((n) => plies[n] && <button key={n} className={cn("min-h-[28px] min-w-12 rounded px-1 text-left hover:bg-[var(--hover)]", n === at && "bg-[var(--accent)]/16")} aria-current={n === at ? "step" : undefined} aria-label={`Move ${i + 1}, ${n % 2 ? "White" : "Black"}, ${plies[n].san}`} onClick={() => look(n)}>{plies[n].san}</button>)}</li>)}
            </ol>
            <Taken b={shown.b} c={black ? -1 : 1} />
            <div className={cn("flex items-center gap-1", w <= 560 && "w-full justify-center")} role="group" aria-label="Step through the game">
              <button className="os-btn min-h-[28px] flex-1 !px-1 !py-0 text-[11px]" onClick={() => look(0)} disabled={at === 0}>Start</button>
              <button className="os-btn min-h-[28px] min-w-[28px] !px-1 !py-0" onClick={() => look(at - 1)} disabled={at === 0} aria-label="One move back"><Icon name="chevronRight" size={12} style={{ transform: "rotate(180deg)" }} /></button>
              <button className="os-btn min-h-[28px] min-w-[28px] !px-1 !py-0" onClick={() => look(at + 1)} disabled={view === null} aria-label="One move forward"><Icon name="chevronRight" size={12} /></button>
              <button className="os-btn min-h-[28px] flex-1 !px-1 !py-0 text-[11px]" onClick={() => setView(null)} disabled={view === null}>Now</button>
            </div>
          </div>
        </>}
      </div>
    </Board>
  );
}
