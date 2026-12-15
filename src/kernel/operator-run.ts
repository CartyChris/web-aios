"use client";

/** Any tool, for any agent that is not AIOS Chat: the screen tools through the Operator, the
 *  rest through AIOS Chat's own executor, with the person asked before a side effect. */

import { runOperatorTool, allowSideEffect, ensureGrant, forAgent, OperatorStopped, type OperatorCaller } from "./operator";
import { isOperatorTool } from "@/lib/operator";
import { validateToolCall, needsApproval, describeCall, clip } from "@/lib/aios-agent";
import { execTool } from "@/shell/AiosChat";

/** Says nothing about the person, so it needs no permission. */
const PUBLIC = new Set(["list_apps"]);

export async function runToolFor(name: string, args: Record<string, unknown>, caller: OperatorCaller): Promise<{ text: string; isError?: boolean }> {
  const v = validateToolCall(name, args);
  if (v.kind !== "tool") return { text: v.kind === "invalid" ? v.reason : "Not a tool call.", isError: true };
  try {
    if (isOperatorTool(name)) return { text: await runOperatorTool(name, args, caller) };
    if (!PUBLIC.has(name)) { const no = await ensureGrant(caller); if (no) return { text: no, isError: true }; }
    if (needsApproval(name)) { const no = await allowSideEffect(caller, describeCall(name, args)); if (no) return { text: no, isError: true }; }
    return { text: forAgent(clip((await execTool(name, args)).text, 20_000)) };
  } catch (e) {
    return { text: e instanceof OperatorStopped || e instanceof Error ? e.message : String(e), isError: true };
  }
}
