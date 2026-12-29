"use client";

/* WebMCP bridge: Web-AIOS as a set of tools a browser's own AI agent can call.

   WebMCP (github.com/webmachinelearning/webmcp, a Chrome origin trial) lets a
   page declare tools with document.modelContext.registerTool({ name,
   description, inputSchema, execute }); aborting the signal passed alongside
   unregisters them. Feature-detected: where the API is absent this does
   nothing and says so on window.__aios.webmcp.

   Listing and opening apps is answered here. Everything else goes through runToolFor
   (kernel/operator-run.ts), like every other agent outside AIOS Chat: one question to use the
   desktop, one for anything that changes something, Stop, and the private-data gate. The aios_
   tools that write ask every time, even after "Allow all this session". */

import { APPS, getApp } from "@/kernel/registry";
import { bus } from "@/kernel/bus";
import { registerAiosModule } from "@/lib/aios-api";
import { OPERATOR_TOOLS, operatorSchema } from "@/lib/operator";
import { mcpTools } from "@/lib/operator-mcp";
import { webMcpTools } from "@/lib/webtool-spec";

type ToolResult = { content: Array<{ type: "text"; text: string }> };
interface ModelContext {
  registerTool(tool: { name: string; description: string; inputSchema: Record<string, unknown>; execute: (args: Record<string, unknown>) => Promise<ToolResult> }, opts?: { signal?: AbortSignal }): Promise<void> | void;
}

const reply = (text: string): ToolResult => ({ content: [{ type: "text", text }] });

const run = async (name: string, args: Record<string, unknown> | undefined, askEach = false): Promise<string> =>
  (await (await import("@/kernel/operator-run")).runToolFor(name, args ?? {}, { id: "webmcp", name: "Your browser's agent", askEach })).text;

/** An aios_ name for a tool every agent has, with that tool's own description and schema. */
const SHARED = new Map(mcpTools().map((t) => [t.name, t]));
const shared = (name: string, tool: string, askEach = false) => ({
  name, description: SHARED.get(tool)?.description ?? "", inputSchema: SHARED.get(tool)?.inputSchema ?? { type: "object", properties: {} },
  execute: async (a: Record<string, unknown>) => reply(await run(tool, a, askEach)),
});

export const WEBMCP_TOOLS = [
  {
    name: "aios_list_apps",
    description: "List the apps installed in this Web-AIOS desktop, with their ids.",
    inputSchema: { type: "object", properties: {} },
    execute: async () => reply(APPS.map((a) => `${a.id}: ${a.name} - ${a.description}`).join("\n")),
  },
  {
    name: "aios_open_app",
    description: "Open one Web-AIOS app by id (see aios_list_apps).",
    inputSchema: { type: "object", properties: { appId: { type: "string" }, args: { type: "object", description: "Optional object passed to the app." } }, required: ["appId"] },
    execute: async (a: Record<string, unknown>) => {
      // Arguments can hold an address, or a file to open.
      if (a.args !== undefined) return reply(await run("open_app", a));
      const app = getApp(String(a.appId ?? ""));
      if (!app) return reply(`No app "${String(a.appId)}".`);
      bus.emit("app:open", { appId: app.id });
      return reply(`Opened ${app.name}.`);
    },
  },
  shared("aios_list_files", "list_files"),
  shared("aios_read_file", "read_file"),
  shared("aios_timeline", "timeline"),
  // The older name; the brief is now the one every agent gets.
  shared("aios_desk_brief", "day_brief"),
  shared("aios_day_brief", "day_brief"),
  shared("aios_search", "search_os"),
  shared("aios_write_file", "write_file", true),
  shared("aios_create_app", "create_app", true),
  shared("aios_add_event", "add_event", true),
  shared("aios_add_task", "add_task", true),
  shared("aios_send_email", "send_email", true),
  shared("aios_close_window", "close_window", true),
];

const SCREEN_TOOLS = OPERATOR_TOOLS.map((t) => ({
  name: t.name, description: t.desc, inputSchema: operatorSchema(t) as Record<string, unknown>,
  execute: async (a: Record<string, unknown>) => reply(await run(t.name, a)),
}));

const WEB_TOOLS = webMcpTools((name, args) => run(name, args));

let installed: AbortController | null = null;

export function installWebMcp(): () => void {
  const mc = (typeof document !== "undefined" ? (document as unknown as { modelContext?: ModelContext }).modelContext : undefined);
  if (!mc?.registerTool) {
    registerAiosModule("webmcp", { available: false, tools: [], why: "document.modelContext is not available in this browser (WebMCP is a Chrome origin trial)." });
    return () => {};
  }
  if (installed) return () => {};
  const ctrl = new AbortController();
  installed = ctrl;
  const ok: string[] = [];
  for (const t of [...WEBMCP_TOOLS, ...WEB_TOOLS, ...SCREEN_TOOLS]) {
    try { void mc.registerTool(t, { signal: ctrl.signal }); ok.push(t.name); } catch { /* one refusal must not stop the rest */ }
  }
  registerAiosModule("webmcp", { available: true, tools: ok });
  return () => { ctrl.abort(); installed = null; };
}
