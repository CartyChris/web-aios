"use client";

import { useState } from "react";
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import type { AppProps } from "@/kernel/types";
import { bus } from "@/kernel/bus";
import { TRIES, WORDS, dayNumber, keyboard, mark, wordOfDay } from "@/lib/games/words";
import { Board, sfx, useKeys } from "./_games";
import { cn } from "@/lib/cn";

/* Five letters, six tries. One word a day for everyone, and as many random ones as you like. */

const today = () => { const d = new Date(); return dayNumber(d.getFullYear(), d.getMonth(), d.getDate()); };
interface Round { answer: string; guesses: string[]; /** The day, or null for a practice word. */ day: number | null }
interface Saved { round: Round; daily: { day: number; guesses: string[] }; wins: number; streak: number; lastWon: number; spread: number[] }
const useWords = create<Saved & { set: (p: Partial<Saved>) => void }>()(
  persist((set) => ({ round: { answer: "", guesses: [], day: null }, daily: { day: 0, guesses: [] }, wins: 0, streak: 0, lastWon: 0, spread: [0, 0, 0, 0, 0, 0], set: (p) => set(p) }), {
    name: "webaios.words.v1", storage: createJSONStorage(() => localStorage),
  }),
);
const TONE = ["color-mix(in srgb, var(--muted) 45%, var(--panel-solid))", "#b7791f", "#2f855a"];
const SAY = ["not in the word", "in the word, elsewhere", "right place"];

export default function Words({ win }: AppProps) {
  const s = useWords();
  const [day] = useState(today);
  const round: Round = s.round.answer && (s.round.day === null || s.round.day === day) ? s.round : { answer: wordOfDay(day), day, guesses: s.daily.day === day ? s.daily.guesses : [] };
  const [typed, setTyped] = useState("");
  const [shake, setShake] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  const { answer, guesses } = round, wonIt = guesses.includes(answer), over = wonIt || guesses.length >= TRIES;
  const keys = keyboard(guesses, answer);

  const no = (why: string) => { setNote(why); setShake((n) => n + 1); sfx("bad"); };
  const press = (k: string) => {
    if (over) return;
    if (k === "enter") {
      if (typed.length < 5) return no("Five letters, please");
      if (guesses.includes(typed)) return no("Already tried");
      const next = [...guesses, typed], hit = typed === answer, lost = !hit && next.length >= TRIES;
      const patch: Partial<Saved> = { round: { ...round, guesses: next } };
      if (round.day !== null) patch.daily = { day: round.day, guesses: next };
      if (hit) { patch.wins = s.wins + 1; patch.spread = s.spread.map((n, i) => (i === next.length - 1 ? n + 1 : n)); }
      if (round.day !== null && hit) { patch.streak = s.lastWon === round.day - 1 ? s.streak + 1 : 1; patch.lastWon = round.day; }
      if (round.day !== null && lost) patch.streak = 0;
      s.set(patch);
      setTyped(""); setNote(null);
      // After the tiles have turned over, not before: the sound must not give it away.
      setTimeout(() => { sfx(hit ? "win" : lost ? "lose" : "flip"); if (hit) bus.emit("celebrate"); }, 900);
    } else if (k === "back") { setTyped(typed.slice(0, -1)); setNote(null); }
    else if (/^[a-z]$/.test(k) && typed.length < 5) { setTyped(typed + k); setNote(null); sfx("tap"); }
  };
  useKeys(win, (e) => { const k = e.key === "Enter" ? "enter" : e.key === "Backspace" ? "back" : e.key.toLowerCase(); if (k === "enter" || k === "back" || /^[a-z]$/.test(k)) { e.preventDefault(); press(k); } });
  const practice = () => { s.set({ round: { answer: WORDS[Math.floor(Math.random() * WORDS.length)], guesses: [], day: null } }); setTyped(""); setNote(null); };
  const daily = () => { s.set({ round: { answer: wordOfDay(day), day, guesses: s.daily.day === day ? s.daily.guesses : [] } }); setTyped(""); setNote(null); };

  return (
    <Board
      title="Five" status={round.day === null ? "Practice" : "Word of the day"} onRestart={practice} newLabel="Random word"
      footer={`Green is the right place, amber is elsewhere in the word. Any five letters may be guessed. ${s.wins} won, ${s.streak} day streak.`}
      extra={round.day === null ? <button className="os-btn !py-1 text-[11px]" onClick={daily}>Today&apos;s word</button> : undefined}
    >
      <div className="words-app flex h-full w-full flex-col items-center justify-between gap-2" data-over={over}>
        <div className="grid min-h-0 w-full flex-1 place-items-center">
          <div className="grid gap-[5px]" style={{ gridTemplateRows: `repeat(${TRIES}, 1fr)`, height: "min(100%, 360px)", aspectRatio: "5 / 6" }} role="group" aria-label="Guesses">
            {Array.from({ length: TRIES }, (_, r) => {
              const word = guesses[r] ?? (r === guesses.length ? typed : ""), m = guesses[r] ? mark(guesses[r], answer) : null;
              return (
                <div key={r === guesses.length ? `${r}-${shake}` : r} className={cn("grid grid-cols-5 gap-[5px]", r === guesses.length && shake > 0 && "words-shake", m && guesses[r] === answer && "words-won")} role="img" aria-label={m ? `${guesses[r]}: ${m.map((x, i) => `${guesses[r][i]} ${SAY[x]}`).join(", ")}` : r === guesses.length ? `Typing ${typed || "nothing yet"}` : `Try ${r + 1}, empty`}>
                  {[0, 1, 2, 3, 4].map((i) => (
                    <span key={i} className={cn("grid place-items-center rounded-md border-2 text-[clamp(14px,5cqw,24px)] font-bold uppercase", m && "words-turn", !m && word[i] && "words-pop")} style={{ animationDelay: m ? `${i * 150}ms` : undefined, "--tone": m ? TONE[m[i]] : undefined, borderColor: word[i] && !m ? "var(--muted)" : "var(--border)" } as React.CSSProperties}>{word[i]}</span>
                  ))}
                </div>
              );
            })}
          </div>
        </div>
        <div className="h-5 text-[12.5px]" role="status">{note ?? (wonIt ? ["Genius", "Magnificent", "Impressive", "Splendid", "Great", "Phew"][guesses.length - 1] : over ? <>The word was <b className="uppercase">{answer}</b></> : "")}</div>
        <div className="grid w-full max-w-[520px] shrink-0 gap-1.5">
          {["qwertyuiop", "asdfghjkl", "+zxcvbnm-"].map((row) => (
            <div key={row} className="flex justify-center gap-1">
              {[...row].map((c) => {
                const k = c === "+" ? "enter" : c === "-" ? "back" : c, st = keys[c];
                return <button key={c} onClick={(e) => { press(k); e.currentTarget.blur(); }} className={cn("h-10 min-w-0 flex-1 rounded-md border border-[var(--border)] px-0 text-[13px] font-semibold uppercase active:scale-95", (c === "+" || c === "-") && "flex-[1.6] !text-[10.5px]")} style={{ background: st === undefined ? "var(--panel-solid)" : TONE[st], color: st ? "#fff" : undefined, opacity: st === 0 ? 0.55 : 1, transition: "background 200ms 700ms, transform 60ms" }} aria-label={c === "+" ? "Enter" : c === "-" ? "Delete" : `${c}${st === undefined ? "" : `, ${SAY[st]}`}`}>{c === "+" ? "Enter" : c === "-" ? "Del" : c}</button>;
              })}
            </div>
          ))}
        </div>
      </div>
    </Board>
  );
}
