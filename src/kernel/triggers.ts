"use client";

import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { followTabs } from "./follow-tabs";
import type { TriggerSpec } from "@/lib/harness/types";
import { foldAttempt, type FireDecision } from "@/lib/harness/triggers";
import { readTrigger, woken } from "@/lib/automations";

/* ────────────────────────────────────────────────────────────────────────────
   What the OS remembers about triggers.

   The `attempts` ledger is the point of this store, more than the specs are. A
   trigger layer's characteristic failure is silence, and the only way to tell
   a trigger that has never matched from one that matched and was suppressed is
   to write down every decision — including the declines, with their reason.
   Without that, debugging a trigger is guessing.
   ──────────────────────────────────────────────────────────────────────────── */

export interface TriggerAttempt {
  id: string;
  triggerId: string;
  at: number;
  fired: boolean;
  /** The refusal reason, or "fired". */
  reason: string;
  detail: string;
  /** The rendered objective, when it fired. */
  objective?: string;
  runId?: string;
  /** How often in a row this same refusal was made. */
  times?: number;
}

interface TriggerState {
  triggers: TriggerSpec[];
  attempts: TriggerAttempt[];
  /** Master switch. Off by default: an OS that starts spending on model calls
   *  the moment it boots is not one you can leave open in a tab. */
  armed: boolean;
  save: (t: TriggerSpec) => void;
  /** Change one that is still there. Does nothing for one deleted meanwhile. */
  change: (id: string, fn: (t: TriggerSpec) => TriggerSpec) => void;
  remove: (id: string) => void;
  setEnabled: (id: string, enabled: boolean) => void;
  setArmed: (armed: boolean) => void;
  recordAttempt: (a: TriggerAttempt) => void;
  /** Bump the counters after a decision. Pure computation first, commit after:
   *  a state updater must never call another setState. */
  markFired: (id: string, at: number) => void;
  clearAttempts: () => void;
}

export const useTriggers = create<TriggerState>()(
  persist(
    (set) => ({
      triggers: [],
      attempts: [],
      armed: false,
      save: (t) => set((s) => ({ triggers: [t, ...s.triggers.filter((x) => x.id !== t.id)].slice(0, 100) })),
      change: (id, fn) => set((s) => ({ triggers: s.triggers.map((x) => (x.id === id ? fn(x) : x)) })),
      remove: (id) => set((s) => ({ triggers: s.triggers.filter((x) => x.id !== id) })),
      setEnabled: (id, enabled) =>
        set((s) => ({ triggers: s.triggers.map((x) => (x.id === id ? { ...(enabled ? woken(x, Date.now()) : x), enabled } : x)) })),
      setArmed: (armed) => set((s) => ({ armed, ...(armed && !s.armed ? { triggers: s.triggers.map((x) => woken(x, Date.now())) } : {}) })),
      // Capped at write time, like every growing array in this codebase.
      recordAttempt: (a) => set((s) => ({ attempts: foldAttempt(s.attempts, a, 300) })),
      markFired: (id, at) =>
        set((s) => ({
          triggers: s.triggers.map((x) => (x.id === id ? { ...x, firedCount: x.firedCount + 1, lastFiredAt: at } : x)),
        })),
      clearAttempts: () => set({ attempts: [] }),
    }),
    {
      name: "webaios.triggers.v1", storage: createJSONStorage(() => localStorage),
      merge: (raw, now) => {
        const p = (raw ?? {}) as Partial<TriggerState>;
        return { ...now, armed: p.armed === true, triggers: Array.isArray(p.triggers) ? p.triggers.flatMap((t) => readTrigger(t) ?? []) : [], attempts: Array.isArray(p.attempts) ? p.attempts.filter((a) => a && typeof a === "object") : [] };
      },
    },
  ),
);
followTabs(useTriggers);

/** Turn a decision into the attempt record the UI reads. */
export function attemptFrom(id: string, triggerId: string, at: number, d: FireDecision): TriggerAttempt {
  return d.fire
    ? { id, triggerId, at, fired: true, reason: "fired", detail: "Matched and admitted.", objective: d.objective }
    : { id, triggerId, at, fired: false, reason: d.reason, detail: d.detail };
}
