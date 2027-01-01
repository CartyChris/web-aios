"use client";

/** The part of the Memory Vault that goes along with a question, for every app that speaks as the
 *  assistant. Loaded only when the person turned it on (Settings > AI, or in Memory Vault). */

import { memoryNote } from "@/lib/recall";
import { newSweep, sweepText } from "@/lib/backup-secrets";
import { useSettings } from "./settings";
import { useVault } from "./vault";

export function noteFor(question: string): string {
  const keys = Object.values(useSettings.getState().ai.keys ?? {}).filter((k): k is string => typeof k === "string");
  // A key someone wrote into a memory must not go to a model.
  return sweepText(memoryNote(useVault.getState().memories, question, Date.now()), newSweep(keys));
}
