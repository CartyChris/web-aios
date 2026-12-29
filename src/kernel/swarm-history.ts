"use client";

import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { followTabs } from "./follow-tabs";
import { addPast, readPast, type SwarmPast } from "@/lib/harness/swarm-history";

/** Past swarm results, for the bidding pass. The rules are in lib/harness/swarm-history.ts. */
interface SwarmHistoryState {
  past: SwarmPast[];
  add: (more: SwarmPast[]) => void;
}

export const useSwarmHistory = create<SwarmHistoryState>()(
  persist(
    (set) => ({
      past: [],
      add: (more) => set((s) => ({ past: addPast(s.past, more) })),
    }),
    {
      name: "webaios.swarmhistory.v1",
      storage: createJSONStorage(() => localStorage),
      merge: (saved, current) => ({ ...current, past: readPast((saved as { past?: unknown } | undefined)?.past) }),
    },
  ),
);
followTabs(useSwarmHistory);
