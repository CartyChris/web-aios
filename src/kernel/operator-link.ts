"use client";

/** Lets agents running on the person's computer use this desktop.
 *
 *  The bridge speaks MCP to them at /mcp and passes each call to this page over one open
 *  request. Off until the person turns it on, and the first thing an agent does asks them. */

import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { useBridge, bridgeFetch } from "./bridge";

export const useOperatorLink = create<{ on: boolean; connected: boolean; problem: string | null; setOn: (on: boolean) => void }>()(
  persist((set) => ({ on: false, connected: false, problem: null, setOn: (on) => set({ on, problem: null }) }), {
    name: "webaios.operatorlink.v1",
    storage: createJSONStorage(() => localStorage),
    partialize: (s) => ({ on: s.on }),
    merge: (p, c) => ({ ...c, on: (p as { on?: unknown } | undefined)?.on === true }),
  }),
);

export const supportsOperator = () => Boolean(useBridge.getState().info?.features?.includes("mcp"));

interface Call { id: string; method: string; params?: { name?: string; arguments?: Record<string, unknown> }; client?: { id?: string; name?: string } }

async function answer(call: Call): Promise<unknown> {
  // Loaded with the first call, so a desktop nobody automates never downloads it.
  const { mcpTools, MCP_INSTRUCTIONS } = await import("@/lib/operator-mcp");
  if (call.method === "tools/list") return { tools: mcpTools(), instructions: MCP_INSTRUCTIONS };
  if (call.method !== "tools/call") throw new Error(`Unknown method ${call.method}`);
  const name = String(call.params?.name ?? ""), args = call.params?.arguments ?? {};
  const who = { id: `mcp:${call.client?.id ?? "?"}`, name: String(call.client?.name ?? "An agent on your computer").slice(0, 40) };
  const { runToolFor } = await import("@/kernel/operator-run");
  const r = await runToolFor(name, args, who);
  return { content: [{ type: "text", text: r.text }], ...(r.isError ? { isError: true } : {}) };
}

let running: AbortController | null = null;

async function serve(signal: AbortSignal) {
  let wait = 1000;
  while (!signal.aborted) {
    try {
      const r = await bridgeFetch("/operator/page", { signal });
      if (!r.ok || !r.body) throw new Error(`bridge answered ${r.status}`);
      useOperatorLink.setState({ connected: true, problem: null });
      wait = 1000;
      const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = "", replaced = false;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += value;
        for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1);
          if (!line.trim()) continue;
          const call = JSON.parse(line) as Call & { replaced?: boolean; gone?: string };
          if (call.replaced) { replaced = true; continue; }
          if (call.gone) { void import("./operator").then((m) => m.endOperator(`mcp:${call.gone}`)); continue; }
          // Not awaited: a call waiting for the person must not hold up the next one.
          void answer(call).then((result) => ({ id: call.id, result }), (e) => ({ id: call.id, error: e instanceof Error ? e.message : String(e) }))
            .then((body) => bridgeFetch("/operator/result", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }))
            .catch(() => { /* the bridge went away; the stream notices */ });
        }
      }
      if (replaced) { useOperatorLink.setState({ connected: false, on: false, problem: "Another tab of this desktop took over. Turn it on here to take it back." }); return; }
    } catch { /* reported below, retried */ }
    if (signal.aborted) break;
    useOperatorLink.setState({ connected: false });
    await new Promise((r) => setTimeout(r, wait));
    wait = Math.min(20_000, wait * 2);
  }
  useOperatorLink.setState({ connected: false });
}

function update() {
  const want = useOperatorLink.getState().on && useBridge.getState().status === "online" && supportsOperator();
  if (want && !running) {
    const ac = (running = new AbortController());
    void serve(ac.signal).finally(() => { if (running === ac) running = null; });
  } else if (!useOperatorLink.getState().on && running) { running.abort(); running = null; }
}

let installed = false;
export function installOperatorLink() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  useOperatorLink.subscribe(update);
  useBridge.subscribe(update);
  update();
}
