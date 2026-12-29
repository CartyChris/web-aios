import type { DshTool, DshToolResult } from "./loop";
import { DAY_TOOL_SPECS, dayToolSchema } from "../day-tool-spec";

/* The DeepSeek Harness's day tools, built from the shared specs (lib/day-tool-spec.ts) so this
   list cannot drift from the other agents'. PURE: the runner is handed in by the runtime.

   What writes has the risk write_file has, so the permission preset asks for it the same way. */
export const dshDayTools = (run: (tool: string, args: Record<string, unknown>) => Promise<string | DshToolResult>): DshTool[] =>
  DAY_TOOL_SPECS.map((t) => ({
    name: t.name, risk: !t.sideEffect ? "read" : t.name === "delete_event" ? "destructive" : "write",
    description: t.desc, parameters: dayToolSchema(t), run: (a) => run(t.name, a),
  }));
