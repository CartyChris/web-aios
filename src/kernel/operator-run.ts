"use client";

/** Any tool, for any agent that is not AIOS Chat: the screen tools through the Operator, the
 *  rest through AIOS Chat's own executor, with the person asked before a side effect, and before
 *  a call that could send out what the agent has read (lib/private-gate.ts). */

import { runOperatorTool, allowSideEffect, ensureGrant, forAgent, gateFor, OperatorStopped, type OperatorCaller } from "./operator";
import { isOperatorTool } from "@/lib/operator";
import { validateToolCall, needsApproval, clip } from "@/lib/aios-agent";
import { callQuestion, execTool } from "@/shell/AiosChat";

/** Says nothing about the person, so it needs no permission. */
const PUBLIC = new Set(["list_apps"]);

export async function runToolFor(name: string, raw: Record<string, unknown>, caller: OperatorCaller): Promise<{ text: string; isError?: boolean }> {
  const v = validateToolCall(name, raw);
  if (v.kind !== "tool") return { text: v.kind === "invalid" ? v.reason : "Not a tool call.", isError: true };
  // Only the checked arguments from here on: what is asked about is what runs.
  const args = v.args;
  const run = async () => forAgent(clip((await execTool(name, args, caller)).text, 20_000));
  try {
    if (PUBLIC.has(name)) return { text: await run() };
    const no = await ensureGrant(caller);
    if (no) return { text: no, isError: true };
    // Held from here: after Stop, asking for it again would make a new grant.
    const gate = gateFor(caller);
    const send = gate.question(name, args);
    const refused = send ? await allowSideEffect(caller, send, true) : needsApproval(name) ? await allowSideEffect(caller, await callQuestion(name, args)) : null;
    if (refused) { gate.saw(name, args, null); return { text: refused, isError: true }; }
    const text = isOperatorTool(name) ? await runOperatorTool(name, args, caller) : await run();
    gate.saw(name, args, text);
    return { text };
  } catch (e) {
    return { text: e instanceof OperatorStopped || e instanceof Error ? e.message : String(e), isError: true };
  }
}
