"use client";

import { useEffect } from "react";
import { useAlarms, startAlarms, dismiss, snooze } from "@/kernel/alarms";
import { Icon } from "./icons";

/** Whatever is ringing, above every window, until somebody answers it. */
export function RingLayer() {
  const ringing = useAlarms((s) => s.ringing), loud = ringing.length > 0;
  useEffect(() => { startAlarms(); }, []);
  useEffect(() => {
    if (!loud) return;
    let ac: AudioContext | null = null;
    const chime = () => {
      try {
        ac ??= new AudioContext();
        [880, 1109, 1319].forEach((f, i) => {
          const o = ac!.createOscillator(), g = ac!.createGain(), at = ac!.currentTime + i * 0.17;
          o.frequency.value = f; g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(0.13, at + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, at + 0.5);
          o.connect(g).connect(ac!.destination); o.start(at); o.stop(at + 0.55);
        });
      } catch { /* no sound allowed yet: the card is still there */ }
    };
    chime();
    const t = setInterval(chime, 1600), quiet = setTimeout(() => clearInterval(t), 60_000);
    return () => { clearInterval(t); clearTimeout(quiet); void ac?.close(); };
  }, [loud]);
  if (!loud) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-[calc(var(--os-top,48px)+10px)] z-[9600] grid justify-items-center gap-2 px-3" role="alertdialog" aria-label="Ringing">
      {ringing.map((r) => (
        <div key={r.id} className="ring-card glass pointer-events-auto flex w-full max-w-sm items-center gap-3 p-3" style={{ borderRadius: "var(--radius)", background: "var(--panel-solid)", borderColor: "var(--accent)" }}>
          <span className="ring-bell text-[var(--accent-ink)]"><Icon name="bell" size={22} /></span>
          <div className="min-w-0 flex-1"><div className="truncate text-[13.5px] font-semibold">{r.title}</div><div className="text-[11.5px] text-[var(--muted)]">{r.body}</div></div>
          {r.snooze && <button className="os-btn !py-1 text-[12px]" onClick={() => snooze(r)}>5 minutes</button>}
          <button className="os-btn !py-1 text-[12px]" data-variant="primary" onClick={() => dismiss(r.id)}>Stop</button>
        </div>
      ))}
    </div>
  );
}
