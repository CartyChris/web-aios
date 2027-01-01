"use client";

import { useEffect, useMemo } from "react";
import type { AppProps } from "@/kernel/types";
import { useLinux, turnOnLinux, turnOffLinux, attachLinux, writeLinux, resizeLinux } from "@/kernel/linux";
import { useBridge } from "@/kernel/bridge";
import { bus } from "@/kernel/bus";
import { Icon } from "@/shell/icons";
import { Spinner } from "./_ui";
import { TermView, type TermBackend } from "./_term";

/* Linux: a window onto the virtual machine in kernel/linux.ts. Closing the window
   leaves Linux running; the power button is the only thing that stops it. */

const linuxBackend: TermBackend = {
  attach: (onData) => attachLinux(onData),
  write: (d) => writeLinux(d),
  resize: (c, r) => resizeLinux(c, r),
};

const TIPS = [
  ["apk add git python3 nodejs npm", "install software (needs your computer connected)"],
  ["curl -s https://api.github.com/zen", "no CORS here: any site, any API"],
  ["git clone https://github.com/pithings/unkernel", "a real git, a real filesystem"],
  ["python3 -c 'print(sum(range(10**6)))'", "real Python on a real kernel"],
] as const;

export default function Linux({ args }: AppProps) {
  const L = useLinux();
  const bridge = useBridge((s) => s.status);
  // Boots only when asked to ({ autostart: true }): a window restored with the
  // desktop must not start a 13 MB download on every visit.
  const autostart = args?.autostart === true;

  useEffect(() => {
    if (!autostart || useLinux.getState().status !== "off") return;
    const t = setTimeout(() => { void turnOnLinux(); }, 0);
    return () => clearTimeout(t);
  }, [autostart]);

  const backend = useMemo(() => linuxBackend, []);
  const on = L.status === "on";
  const busy = L.status === "booting" || L.status === "checking" || L.status === "stopping";

  return (
    <div className="flex h-full min-h-0 flex-col" data-linux={L.status}>
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border)] px-2 py-1.5 text-[12px]">
        <button
          className="os-btn !py-1 text-[12px]"
          data-variant={on ? undefined : "primary"}
          onClick={() => (on ? void turnOffLinux() : void turnOnLinux())}
          disabled={busy}
          aria-label={on ? "Turn off Linux" : "Turn on Linux"}
          data-linux-power
        >
          <Icon name="power" size={13} /> {on ? "Turn off" : "Turn on Linux"}
        </button>
        {busy && <Spinner label={L.progress || "Working..."} />}
        {on && (
          <span className="os-chip" title="Kernel 7.3 compiled to WebAssembly">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--ok)]" /> running{L.bootMs != null && ` (booted in ${L.bootMs < 1000 ? `${L.bootMs} ms` : `${(L.bootMs / 1000).toFixed(1)} s`})`}
          </span>
        )}
        {on && (
          <span className="os-chip" title={L.net === "bridge" ? "Through the Wisp relay of your bridge" : "Connect your computer (Bridge) for a network"}>
            <Icon name="network" size={11} /> {L.net === "bridge" ? "internet via your computer" : "offline"}
          </span>
        )}
        <div className="flex-1" />
        {on && L.net === "none" && bridge !== "online" && (
          <button className="os-btn !py-1 text-[11px]" onClick={() => bus.emit("app:open", { appId: "bridge" })}>Connect for internet</button>
        )}
        {!on && !busy && (
          <button className="os-btn !py-1 text-[11px]" onClick={() => void turnOnLinux({ fresh: true })} title="Boot without your saved files (they stay saved for next time)">Start fresh</button>
        )}
        {on && L.cpus > 1 && <span className="os-chip" title="Kernel in a worker, cross-origin isolated page">{L.cpus} CPUs</span>}
        {typeof window !== "undefined" && window.location.pathname !== "/vm" && (
          <a className="os-btn !py-1 text-[11px]" href="/vm" target="_blank" rel="noopener" title="Its own page can be cross-origin isolated, so the kernel gets several CPUs">Full speed</a>
        )}
      </div>

      {L.problem && (
        <div className="mx-2 mt-2 rounded-[var(--radius)] border border-[var(--warn)] p-2.5 text-[12px] leading-relaxed" role="alert">
          {L.problem}
        </div>
      )}

      <div className="min-h-0 flex-1">
        {L.status === "off" && !L.problem ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
            <Icon name="linux" size={44} style={{ color: "var(--accent-ink)" }} />
            <div className="text-[16px] font-semibold">A real Linux, in this tab</div>
            <p className="max-w-md text-[12.5px] leading-relaxed text-[var(--muted)]">
              The Linux 7.3 kernel compiled to WebAssembly, with Alpine. It boots in about a second and keeps your files in
              this browser. Connect your computer and it gets the real internet: install packages, clone repos, call any API.
            </p>
            <button className="os-btn !px-4 !py-2 text-[13px]" data-variant="primary" onClick={() => void turnOnLinux()}>
              <Icon name="power" size={14} /> Turn on Linux
            </button>
            <div className="mt-2 grid max-w-lg gap-1 text-left text-[11.5px]">
              {TIPS.map(([cmd, what]) => (
                <div key={cmd} className="flex gap-2"><code className="shrink-0 text-[var(--accent-ink)]">{cmd}</code><span className="truncate text-[var(--muted)]">{what}</span></div>
              ))}
            </div>
          </div>
        ) : (
          <TermView backend={backend} />
        )}
      </div>
    </div>
  );
}
