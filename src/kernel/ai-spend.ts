"use client";

/** How much of the AI total was counted at a stand-in price, kept across reloads so that the
 *  screens showing the total can say so. The arithmetic and the wording are in lib/ai-cost.ts. */
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { addSpend, addUnpriced, unpricedNote, type Charge } from "@/lib/ai-cost";
import { followTabs } from "./follow-tabs";
import { useSettings } from "./settings";

const useUnpriced = create<{ usd: number }>()(
  persist(() => ({ usd: 0 }), { name: "webaios.aispend.v1", storage: createJSONStorage(() => localStorage) }),
);
followTabs(useUnpriced);

export function recordSpend(charge: Charge): void {
  if (!(charge.costUsd > 0)) return;
  const settings = useSettings.getState();
  const before = settings.ai.spentUsd;
  if (!charge.priceKnown) useUnpriced.setState((s) => ({ usd: addUnpriced(s.usd, before, charge.costUsd) }));
  // A known price needs it too: after a reset the old unpriced amount must not come back.
  else if (!(before > 0)) useUnpriced.setState({ usd: 0 });
  settings.setAI("spentUsd", addSpend(before, charge.costUsd));
}

export function useUnpricedNote(): string | null {
  const usd = useUnpriced((s) => s.usd);
  const spent = useSettings((s) => s.ai.spentUsd);
  return unpricedNote(usd, spent);
}

/** The same outside React, for the Terminal. */
export const unpricedNow = (): string | null => unpricedNote(useUnpriced.getState().usd, useSettings.getState().ai.spentUsd);
