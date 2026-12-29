"use client";

import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { followTabs } from "./follow-tabs";
import type { RunResult, DefinitionOfDone, EvalTask } from "@/lib/harness/types";
import { DOD_EXPLORATORY } from "@/lib/harness/config";
import { addRun, readSaved, summarise, type RunSummary } from "@/lib/harness/run-record";

export type { RunSummary };

/* ────────────────────────────────────────────────────────────────────────────
   What the OS remembers about harness runs.

   Only the head of each run lives here. A trace carries every prompt and every
   observation, and a few dozen of those will exhaust the origin's localStorage
   quota — taking unrelated stores down with it, because the quota is shared.
   Full traces are written to the VFS under /harness/runs/ and this store keeps
   the summary plus the path, which is also what makes a trace survive a tab
   close: a receipt you lose on reload is not a receipt.
   ──────────────────────────────────────────────────────────────────────────── */

interface HarnessState {
  runs: RunSummary[];
  /** Definitions of done a person wrote, reusable across runs. */
  dods: DefinitionOfDone[];
  /** The golden set. Corrections land here and never leave. */
  tasks: EvalTask[];
  /** `dod` keeps what a person needs to sign the run or correct it later. */
  record: (r: RunResult, tracePath: string, dod?: DefinitionOfDone) => void;
  /** Put back a run someone signed or sent back. */
  replaceRun: (r: RunSummary) => void;
  saveDod: (d: DefinitionOfDone) => void;
  removeDod: (id: string) => void;
  addTask: (t: EvalTask) => void;
  removeTask: (id: string) => void;
  clearRuns: () => void;
}

export const useHarness = create<HarnessState>()(
  persist(
    (set) => ({
      runs: [],
      dods: [DOD_EXPLORATORY],
      tasks: [],
      // Capped at write time. An unbounded ledger is the thing that eventually
      // breaks an unrelated feature by filling the quota.
      record: (r, tracePath, dod) => set((s) => ({ runs: addRun(s.runs, summarise(r, tracePath, dod)) })),
      replaceRun: (r) => set((s) => ({ runs: s.runs.map((x) => (x.runId === r.runId ? r : x)) })),
      saveDod: (d) => set((s) => ({ dods: [d, ...s.dods.filter((x) => x.id !== d.id)] })),
      removeDod: (id) => set((s) => ({ dods: s.dods.filter((x) => x.id !== id) })),
      addTask: (t) => set((s) => ({ tasks: [t, ...s.tasks.filter((x) => x.id !== t.id)] })),
      removeTask: (id) => set((s) => ({ tasks: s.tasks.filter((x) => x.id !== id) })),
      clearRuns: () => set({ runs: [] }),
    }),
    {
      name: "webaios.harness.v1",
      storage: createJSONStorage(() => localStorage),
      merge: (saved, current) => {
        const { runs, dods, tasks } = readSaved(saved);
        return { ...current, runs, tasks, dods: dods?.length ? dods : current.dods };
      },
    },
  ),
);
followTabs(useHarness);
