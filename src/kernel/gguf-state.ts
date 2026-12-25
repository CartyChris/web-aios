/* What the GGUF screen and engine remember: the settings of each imported model (saved in this
   browser) and which model is loaded right now (not saved).

   The settings use the same pattern as the app's other small stores (zustand persist, a
   `webaios.<name>.v1` key in localStorage), so "Erase all local data", which clears every
   `webaios.` key, clears them too. They are a separate store on purpose and not part of
   the Settings profile: a profile or backup made on a computer must not push its 8192-token
   context onto a phone. Nothing here is a system prompt. */

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { followTabs } from "./follow-tabs";
import type { GgufInfo } from "@/lib/gguf";
import {
  DEFAULT_SETTINGS, MAX_MODELS, isDefaultSettings, keyIsForName, migrateStored, modelKey, normaliseSettings,
  type GgufSettings, type LoadArgs,
} from "@/lib/gguf-settings";

export const GGUF_STORE_KEY = "webaios.gguf.v1";

/** localStorage that never throws: when it is full or blocked the settings are just not remembered. */
const safe = {
  getItem: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  setItem: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* full or blocked */ } },
  removeItem: (k: string) => { try { localStorage.removeItem(k); } catch { /* blocked */ } },
};

interface Saved { byModel: Record<string, GgufSettings> }
interface SettingsState extends Saved {
  /** Change some settings of one model (the key is modelKey(name, size)); the result is always valid. */
  patch: (key: string, p: Partial<GgufSettings>) => void;
  reset: (key: string) => void;
  /** Forget every size of a model that was removed. */
  drop: (name: string) => void;
}

export const useGgufSettings = create<SettingsState>()(
  persist(
    (set) => ({
      byModel: {},
      patch: (key, p) => set((s) => {
        const next = normaliseSettings({ ...(s.byModel[key] ?? DEFAULT_SETTINGS), ...p });
        const by = { ...s.byModel };
        delete by[key]; // re-added last: the newest are kept when there are too many
        if (!isDefaultSettings(next)) by[key] = next;
        const keys = Object.keys(by);
        for (const k of keys.slice(0, Math.max(0, keys.length - MAX_MODELS))) delete by[k];
        return { byModel: by };
      }),
      reset: (key) => set((s) => { const by = { ...s.byModel }; delete by[key]; return { byModel: by }; }),
      drop: (name) => set((s) => ({ byModel: Object.fromEntries(Object.entries(s.byModel).filter(([k]) => !keyIsForName(k, name))) })),
    }),
    {
      name: GGUF_STORE_KEY,
      version: 1,
      storage: createJSONStorage(() => safe),
      partialize: (s): Saved => ({ byModel: s.byModel }),
      migrate: (stored) => migrateStored(stored),
      merge: (stored, current) => ({ ...current, ...migrateStored(stored) }),
    },
  ),
);
followTabs(useGgufSettings);

/** The settings of one imported model (all defaults when there are none). */
export const settingsFor = (name: string, size: number): GgufSettings => useGgufSettings.getState().byModel[modelKey(name, size)] ?? DEFAULT_SETTINGS;

export interface GgufLive {
  name: string;
  size: number;
  /** The load arguments this model was really loaded with. */
  load: LoadArgs;
  /** Load time by the page's clock. */
  loadMs: number;
  /** What the engine reports after the load. */
  nCtx?: number;
  threads?: number;
  info?: GgufInfo;
}
export const useGgufLive = create<{ live: GgufLive | null; status: string | null }>()(() => ({ live: null, status: null }));
