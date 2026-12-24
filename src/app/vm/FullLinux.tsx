"use client";

import { useEffect } from "react";
import LinuxApp from "@/apps/Linux";
import { installBridgePairing } from "@/kernel/bridge";
import type { WindowInstance } from "@/kernel/types";
import "@/kernel/wipe"; // stop saving here when another tab erases everything

/* /vm: Linux full screen. This page is cross-origin isolated (next.config.ts), so the
   kernel runs in a worker on several CPUs. Same VM code as the Linux app. */
export function FullLinux() {
  useEffect(() => { installBridgePairing(); }, []);
  return (
    <div className="fixed inset-0 flex flex-col" style={{ background: "var(--bg)", paddingTop: "var(--sa-t)", paddingBottom: "var(--sa-b)" }}>
      <div className="flex shrink-0 items-center gap-3 border-b border-[var(--border)] px-3 py-1.5 text-[12px]">
        {/* A full page load on purpose: this document is cross-origin isolated, and a
            client-side navigation would keep the desktop inside it, where its embedded
            third-party frames are blocked. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/" className="os-btn !py-1 text-[11px]">Back to the desktop</a>
        <span className="text-[var(--muted)]">Full-speed Linux: its own page, so it can use several CPUs.</span>
      </div>
      <div className="min-h-0 flex-1">
        <LinuxApp win={{ id: "vm" } as unknown as WindowInstance} args={{ autostart: true }} />
      </div>
    </div>
  );
}
