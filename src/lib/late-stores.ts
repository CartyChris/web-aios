"use client";

/* The parts of starting up that nothing on the first screen shows: the trigger runtime with its
   schedules, and the stores of the MCP Hub, Updates and triggers. Loaded by late-start.ts. */

import { useMcp } from "./mcp";
import { useUpdates } from "@/kernel/updates";
import { useTriggers } from "@/kernel/triggers";
import { addAiosStores } from "./aios-api";
import { installTriggers, startTriggerRuntime } from "./harness-triggers";

export function startLateParts(earlier: Array<{ event?: string; payload?: unknown }>): () => void {
  addAiosStores({ mcp: useMcp, updates: useUpdates, triggers: useTriggers });
  installTriggers();
  return startTriggerRuntime(earlier);
}
