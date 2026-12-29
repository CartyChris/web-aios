"use client";

/** The Memory Vault's store. In the kernel because agents read it and add to it whether or not
 *  Vault is open (kernel/day-tools.ts). */

import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { followTabs } from "./follow-tabs";
import { uid } from "@/lib/format";
import { readMemories, type Memory } from "@/lib/vault";

interface VaultState {
  memories: Memory[];
  add: (m: Omit<Memory, "id" | "ts">) => string;
  patch: (id: string, p: Partial<Memory>) => void;
  remove: (id: string) => void;
  clear: () => void;
}

export const useVault = create<VaultState>()(
  persist(
    (set) => ({
      memories: [],
      add: (m) => {
        const id = uid("mem");
        set((s) => ({ memories: [{ ...m, id, ts: Date.now() }, ...s.memories] }));
        return id;
      },
      patch: (id, p) => set((s) => ({ memories: s.memories.map((m) => (m.id === id ? { ...m, ...p } : m)) })),
      remove: (id) => set((s) => ({ memories: s.memories.filter((m) => m.id !== id) })),
      clear: () => set({ memories: [] }),
    }),
    {
      name: "webaios.vault.v1", storage: createJSONStorage(() => localStorage),
      merge: (raw, now) => ({ ...now, memories: readMemories((raw as { memories?: unknown } | null)?.memories) }),
    },
  ),
);
followTabs(useVault);
