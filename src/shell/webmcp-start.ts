"use client";

import { registerAiosModule } from "@/lib/aios-api";

/** Offers the OS to the browser's own agent (webmcp.ts), in a browser that has one. Everywhere else
 *  the tool descriptions, which are long, are never fetched. */
export function startWebMcp(): () => void {
  if (!(document as unknown as { modelContext?: { registerTool?: unknown } }).modelContext?.registerTool) {
    registerAiosModule("webmcp", { available: false, tools: [], why: "document.modelContext is not available in this browser (WebMCP is a Chrome origin trial)." });
    return () => {};
  }
  let stop = () => {}, gone = false;
  void import("./webmcp").then((m) => { if (!gone) stop = m.installWebMcp(); }, () => { /* offline: the next start offers it */ });
  return () => { gone = true; stop(); };
}
