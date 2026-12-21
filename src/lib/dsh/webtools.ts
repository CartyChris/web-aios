import type { DshTool } from "./loop";
import { WEB_TOOL_SPECS, webToolSchema, type WebToolName } from "../webtool-spec";

/* The DeepSeek Harness's web tools, built from the shared specs (lib/webtool-spec.ts) so this
   list cannot drift from AIOS Chat's. PURE: the three runners are handed in by the runtime
   (they live in kernel/webtools.ts, which touches the page).

   web_search and web_read are "write", not "read": the model picks the URL or the query, so a
   call can carry data out (...?d=<file contents>) after a prompt-injected page says so. The
   client refuses credential-shaped and over-long addresses (urlGuard), and the permission preset
   still asks. web_open only shows a page to the person, so it is "read".

   web_fetch is the name this tool had before; it stays as an alias of web_read so a saved
   session or skill that calls it keeps working. */

export interface DshWebRunners {
  search: (args: Record<string, unknown>) => Promise<string>;
  read: (args: Record<string, unknown>) => Promise<string>;
  open: (args: Record<string, unknown>) => Promise<string>;
}

const RISK: Record<WebToolName, DshTool["risk"]> = { web_search: "write", web_read: "write", web_open: "read" };

export function dshWebTools(run: DshWebRunners): DshTool[] {
  const runner: Record<WebToolName, DshWebRunners[keyof DshWebRunners]> = { web_search: run.search, web_read: run.read, web_open: run.open };
  const tools: DshTool[] = WEB_TOOL_SPECS.map((t) => ({
    name: t.name, risk: RISK[t.name], description: t.desc, parameters: webToolSchema(t),
    run: async (a) => runner[t.name](a),
  }));
  const read = tools.find((t) => t.name === "web_read");
  return read ? [...tools, { ...read, name: "web_fetch", description: "Same as web_read (the older name)." }] : tools;
}
