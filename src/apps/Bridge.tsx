"use client";

import { useCallback, useEffect, useState } from "react";
import { bus } from "@/kernel/bus";
import type { AppProps } from "@/kernel/types";
import { download } from "@/lib/format";
import { BRIDGE_DAEMON_SOURCE } from "@/lib/bridge-daemon-source";
import { useBridge, bridgeFetch, BRIDGE_VERSION } from "@/kernel/bridge";
import { Tabs, ErrorNote, Empty, Spinner, CopyButton } from "./_ui";
import { BridgeSync } from "./_bridgeSync";
import { OperatorSwitch } from "./_operator";
import { Icon } from "@/shell/icons";
import { cn } from "@/lib/cn";

/* ────────────────────────────────────────────────────────────────────────────
   Bridge: this OS on your own computer.

   A browser cannot spawn a process or read your disk, and it should not be able
   to. A small companion on localhost can, behind a token that dies with it. This
   app installs and pairs it; the connection itself (kernel/bridge.ts) is shared
   by the Agent Console, Linux, the Browser, sync and the local model providers.
   ──────────────────────────────────────────────────────────────────────────── */

export default function Bridge({ args }: AppProps) {
  const [tab, setTab] = useState(() => (typeof args?.tab === "string" ? args.tab : "connect"));
  const b = useBridge();
  const [paste, setPaste] = useState("");
  const [found, setFound] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cmd, setCmd] = useState("");
  const [out, setOut] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  // Shell-style recall: Up/Down walk the commands run this session.
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const [histAt, setHistAt] = useState(-1);
  const [origin, setOrigin] = useState("https://web-aios.vercel.app");

  useEffect(() => {
    if (typeof window !== "undefined") setOrigin(window.location.origin);
    if (useBridge.getState().token) void useBridge.getState().check();
  }, []);

  const scan = useCallback(async () => {
    setScanning(true); setError(null);
    const base = await useBridge.getState().scan();
    setFound(base);
    setScanning(false);
    if (!base) setError("No bridge answered on ports 8787 to 8791. Start it with the command below, then scan again.");
  }, []);

  const connect = useCallback(async () => {
    const base = found ?? useBridge.getState().base ?? "";
    const ok = await useBridge.getState().pair(base || "http://127.0.0.1:8787", paste);
    if (ok) setPaste("");
    else setError(useBridge.getState().problem ?? "Could not connect.");
  }, [found, paste]);

  const run = useCallback(async () => {
    if (!cmd.trim() || busy) return;
    setBusy(true);
    setOut((o) => [...o, `$ ${cmd}`]);
    setCmdHistory((h) => [cmd, ...h.filter((x) => x !== cmd)].slice(0, 50));
    setHistAt(-1);
    try {
      const res = await bridgeFetch("/exec", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cmd }), signal: AbortSignal.timeout(30_000) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `${res.status}`);
      setOut((o) => [...o, data.stdout || data.stderr || "(no output)"]);
      setCmd("");
    } catch (e) {
      setOut((o) => [...o, `error: ${e instanceof Error ? e.message : "failed"}`]);
    } finally { setBusy(false); }
  }, [cmd, busy]);

  const online = b.status === "online";
  const installCmd = `curl -fsSLO ${origin}/web-aios-bridge.mjs && node web-aios-bridge.mjs`;
  const winCmd = `iwr ${origin}/web-aios-bridge.mjs -OutFile web-aios-bridge.mjs; node web-aios-bridge.mjs`;
  const dot = online ? "var(--ok)" : b.status === "checking" ? "var(--warn)" : b.status === "unpaired" ? "var(--muted)" : "var(--danger)";
  const label = online ? `Connected to ${b.base}` : b.status === "checking" ? "Checking..." : b.status === "stale-token" ? "Pair again" : b.status === "offline" ? "Not answering" : "Not connected";

  return (
    <div className="flex h-full flex-col">
      <Tabs
        tabs={[
          { id: "connect", label: "Connect", icon: "bridge" },
          { id: "sync", label: "Sync", icon: "files" },
          { id: "shell", label: "Shell", icon: "terminal" },
          { id: "daemon", label: "Daemon", icon: "assets" },
        ]}
        active={tab}
        onChange={setTab}
      />

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        <ErrorNote error={error} onDismiss={() => setError(null)} />

        {tab === "connect" && (
          <div className="mx-auto max-w-2xl">
            <div className={cn("os-card mb-3", online && "!border-[var(--ok)]")} data-bridge-status={b.status}>
              <div className="mb-2 flex items-center gap-2">
                <span className="h-2 w-2 rounded-full" style={{ background: dot, boxShadow: online ? "0 0 10px var(--ok)" : undefined }} />
                <span className="text-[13px] font-medium">{label}</span>
                <div className="flex-1" />
                {b.status === "checking" ? <Spinner /> : b.token ? (
                  <>
                    <button className="os-btn !py-1 text-[11px]" onClick={() => void b.check()}>Check</button>
                    <button className="os-btn !py-1 text-[11px]" onClick={() => b.forget()}>Forget</button>
                  </>
                ) : null}
              </div>
              {b.problem && <p className="mb-2 text-[12px] leading-relaxed text-[var(--os-warn)]">{b.problem}</p>}
              {online && b.info && (
                <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[11.5px]">
                  <span className="text-[var(--muted)]">Version</span><span>{b.info.version}{b.info.version !== BRIDGE_VERSION && <span className="text-[var(--os-warn)]"> (this page knows {BRIDGE_VERSION})</span>}</span>
                  <span className="text-[var(--muted)]">Workspace</span><code className="truncate">{b.info.root}</code>
                  <span className="text-[var(--muted)]">Terminals</span><span>{b.info.pty === "python3" ? "real, resizable (python3)" : b.info.pty === "script" ? "fixed size (script)" : "not available here"}</span>
                  <span className="text-[var(--muted)]">Agents found</span><span>{b.info.agents?.length ? b.info.agents.map((a) => a.name).join(", ") : "none on PATH yet"}</span>
                  <span className="text-[var(--muted)]">Local network</span><span>{b.info.lan ? "allowed" : "refused (safer)"}</span>
                </div>
              )}
              {online && (
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  <button className="os-btn !py-1 text-[11px]" data-variant="primary" onClick={() => bus.emit("app:open", { appId: "console" })}><Icon name="terminal" size={12} /> Open Agent Console</button>
                  <button className="os-btn !py-1 text-[11px]" onClick={() => bus.emit("app:open", { appId: "linux", args: { autostart: true } })}><Icon name="linux" size={12} /> Linux with internet</button>
                  <button className="os-btn !py-1 text-[11px]" onClick={() => setTab("sync")}><Icon name="files" size={12} /> Sync a folder</button>
                </div>
              )}
            </div>

            {online && <div className="os-card mb-3"><OperatorSwitch /></div>}

            {!online && (
              <div className="os-card mb-3" data-bridge-install>
                <div className="mb-2 text-[13px] font-medium">Connect your computer in two steps</div>
                <ol className="space-y-2.5 text-[12px] leading-relaxed">
                  <li>
                    <div className="mb-1"><b>1.</b> In a terminal on this computer (Node 18 or later), run:</div>
                    <div className="flex items-center gap-1.5">
                      <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded bg-[var(--os-wash-2)] px-2 py-1 text-[11px]" data-install-cmd>{installCmd}</code>
                      <CopyButton text={installCmd} label="Copy" />
                    </div>
                    <div className="mt-1 text-[11px] text-[var(--muted)]">Windows PowerShell: <code>{winCmd}</code> (terminals need macOS or Linux).</div>
                  </li>
                  <li><b>2.</b> Click the <b>Pair in one click</b> link it prints. That is all.</li>
                </ol>
                <div className="mt-3 border-t border-[var(--border)] pt-2.5">
                  <div className="os-label mb-1">Or paste the token</div>
                  <div className="flex gap-1.5">
                    <input
                      value={paste}
                      onChange={(e) => setPaste(e.target.value)}
                      placeholder="Pairing token printed by the bridge"
                      className="os-input flex-1 !py-1 font-[family-name:var(--font-mono)] text-[11px]"
                      autoComplete="off"
                      spellCheck={false}
                      aria-label="Pairing token"
                    />
                    <button className="os-btn !py-1 text-[11px]" onClick={scan} disabled={scanning}>{scanning ? "Scanning..." : found ? `Found ${found.replace("http://", "")}` : "Scan"}</button>
                    <button className="os-btn !py-1 text-[11px]" data-variant="primary" onClick={() => void connect()} disabled={!paste.trim()}>Connect</button>
                  </div>
                </div>
              </div>
            )}

            <div className="os-card" style={{ borderColor: "var(--accent)" }}>
              <div className="mb-1 text-[13px] font-medium">What connecting gives you</div>
              <ul className="space-y-1 text-[12px] leading-relaxed text-[var(--muted)]">
                <li>· <b className="text-[var(--text)]">Agent Console</b>: Claude Code, Codex, Kimi Code, Gemini CLI and your own shell, running on this computer, in a window here.</li>
                <li>· <b className="text-[var(--text)]">Linux with internet</b>: the Linux in this tab reaches the network through your computer.</li>
                <li>· <b className="text-[var(--text)]">No CORS</b>: the Browser and feeds can read any public page through your computer.</li>
                <li>· <b className="text-[var(--text)]">Local models</b>: Ollama and LM Studio work as providers without changing their settings.</li>
                <li>· <b className="text-[var(--text)]">Desktop sync</b>: a folder here and a folder there stay the same.</li>
              </ul>
              <div className="mt-2 text-[11.5px] leading-relaxed text-[var(--muted)]">
                It listens on 127.0.0.1 only. The token is random, lives only in this browser and in the bridge&apos;s window, and
                dies when you close that window. Anyone holding it could do what you can in a terminal, so never paste it
                anywhere else. By default it will not reach other machines on your network.
              </div>
            </div>
          </div>
        )}

        {tab === "sync" && (online ? <BridgeSync /> : <Empty icon="bridge" title="Not connected" body="Connect your computer on the Connect tab first." />)}

        {tab === "shell" && (
          !online ? (
            <Empty icon="bridge" title="Not connected" body="Connect your computer on the Connect tab first. For a full terminal, open the Agent Console." />
          ) : (
            <div className="flex h-full flex-col">
              <div className="min-h-0 flex-1 overflow-y-auto rounded-[var(--radius)] border border-[var(--border)] p-2.5 font-[family-name:var(--font-mono)] text-[11.5px]">
                {out.length === 0 && <div className="text-[var(--muted)]">Allowed commands: {b.info?.allow?.join(", ") ?? "ls, pwd, date, uname, whoami, node, python3, git, which, echo"}. The Agent Console has a full terminal.</div>}
                {out.map((l, i) => (
                  <pre key={i} className="whitespace-pre-wrap break-words" style={{ color: l.startsWith("$") ? "var(--accent)" : l.startsWith("error:") ? "var(--os-danger)" : "inherit" }}>{l}</pre>
                ))}
              </div>
              <div className="mt-2 flex gap-1.5">
                <input
                  value={cmd}
                  onChange={(e) => setCmd(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") { void run(); return; }
                    if (e.key === "ArrowUp" && cmdHistory.length) {
                      e.preventDefault();
                      const i = Math.min(histAt + 1, cmdHistory.length - 1);
                      setHistAt(i); setCmd(cmdHistory[i]);
                    } else if (e.key === "ArrowDown" && histAt >= 0) {
                      e.preventDefault();
                      const i = histAt - 1;
                      setHistAt(i); setCmd(i >= 0 ? cmdHistory[i] : "");
                    }
                  }}
                  aria-label="Bridge command"
                  title="Up and Down recall earlier commands"
                  placeholder="Command (allowlisted only)..."
                  className="os-input flex-1 !py-1 font-[family-name:var(--font-mono)] text-[12px]"
                  spellCheck={false}
                />
                <button className="os-btn !py-1 text-[11px]" onClick={run} disabled={busy || !cmd.trim()}>Run</button>
                <button className="os-btn !py-1 text-[11px]" onClick={() => setOut([])}>Clear</button>
              </div>
            </div>
          )
        )}

        {tab === "daemon" && (
          <div className="mx-auto max-w-3xl">
            <p className="mb-3 text-[12px] leading-relaxed text-[var(--muted)]">
              One file, no npm packages: <code>node web-aios-bridge.mjs</code>. It prints a one-click pairing link. Closing
              its terminal ends the session and invalidates the token. <code>WEB_AIOS_BRIDGE_LAN=1</code> lets it reach
              other machines on your network; <code>WEB_AIOS_BRIDGE_ROOT</code> moves the workspace folder.
            </p>
            <div className="mb-2 flex gap-1.5">
              <CopyButton text={BRIDGE_DAEMON_SOURCE} label="Copy daemon source" />
              <button className="os-btn !py-1 text-[11px]" onClick={() => download("web-aios-bridge.mjs", BRIDGE_DAEMON_SOURCE, "text/javascript")}>Download</button>
            </div>
            <pre className="max-h-[60vh] overflow-auto rounded-[var(--radius)] border border-[var(--border)] p-3 font-[family-name:var(--font-mono)] text-[10.5px] leading-relaxed">{BRIDGE_DAEMON_SOURCE}</pre>
          </div>
        )}
      </div>
    </div>
  );
}
