"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import type { AppProps } from "@/kernel/types";
import { useBridge, bridgeFetch } from "@/kernel/bridge";
import { OperatorSwitch } from "./_operator";
import { useOperatorLink } from "@/kernel/operator-link";
import { bus } from "@/kernel/bus";
import { useWM } from "@/kernel/wm";
import { Icon } from "@/shell/icons";
import { cn } from "@/lib/cn";
import { Empty, ErrorNote, Starters } from "./_ui";
import { TermView, bridgePtyBackend } from "./_term";
import { useViewport } from "@/lib/useViewport";

/* ────────────────────────────────────────────────────────────────────────────
   Agent Console: Claude Code, Codex, Kimi Code, Gemini CLI and the person's own
   shell, running on their computer through the bridge, in real terminals here.

   Terminals live in the bridge, not in this window: closing the window or the
   tab leaves them running, and opening the console again reattaches with the
   screen as it was. Ending one is a separate, explicit action.
   ──────────────────────────────────────────────────────────────────────────── */

interface Session { id: string; title: string; cmd: string; cwd: string; exit: { code: number | null; signal: string | null } | null; started: number }

/** Shown even when not installed, so a person can see what is possible and how to get it. */
const KNOWN: Array<{ id: string; name: string; install?: string; blurb: string }> = [
  { id: "claude", name: "Claude Code", install: "npm install -g @anthropic-ai/claude-code", blurb: "Anthropic's coding agent" },
  { id: "codex", name: "Codex", install: "npm install -g @openai/codex", blurb: "OpenAI's coding agent" },
  { id: "kimi", name: "Kimi Code", blurb: "Moonshot's coding agent (command: kimi)" },
  { id: "gemini", name: "Gemini CLI", install: "npm install -g @google/gemini-cli", blurb: "Google's coding agent" },
  { id: "qwen", name: "Qwen Code", blurb: "Alibaba's coding agent" },
  { id: "opencode", name: "opencode", blurb: "Open-source coding agent, any model" },
  { id: "aider", name: "Aider", blurb: "Pair programming in git" },
  { id: "goose", name: "Goose", blurb: "Block's open-source agent" },
  { id: "crush", name: "Crush", blurb: "Charm's terminal agent" },
  { id: "cursor-agent", name: "Cursor Agent", blurb: "Cursor's agent in the terminal" },
  { id: "copilot", name: "GitHub Copilot CLI", blurb: "Copilot in the terminal" },
  { id: "amp", name: "Amp", blurb: "Sourcegraph's coding agent" },
  { id: "ollama", name: "Ollama", blurb: "Chat with a local model (ollama run <model>)" },
];

const useConsolePrefs = create<{ cwd: string; fontSize: number; set: (p: Partial<{ cwd: string; fontSize: number }>) => void }>()(
  persist((set) => ({ cwd: "", fontSize: 13, set: (p) => set(p) }), {
    name: "webaios.console.v1",
    storage: createJSONStorage(() => localStorage),
    merge: (persisted, current) => {
      const p = (persisted ?? {}) as { cwd?: unknown; fontSize?: unknown };
      return { ...current, cwd: typeof p.cwd === "string" ? p.cwd.slice(0, 500) : "", fontSize: typeof p.fontSize === "number" && p.fontSize >= 9 && p.fontSize <= 24 ? p.fontSize : 13 };
    },
  }),
);

export default function AgentConsole({ win, args }: AppProps) {
  const b = useBridge();
  const prefs = useConsolePrefs();
  const [sessions, setSessions] = useState<Session[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState<string | null>(null);
  const [agentArgs, setAgentArgs] = useState("");
  const online = b.status === "online";
  const found = new Set(b.info?.agents?.map((a) => a.id) ?? []);
  // On a phone the launcher is a row above the terminal, so the terminal gets the width.
  const narrow = useViewport().isPhone;

  const refresh = useCallback(async () => {
    try {
      const r = await bridgeFetch("/pty");
      const j = (await r.json()) as { sessions?: Session[] };
      const list = j.sessions ?? [];
      setSessions(list);
      setActive((a) => (a && list.some((s) => s.id === a) ? a : list.find((s) => !s.exit)?.id ?? list[0]?.id ?? null));
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, []);

  useEffect(() => {
    if (!online) return;
    const t = setTimeout(() => { void refresh(); }, 0);
    const iv = setInterval(() => { void refresh(); }, 5000);
    return () => { clearTimeout(t); clearInterval(iv); };
  }, [online, refresh]);

  const start = useCallback(async (cmd: string, extra: string[] = []) => {
    setStarting(cmd); setError(null);
    try {
      const r = await bridgeFetch("/pty", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cmd, args: extra, cwd: useConsolePrefs.getState().cwd || undefined, cols: 110, rows: 32, operator: useOperatorLink.getState().on }),
      });
      const j = (await r.json()) as Session & { error?: string };
      if (!r.ok) throw new Error(j.error ?? `${r.status}`);
      setSessions((s) => [...s, j]);
      setActive(j.id);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setStarting(null); }
  }, []);

  // Opened with { args: { start: "claude" } } from elsewhere (palette, AIOS Chat).
  const wanted = typeof args?.start === "string" ? args.start : null;
  useEffect(() => {
    if (!online || !wanted) return;
    const t = setTimeout(() => {
      // Used up first: a window keeps its args, so a reload or coming back from another
      // desktop would start a second copy of the agent.
      useWM.getState().setArgs(win.id, { start: undefined });
      void start(wanted);
    }, 0);
    return () => clearTimeout(t);
  }, [online, wanted, start, win.id]);

  const end = useCallback(async (id: string) => {
    await bridgeFetch(`/pty/${id}`, { method: "DELETE" }).catch(() => {});
    setSessions((s) => s.filter((x) => x.id !== id));
    setActive((a) => (a === id ? null : a));
  }, []);

  const backend = useMemo(() => (active ? bridgePtyBackend(active) : null), [active]);

  if (!online) {
    return (
      <Empty
        icon="terminal"
        title={b.status === "checking" ? "Connecting to your computer..." : "Connect your computer to use terminal agents"}
        body="Claude Code, Codex, Kimi Code and your own shell run on your computer, in real terminals here. It takes one command: open the Bridge app."
        action={<button className="os-btn !py-1.5 text-[12px]" data-variant="primary" onClick={() => bus.emit("app:open", { appId: "bridge" })}>Open Bridge</button>}
      />
    );
  }

  const activeSession = sessions.find((s) => s.id === active);
  return (
    <div className={cn("flex h-full min-h-0", narrow && "flex-col")} data-agent-console>
      {narrow && (
        <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-[var(--border)] p-1.5" data-console-strip>
          <button className="os-btn shrink-0 !py-1 text-[11.5px]" onClick={() => void start("shell")} disabled={starting !== null}><Icon name="terminal" size={12} /> Shell</button>
          {KNOWN.filter((a) => found.has(a.id)).map((a) => (
            <button key={a.id} className="os-btn shrink-0 !py-1 text-[11.5px]" onClick={() => void start(a.id)} disabled={starting !== null} data-start={a.id}>{a.name}</button>
          ))}
          <button className="os-btn shrink-0 !py-1 text-[11.5px]" onClick={() => bus.emit("app:open", { appId: "linux", args: { autostart: true } })}><Icon name="linux" size={12} /> Linux</button>
        </div>
      )}
      <aside className={cn("flex w-56 shrink-0 flex-col border-r border-[var(--border)]", narrow && "hidden")}>
        <div className="space-y-1.5 border-b border-[var(--border)] p-2">
          <label className="os-label block" htmlFor="console-cwd">Working folder</label>
          <input id="console-cwd" className="os-input !py-1 font-[family-name:var(--font-mono)] text-[11px]" placeholder={b.info?.root ?? "~/web-aios-workspace"} value={prefs.cwd} onChange={(e) => prefs.set({ cwd: e.target.value })} spellCheck={false} title="Where new terminals start, e.g. ~/code/my-project" />
          <input className="os-input !py-1 font-[family-name:var(--font-mono)] text-[11px]" placeholder="Arguments (optional)" value={agentArgs} onChange={(e) => setAgentArgs(e.target.value)} spellCheck={false} aria-label="Arguments for the next agent" title="Passed to the agent as-is, split on spaces, never through a shell" />
        </div>
        <div className="border-b border-[var(--border)] p-2"><OperatorSwitch compact /></div>
        <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
          <button className="mb-1 flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12.5px] hover:bg-[var(--hover)]" onClick={() => void start("shell")} disabled={starting !== null} data-start="shell">
            <Icon name="terminal" size={15} /> <span className="flex-1">Shell ({b.info?.shell ?? "zsh"})</span>
          </button>
          <button className="mb-2 flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12.5px] hover:bg-[var(--hover)]" onClick={() => bus.emit("app:open", { appId: "linux", args: { autostart: true } })}>
            <Icon name="linux" size={15} /> <span className="flex-1">Linux in this tab</span>
          </button>
          <div className="os-label px-2 pb-1">Agents</div>
          {KNOWN.map((a) => {
            const have = found.has(a.id);
            return (
              <button
                key={a.id}
                className={cn("flex w-full flex-col items-start rounded-lg px-2 py-1.5 text-left hover:bg-[var(--hover)]", !have && "opacity-55")}
                onClick={() => have ? void start(a.id, agentArgs.trim() ? agentArgs.trim().split(/\s+/) : []) : setError(`${a.name} is not installed on your computer.${a.install ? ` Install it with: ${a.install}` : ""} Then start the bridge again so it finds it.`)}
                disabled={starting !== null}
                title={have ? `Start ${a.name}` : `${a.name} was not found on your computer's PATH`}
                data-start={a.id}
              >
                <span className="flex w-full items-center gap-1.5 text-[12.5px] font-medium">
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: have ? "var(--ok)" : "var(--muted)" }} />
                  {a.name}{starting === a.id && <span className="text-[10px] text-[var(--muted)]">starting...</span>}
                </span>
                <span className="pl-3 text-[10.5px] text-[var(--muted)]">{have ? a.blurb : "not installed"}</span>
              </button>
            );
          })}
        </div>
      </aside>

      <section className="flex min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-[var(--border)] px-1.5 py-1" role="tablist" aria-label="Terminals">
          {sessions.map((s) => (
            <div key={s.id} className={cn("flex shrink-0 items-center gap-1 rounded-md pl-2 pr-1 text-[11.5px]", s.id === active ? "bg-[var(--hover)]" : "opacity-75")}>
              <button role="tab" aria-selected={s.id === active} onClick={() => setActive(s.id)} className="py-1" title={s.cwd}>
                <span className="mr-1 inline-block h-1.5 w-1.5 rounded-full align-middle" style={{ background: s.exit ? "var(--muted)" : "var(--ok)" }} />
                {s.title}
              </button>
              <button className="rounded p-0.5 opacity-60 hover:opacity-100" onClick={() => void end(s.id)} aria-label={`End ${s.title}`} title="End this terminal"><Icon name="close" size={10} /></button>
            </div>
          ))}
          <div className="flex-1" />
          <button className="os-btn !px-1.5 !py-0.5 text-[11px]" onClick={() => prefs.set({ fontSize: Math.max(9, prefs.fontSize - 1) })} aria-label="Smaller text">A-</button>
          <button className="os-btn !px-1.5 !py-0.5 text-[11px]" onClick={() => prefs.set({ fontSize: Math.min(24, prefs.fontSize + 1) })} aria-label="Larger text">A+</button>
        </div>
        <ErrorNote error={error} onDismiss={() => setError(null)} />
        <div className="min-h-0 flex-1">
          {backend && activeSession ? (
            <TermView key={active ?? ""} backend={backend} fontSize={prefs.fontSize} />
          ) : (
            <Empty icon="agents" title="Start an agent or a shell" body="Pick one on the left. It runs on your computer in the working folder you chose, and keeps running if you close this window." action={<Starters items={[{ label: "Open a shell", icon: "terminal", primary: true, run: () => void start("shell") }, ...KNOWN.filter((a) => found.has(a.id)).map((a) => ({ label: a.name, run: () => void start(a.id) }))]} />} />
          )}
        </div>
      </section>
    </div>
  );
}
