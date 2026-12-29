"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import type { AppProps } from "@/kernel/types";
import { bus } from "@/kernel/bus";
import { deal, play, turn, hint, bestMove, won, finishable, isRed, rankOf, suitOf, RANKS, SUITS, KEEP, advance, readTable, type Solitaire as Game, type Table, type Move, type Pile } from "@/lib/games/solitaire";
import { Board, sfx, useKeys, useScores, useSize } from "./_games";
import { cn } from "@/lib/cn";

/* Klondike. The rules are in lib/games/solitaire.ts. Every card is one element that stays
   mounted for the whole game and is placed by a transform, so a move is a glide, not a jump. */

const PIP = [
  "M12 2C9 7 3 9.5 3 14.2a4.3 4.3 0 0 0 7.6 2.8c-.2 2-1 3.6-2.6 5h8c-1.6-1.4-2.4-3-2.6-5a4.3 4.3 0 0 0 7.6-2.8C21 9.5 15 7 12 2Z",
  "M12 21.5C6 16.4 2.5 13 2.5 8.6A5 5 0 0 1 12 6.3a5 5 0 0 1 9.5 2.3c0 4.4-3.5 7.8-9.5 12.9Z",
  "M12 2l7.5 10L12 22 4.5 12Z",
  "M12 2a4.6 4.6 0 0 0-3.9 7A4.6 4.6 0 1 0 10.700 16.600c-.2 2.200-1 3.900-2.700 5.400h8c-1.700-1.500-2.500-3.200-2.700-5.400A4.600 4.600 0 1 0 15.900 9 4.600 4.600 0 0 0 12 2Z",
];
const Pip = ({ suit, size, className }: { suit: number; size: number; className?: string }) => <svg viewBox="0 0 24 24" width={size} height={size} className={className} fill="currentColor" aria-hidden><path d={PIP[suit]} /></svg>;
const cardName = (c: number) => `${{ 0: "Ace", 10: "Jack", 11: "Queen", 12: "King" }[rankOf(c)] ?? RANKS[rankOf(c)]} of ${SUITS[suitOf(c)]}`;

/** The deal in progress, with its undo steps, so a reload or a closed window does not end it. */
const useTable = create<{ table: Table | null }>()(
  persist((): { table: Table | null } => ({ table: null }), {
    name: "webaios.solitaire.v1", storage: createJSONStorage(() => localStorage),
    partialize: ({ table }) => ({ table: table && { ...table, past: table.past.slice(-KEEP) } }),
    merge: (raw, now) => ({ ...now, table: readTable((raw as { table?: unknown } | undefined)?.table) }),
  }),
);
/** Full storage throws after the state has changed: the game goes on, unsaved. */
const put = (table: Table) => { try { useTable.setState({ table }); } catch { /* not saved */ } };

interface Spot { x: number; y: number; z: number; up: boolean; pile: Pile; /** This card and the ones on top of it. */ count: number }

export default function Solitaire({ win }: AppProps) {
  const wrap = useRef<HTMLDivElement>(null);
  const { w, h } = useSize(wrap);
  const [first] = useState<Table>(() => ({ g: deal(Math.random), past: [], scored: false }));
  const table = useTable((s) => s.table) ?? first, { g, past } = table, draw = g.draw;
  const [glow, setGlow] = useState<number[]>([]);
  const submit = useScores((s) => s.submit), best = useScores((s) => s.best.solitaire ?? 0), scores = useScores((s) => s.tables?.solitaire);
  const done = won(g);

  const commit = useCallback((n: Game | null, sound = "place") => {
    if (!n) { sfx("bad"); return false; }
    const step = advance(table, n);
    put(step.table);
    setGlow([]);
    sfx(sound);
    if (step.win) submit("solitaire", n.score + Math.max(0, 700 - n.moves * 2));
    if (won(n)) { sfx("win"); bus.emit("celebrate"); }
    return true;
  }, [table, submit]);

  const fresh = (d: 1 | 3 = draw) => { put({ g: deal(Math.random, d), past: [], scored: false }); setGlow([]); sfx("flip"); };
  const undo = () => { const last = past.at(-1); if (last) { put({ ...table, g: last, past: past.slice(0, -1) }); sfx("flip"); } };
  const flip = () => commit(turn(g), "flip");
  const show = () => {
    const m = hint(g);
    if (!m) return;
    const from = m === "turn" ? g.stock.slice(-1) : m.from === "w" ? g.waste.slice(-1) : m.from[0] === "c" ? g.cols[Number(m.from[1])].cards.slice(-m.count) : [];
    setGlow(from);
  };

  // When nothing is hidden any more the rest plays itself, one card at a time.
  useEffect(() => {
    if (!finishable(g)) return;
    const t = setTimeout(() => {
      for (let i = 0; i < 7; i++) { const m = bestMove(g, `c${i}`); if (m?.to[0] === "f") { commit(play(g, m), "tap"); return; } }
    }, 90);
    return () => clearTimeout(t);
  }, [g, commit]);

  useKeys(win, (e) => {
    if (e.key === " ") { e.preventDefault(); flip(); } else if (e.key === "u") undo(); else if (e.key === "h") show();
  });

  // Where everything goes: seven columns across, and cards no taller than the window allows.
  const cw = Math.max(34, Math.min(104, (w - 8) / 7.9, (h - 10) / 4.6)), ch = cw * 1.42, gap = Math.max(4, Math.min(22, (w - cw * 7) / 8)), left = (w - cw * 7 - gap * 6) / 2;
  const colX = useCallback((i: number) => left + i * (cw + gap), [left, cw, gap]), top = ch + Math.max(14, gap);
  const { spots, piles } = useMemo(() => {
    const spots: Record<number, Spot> = {}, piles: Record<Pile, { x: number; y: number }> = { w: { x: colX(1), y: 0 } };
    g.stock.forEach((c, i) => { spots[c] = { x: colX(0), y: 0, z: i, up: false, pile: "s", count: 1 }; });
    const fan = g.waste.length > 2 ? 3 : g.waste.length;
    g.waste.forEach((c, i) => { const k = g.draw === 3 ? Math.max(0, i - (g.waste.length - fan)) : 0; spots[c] = { x: colX(1) + k * cw * 0.26, y: 0, z: i, up: true, pile: "w", count: 1 }; });
    g.home.forEach((cards, f) => { piles[`f${f}`] = { x: colX(3 + f), y: 0 }; cards.forEach((c, i) => { spots[c] = { x: colX(3 + f), y: 0, z: i, up: true, pile: `f${f}`, count: 1 }; }); });
    g.cols.forEach((col, i) => {
      const room = h - top - ch - 6, want = col.down * ch * 0.14 + Math.max(0, col.cards.length - col.down - 1) * ch * 0.3, k = want > room && want ? Math.max(0.3, room / want) : 1;
      let y = top;
      piles[`c${i}`] = { x: colX(i), y: top };
      col.cards.forEach((c, j) => { const up = j >= col.down; spots[c] = { x: colX(i), y, z: j, up, pile: `c${i}`, count: col.cards.length - j }; piles[`c${i}`] = { x: colX(i), y }; y += (up ? ch * 0.3 : ch * 0.14) * k; });
    });
    return { spots, piles };
  }, [g, colX, cw, ch, top, h]);

  /* Dragging moves elements directly; React hears about it once, when the cards land. */
  const held = useRef<{ cards: number[]; from: Pile; px: number; py: number; moved: boolean } | null>(null);
  const el = (c: number) => wrap.current?.querySelector<HTMLElement>(`[data-card="${c}"]`);
  const down = (e: React.PointerEvent, c: number) => {
    const s = spots[c];
    if (!s.up || e.button !== 0 || (s.pile === "w" && g.waste.at(-1) !== c) || (s.pile[0] === "f" && g.home[Number(s.pile[1])].at(-1) !== c)) return;
    const cards = s.pile[0] === "c" ? g.cols[Number(s.pile[1])].cards.slice(-s.count) : [c];
    held.current = { cards, from: s.pile, px: e.clientX, py: e.clientY, moved: false };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const drag = (e: React.PointerEvent) => {
    const d = held.current;
    if (!d) return;
    const dx = e.clientX - d.px, dy = e.clientY - d.py;
    if (!d.moved && Math.hypot(dx, dy) < 5) return;
    d.moved = true;
    d.cards.forEach((c, i) => { const n = el(c); if (n) { n.style.transition = "none"; n.style.zIndex = String(500 + i); n.style.transform = `translate(${spots[c].x + dx}px, ${spots[c].y + dy}px) scale(1.04)`; } });
  };
  const release = (e: React.PointerEvent) => {
    const d = held.current;
    held.current = null;
    if (!d) return;
    const c = d.cards[0], count = d.cards.length;
    d.cards.forEach((x) => { const n = el(x); if (n) { n.style.transition = ""; n.style.zIndex = String(spots[x].z + 10); n.style.transform = `translate(${spots[x].x}px, ${spots[x].y}px)`; } });
    if (!d.moved) { const m = bestMove(g, d.from, count); if (m) commit(play(g, m)); else sfx("tap"); return; }
    const x = spots[c].x + e.clientX - d.px, y = spots[c].y + e.clientY - d.py;
    // The pile most covered by the card wins, if the rules allow it there.
    const near = Object.entries(piles).filter(([p]) => p !== d.from && p !== "w").map(([p, at]) => [Math.hypot(at.x - x, (at.y - y) * 0.7), p] as const).filter(([far]) => far < cw * 1.25).sort((a, b) => a[0] - b[0]);
    const hit = near.map(([, to]) => play(g, { from: d.from, to, count } as Move)).find(Boolean);
    if (near.length) commit(hit ?? null);
  };

  const slot = "absolute left-0 top-0 grid place-items-center rounded-[8%/6%] border border-dashed border-[var(--border)] text-[var(--muted)]";
  return (
    <Board
      title="Solitaire" score={g.score} best={best} table={scores} newLabel="Deal" onRestart={() => fresh()}
      status={done ? "You won" : undefined}
      footer="Click a card to send it where it fits, or drag it. Space turns cards over, U undoes, H hints. Saved as you play."
      extra={<>
        <button className="os-btn !py-1 text-[11px]" onClick={() => fresh(draw === 1 ? 3 : 1)} title="Deals a new game">Draw {draw}</button>
        <button className="os-btn !py-1 text-[11px]" onClick={undo} disabled={!past.length}>Undo</button>
        <button className="os-btn !py-1 text-[11px]" onClick={show} disabled={done}>Hint</button>
      </>}
    >
      <div ref={wrap} className="relative h-full w-full touch-none select-none" data-solitaire data-moves={g.moves}>
        {w > 0 && <>
          <button className={slot} style={{ width: cw, height: ch, transform: `translate(${colX(0)}px, 0)` }} onClick={flip} aria-label={g.stock.length ? `Stock, ${g.stock.length} cards. Turn over` : "Stock empty. Turn the waste back over"}>
            <svg viewBox="0 0 24 24" width={cw * 0.4} fill="none" stroke="currentColor" strokeWidth={2} aria-hidden><path d="M19 12a7 7 0 1 1-2-4.900M19 4v4h-4" /></svg>
          </button>
          {g.home.map((_, f) => <div key={f} role="img" aria-label={`${SUITS[f]} foundation`} className={slot} style={{ width: cw, height: ch, transform: `translate(${colX(3 + f)}px, 0)` }}><Pip suit={f} size={cw * 0.42} className="opacity-40" /></div>)}
          {g.cols.map((c, i) => <div key={i} role="img" aria-label={c.cards.length ? `Column ${i + 1}` : `Column ${i + 1}, empty`} className={slot} style={{ width: cw, height: ch, transform: `translate(${colX(i)}px, ${top}px)` }} />)}
          {Array.from({ length: 52 }, (_, c) => {
            const s = spots[c], red = isRed(c);
            const style = { width: cw, height: ch, transform: `translate(${s.x}px, ${s.y}px)`, zIndex: s.z + 10, fontSize: cw * 0.26 };
            return (
              <button
                key={c} data-card={c} tabIndex={s.up ? 0 : -1} aria-hidden={!s.up}
                aria-label={s.up ? `${cardName(c)}, ${s.pile === "w" ? "waste" : s.pile[0] === "f" ? "foundation" : `column ${Number(s.pile[1]) + 1}`}` : undefined}
                className={cn("solitaire-card absolute left-0 top-0 rounded-[8%/6%] p-0 text-left font-semibold shadow-[0_1px_3px_rgba(0,0,0,.45)]", s.pile === "s" && "pointer-events-none", glow.includes(c) && "outline outline-[3px] outline-[var(--accent)]")}
                style={style} onPointerDown={(e) => down(e, c)} onPointerMove={drag} onPointerUp={release} onPointerCancel={release}
                onKeyDown={(e) => { if (e.key === "Enter") { const m = s.up && bestMove(g, s.pile, s.count); commit(m ? play(g, m) : null); } }}
              >
                <span className="solitaire-inner" data-up={s.up}>
                  <span className="solitaire-back" />
                  <span className="solitaire-face" style={{ color: red ? "#c81e3a" : "#16202e" }}>
                    <span className="absolute left-[7%] top-[3%] leading-none">{RANKS[rankOf(c)]}</span>
                    <Pip suit={suitOf(c)} size={cw * 0.24} className="absolute right-[7%] top-[4%]" />
                    <Pip suit={suitOf(c)} size={cw * 0.52} className="absolute bottom-[10%] left-1/2 -translate-x-1/2" />
                  </span>
                </span>
              </button>
            );
          })}
        </>}
      </div>
    </Board>
  );
}
