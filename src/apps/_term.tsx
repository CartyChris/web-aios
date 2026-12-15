"use client";

import { useEffect, useRef } from "react";
import "@xterm/xterm/css/xterm.css";
import { bridgeFetch } from "@/kernel/bridge";

/* One terminal view for every kind of terminal in the OS: a PTY on the person's
   computer through the bridge (Agent Console), or the Linux running in this tab.
   xterm.js does the VT100 work; a backend moves bytes. Loaded only with the apps
   that use it, never at startup. */

export interface TermBackend {
  /** Start delivering output. Returns a function that stops. */
  attach(onData: (bytes: Uint8Array) => void, onExit: (note: string) => void): () => void;
  write(data: string): void;
  resize(cols: number, rows: number): void;
}

const cssVar = (name: string, fallback: string) => {
  if (typeof window === "undefined") return fallback;
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
};

export function TermView({ backend, fontSize = 13, onReady }: { backend: TermBackend; fontSize?: number; onReady?: (focus: () => void) => void }) {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let disposed = false;
    let cleanup = () => {};
    void (async () => {
      const [{ Terminal }, { FitAddon }] = await Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit")]);
      if (disposed) return;
      const term = new Terminal({
        fontFamily: cssVar("--font-mono", "ui-monospace, SFMono-Regular, Menlo, monospace"),
        fontSize,
        cursorBlink: true,
        allowProposedApi: false,
        scrollback: 10_000,
        theme: {
          background: cssVar("--panel-solid", "#0b1220"),
          foreground: cssVar("--text", "#e5e7eb"),
          cursor: cssVar("--accent", "#67e8f9"),
          selectionBackground: "rgba(103,232,249,0.28)",
        },
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(el);
      const refit = () => {
        try { fit.fit(); } catch { return; }
        backend.resize(term.cols, term.rows);
      };
      refit();
      const stop = backend.attach(
        (b) => term.write(b),
        (note) => term.write(`\r\n\x1b[2m${note}\x1b[0m\r\n`),
      );
      const sub = term.onData((d) => backend.write(d));
      let t = 0;
      const ro = new ResizeObserver(() => { clearTimeout(t); t = window.setTimeout(refit, 60); });
      ro.observe(el);
      onReady?.(() => term.focus());
      term.focus();
      cleanup = () => { clearTimeout(t); ro.disconnect(); sub.dispose(); stop(); term.dispose(); };
    })();
    return () => { disposed = true; cleanup(); };
  }, [backend, fontSize, onReady]);

  return <div ref={host} className="h-full w-full overflow-hidden" style={{ padding: 6, background: "var(--panel-solid)" }} data-term />;
}

/** A PTY on the person's computer (bridge /pty). Input is sent in order, one request
 *  at a time; the output stream replays the scrollback when it reattaches. */
export function bridgePtyBackend(id: string): TermBackend {
  let chain: Promise<unknown> = Promise.resolve();
  let pending = "";
  let resizeTimer = 0;
  const send = () => {
    if (!pending) return;
    const data = pending; pending = "";
    chain = chain.then(() => bridgeFetch(`/pty/${id}/input`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ data }) }).catch(() => {}));
  };
  return {
    attach(onData, onExit) {
      const ac = new AbortController();
      void (async () => {
        try {
          const r = await bridgeFetch(`/pty/${id}/stream`, { signal: ac.signal });
          if (!r.ok || !r.body) { onExit(`This terminal has ended (${r.status}).`); return; }
          const reader = r.body.getReader();
          const dec = new TextDecoder();
          let buf = "";
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            let nl: number;
            while ((nl = buf.indexOf("\n")) >= 0) {
              const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
              if (!line) continue;
              const msg = JSON.parse(line) as { d?: string; exit?: { code: number | null; signal: string | null } };
              if (msg.d) onData(Uint8Array.from(atob(msg.d), (c) => c.charCodeAt(0)));
              if (msg.exit) onExit(`[process exited${msg.exit.code != null ? ` with code ${msg.exit.code}` : msg.exit.signal ? ` (${msg.exit.signal})` : ""}]`);
            }
          }
        } catch (e) {
          if (!ac.signal.aborted) onExit(`[disconnected: ${e instanceof Error ? e.message : String(e)}]`);
        }
      })();
      return () => ac.abort();
    },
    write(d) {
      // Coalesce keystrokes typed within a frame into one request.
      const first = !pending;
      pending += d;
      if (first) queueMicrotask(send);
    },
    resize(cols, rows) {
      clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        void bridgeFetch(`/pty/${id}/resize`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cols, rows }) }).catch(() => {});
      }, 120);
    },
  };
}
