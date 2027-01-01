"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { followTabs } from "@/kernel/follow-tabs";
import { useVFS, vfsSaved, NOT_SAVED } from "@/kernel/vfs";
import { bus } from "@/kernel/bus";
import { registerContextTarget } from "@/kernel/ctxmenu";
import { complete } from "@/lib/shellparse";
import { runLine, newShell, parseBudget, searchHistory, COMMANDS, type Result, type RunInfo, type ShellEntry, type ShellHost, type ShellState } from "@/lib/shell-run";
import { TUNABLE, coerceTuning } from "@/lib/sysupdate";
import { planTrash, isTrashed } from "@/lib/vfsops";
import { useWM } from "@/kernel/wm";
import { unpricedNow } from "@/kernel/ai-spend";
import { useSettings } from "@/kernel/settings";
import { listRepos, openFromGitHub } from "@/kernel/repos";
import { APPS, getApp } from "@/kernel/registry";
import { PROFILES } from "@/kernel/profiles";
import { WALLPAPERS, type WallpaperId } from "@/kernel/themes";
import { allThemes } from "@/kernel/customthemes";
import { ask } from "@/lib/useAI";
import type { AppProps } from "@/kernel/types";
import { bytes } from "@/lib/format";

/** Terminal — a real shell over the OS, not a decorative prompt.
 *
 *  Commands reach the same stores every app uses, so `write`, `open`, `theme`
 *  and `profile` genuinely change the running system. `ask` pipes a prompt to
 *  the current model, which makes the terminal the fastest AI surface here.
 *
 *  The grammar is lib/shellparse.ts; expansion, redirects, scripts and every
 *  command that only needs files and text are lib/shell-run.ts. This file lends
 *  them the stores and draws the result. */
interface Line { kind: "in" | "out" | "err" | "sys"; text: string; id?: symbol }
type SetLines = (update: (l: Line[]) => Line[]) => void;
/** A loop can print thousands of lines; only the newest are kept on screen. */
const MAX_LINES = 2000;
/** How much piped text goes to the model. */
const MAX_CONTEXT = 30_000;

/** Command history survives a reload — the thing a shell user misses first. */
const useTermHistory = create<{ items: string[]; push: (l: string) => void; clear: () => void }>()(
  persist(
    (set) => ({
      items: [],
      // Newest first; an immediate repeat is not stored twice.
      push: (l) => set((s) => ({ items: s.items[0] === l ? s.items : [l, ...s.items].slice(0, 500) })),
      clear: () => set({ items: [] }),
    }),
    { name: "webaios.terminal.history.v1", storage: createJSONStorage(() => localStorage) },
  ),
);
followTabs(useTermHistory);

const listEntries = (): ShellEntry[] => Object.values(useVFS.getState().nodes).map((n) => ({ path: n.path, dir: n.kind === "dir", size: n.size }));

/** The commands that reach the rest of the system. A throw becomes an error line. */
async function appCommand(name: string, args: string[], stdin: string | null, signal: AbortSignal, info: RunInfo, setLines: SetLines): Promise<Result | null> {
  const out = (text: string): Result => ({ out: text && `${text}\n`, err: "", code: 0 });
  const note = (text: string): Result => ({ out: "", err: "", code: 0, note: text });
  const fail = (err: string): Result => ({ out: "", err, code: 1 });
  const settings = useSettings.getState();
  const rest = args.join(" ");

  switch (name) {
    case "find": {
      const hits = useVFS.getState().search(rest).filter((h) => !isTrashed(h.path));
      if (!hits.length) return { ...out(info.screen ? "no matches" : ""), code: 1 };
      return out(hits.map((h) => (info.screen ? `${h.path}  (${bytes(h.size)})` : h.path)).join("\n"));
    }
    case "du": {
      const u = useVFS.getState().usage();
      return out(`${u.count} files, ${bytes(u.bytes)} used in browser storage`);
    }
    case "history": {
      if (args[0] === "-c") { useTermHistory.getState().clear(); return note("history cleared"); }
      const items = [...useTermHistory.getState().items].reverse();
      return out(items.length ? items.map((h, i) => `${String(i + 1).padStart(4)}  ${h}`).join("\n") : "(no history)");
    }
    case "ai": {
      // A plain, persona-free answer that pipes well: `cat notes/x.md | ai summarize`.
      if (!rest && stdin === null) return fail("usage: ai <prompt>   (or pipe text in: cat file | ai summarize)");
      const res = await ask({
        messages: [{ role: "user", content: stdin !== null ? `${rest || "Summarize this."}\n\n---\n\n${stdin.slice(0, MAX_CONTEXT)}` : rest }],
        system: "You are answering inside a terminal. Reply in plain text with no markdown formatting, as briefly as the question allows.",
        persona: false,
        maxTokens: 1200,
        signal,
      });
      const cut = stdin !== null && stdin.length > MAX_CONTEXT;
      return { ...out(res.text.trim() || "(empty reply)"), ...(cut ? { note: "Only the first 30,000 characters were sent." } : {}) };
    }
    case "ask": {
      if (!rest) return fail("usage: ask <prompt>");
      if (!info.screen) return out((await ask({ messages: [{ role: "user", content: rest }], signal })).text);
      const id = Symbol();
      const show = (text: string) => { if (!signal.aborted) setLines((l) => l.map((x) => (x.id === id ? { ...x, text } : x))); };
      setLines((l) => [...l, { kind: "out", text: "", id }]);
      const res = await ask({ messages: [{ role: "user", content: rest }], onDelta: (_d, full) => show(full), signal });
      show(res.text);
      return out("");
    }
    case "apps": return out(APPS.map((a) => `${a.id.padEnd(13)} ${a.name.padEnd(18)} ${a.description}`).join("\n"));
    case "open": {
      const app = getApp(args[0] ?? "");
      if (!app) return fail(`unknown app "${args[0] ?? ""}". Try \`apps\`.`);
      const prompt = args.slice(1).join(" ");
      useWM.getState().open(app.id, { title: app.name, icon: app.icon, size: app.defaultSize, singleton: app.singleton, args: prompt ? { prompt } : undefined });
      return note(`opened ${app.name}`);
    }
    case "close": {
      const app = getApp(args[0] ?? "");
      if (!app) return fail(`unknown app "${args[0] ?? ""}"`);
      useWM.getState().closeApp(app.id);
      return note(`closed ${app.name}`);
    }
    case "repo": {
      const [verb, address, branch] = args;
      if (!verb) {
        const rows = await listRepos();
        return out(rows.length ? rows.map((r) => `${r.id.padEnd(40)} ${r.manifest.files.length} files${r.changed ? `, ${r.changed} changed` : ""}`).join("\n") : "no projects here. Try: repo open owner/name");
      }
      if (verb !== "open" || !address || args.length > 3) return fail("usage: repo   or   repo open owner/name [branch]");
      const { id, existed } = await openFromGitHub(address, branch);
      if (signal.aborted) return out("");
      const app = getApp("ide"), wm = useWM.getState();
      if (!app) return fail("Code Studio is not here");
      const there = wm.windows.find((w) => w.appId === "ide" && w.args?.repo === id && w.args.path === undefined);
      if (there) wm.restore(there.id); else wm.open("ide", { title: app.name, icon: app.icon, size: app.defaultSize, args: { repo: id }, forceNew: true });
      bus.emit("shell:show-app", { appId: "ide" });
      return note(existed ? `opened ${id}, the copy that was here with its changes` : `opened ${id}`);
    }
    case "windows": {
      const { windows } = useWM.getState();
      return out(windows.length ? windows.map((w) => `${w.icon} ${w.title.padEnd(24)} ws${w.workspace}  ${w.state}`).join("\n") : "no windows open");
    }
    case "profile":
      if (!args[0]) return out(PROFILES.map((p) => `${p.id.padEnd(12)} ${p.name.padEnd(22)} ${p.lineage}`).join("\n"));
      if (!PROFILES.some((p) => p.id === args[0])) return fail(`unknown profile "${args[0]}"`);
      settings.applyProfile(args[0]);
      return note(`applied profile ${args[0]}`);
    case "theme":
      if (!args[0]) return out(allThemes().map((t) => `${t.id.padEnd(12)} ${t.name}`).join("\n"));
      if (!allThemes().some((t) => t.id === args[0])) return fail(`unknown theme "${args[0]}"`);
      settings.applyTheme(args[0]);
      return note(`applied theme ${args[0]}`);
    case "wallpaper":
      if (!args[0]) return out(WALLPAPERS.map((w) => `${w.id.padEnd(12)} ${w.name}`).join("\n"));
      if (!WALLPAPERS.some((w) => w.id === args[0])) return fail(`unknown wallpaper "${args[0]}"`);
      settings.set("wallpaper", args[0] as WallpaperId);
      return note(`wallpaper: ${args[0]}`);
    case "set": {
      const current = settings as unknown as Record<string, unknown>;
      const [key, ...v] = args;
      const known = TUNABLE.find((t) => t.key === key);
      if (key && !known) return fail(`${key} cannot be changed here. Type \`set\` to see what can.`);
      if (!v.length) return out(TUNABLE.filter((t) => !key || t.key === key).map((t) => `${t.key.padEnd(18)} ${String(current[t.key]).padEnd(10)} ${t.label}`).join("\n"));
      // The same allowlist and limits a system update has, so `ai` and its keys are out of reach.
      const c = coerceTuning(key, v.join(" "));
      if (!c) return fail(`${key} takes ${known?.kind === "boolean" ? "true or false" : known?.kind === "enum" ? known.options?.join(", ") : `a number from ${known?.min} to ${known?.max}`}`);
      settings.patch({ [c.key]: c.value } as never);
      return note(`${c.key} = ${String(c.value)}`);
    }
    case "model":
      if (!args[0]) return out(`model = ${settings.ai.model}`);
      settings.setAI("model", args[0]);
      return note(`model = ${args[0]}`);
    case "provider":
      if (!args[0]) return out(`provider = ${settings.ai.provider}`);
      settings.setAI("provider", args[0]);
      return note(`provider = ${args[0]}`);
    case "budget": {
      const { spentUsd, budgetUsd } = settings.ai;
      // An older version could save a limit that is not a number.
      const limit = budgetUsd > 0 ? `of $${budgetUsd.toFixed(2)}` : "(no limit)";
      if (!args.length) return out([`spent $${(spentUsd || 0).toFixed(4)} ${limit}`, unpricedNow()].filter(Boolean).join("\n"));
      const usd = parseBudget(rest);
      if (usd === null) return fail(`"${rest}" is not an amount. Use dollars, like 5 or $5.`);
      settings.setAI("budgetUsd", usd);
      return note(usd > 0 ? `budget = $${usd}` : "budget = $0 (no limit)");
    }
    case "clear": setLines(() => []); return out("");
    case "whoami": return out("you — everything here runs in your browser");
    case "export": return out(settings.exportProfile());
    case "reset":
      if (args[0] !== "--yes" || !info.typed) return fail("This resets all personalization. Type `reset --yes` at the prompt to confirm.");
      settings.reset();
      return note("settings reset to defaults");
    default: return null;
  }
}

/** The files, the clock and the screen, as lib/shell-run.ts wants them. */
function makeHost(setLines: SetLines): { host: ShellHost; changed: () => boolean } {
  let changed = false, stamp = 0;
  const vfs = () => { changed = true; return useVFS.getState(); };
  const host: ShellHost = {
    entries: listEntries,
    read: (p) => { const n = useVFS.getState().read(p); return n && n.kind !== "dir" ? n.content : null; },
    write: (p, content) => { vfs().write(p, content, { appId: "terminal" }); },
    mkdir: (p) => vfs().mkdir(p),
    move: (from, to) => { if (!vfs().rename(from, to)) throw new Error(`${from} could not be moved to ${to}`); },
    copy: (from, to) => {
      const n = vfs().read(from);
      if (!n) return;
      const mime = n.mime;
      useVFS.getState().write(to, n.content, { mime, ...(n.provenance ? { provenance: n.provenance } : {}) });
      // A mark carried over reads as untouched model work; a second, unmarked write says it was edited.
      if (n.provenance?.editedAt) useVFS.getState().write(to, n.content, { mime });
    },
    trash: (p) => {
      // Two removals in the same millisecond need two trash entries.
      stamp = Math.max(Date.now(), stamp + 1);
      const plan = planTrash(Object.keys(vfs().nodes), p, stamp);
      if (!plan.ok) return plan.reason;
      for (const [a, b] of plan.pairs) useVFS.getState().rename(a, b);
      return null;
    },
    run: (name, argv, stdin, signal, info) => appCommand(name, argv, stdin, signal, info, setLines),
    print: (text, kind) => setLines((l) => [...l, { kind, text }]),
    now: () => Date.now(),
    sleep: (ms) => new Promise((done) => { setTimeout(done, ms); }),
  };
  return { host, changed: () => changed };
}

export default function Terminal({}: AppProps) {
  const [lines, setAllLines] = useState<Line[]>([
    { kind: "sys", text: "Web-AIOS shell. Type `help` for commands." },
  ]);
  const [input, setInput] = useState("");
  const history = useTermHistory((st) => st.items);
  const pushHistory = useTermHistory((st) => st.push);
  const [histIdx, setHistIdx] = useState(-1);
  /** Ctrl+R: the match on show; the input then holds what to look for. */
  const [search, setSearch] = useState<{ at: number } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [cwd, setCwd] = useState("/");
  const [busy, setBusy] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  /** Folder and variables, for as long as the window is open. */
  const shellRef = useRef<ShellState | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => { endRef.current?.scrollIntoView({ block: "end" }); }, [lines]);

  // Closing the window stops what it was running.
  useEffect(() => () => { abortRef.current?.abort(); }, []);

  const setLines = useCallback<SetLines>((update) => { setAllLines((l) => update(l).slice(-MAX_LINES)); }, []);
  const print = useCallback((text: string, kind: Line["kind"] = "out") => { setLines((l) => [...l, { kind, text }]); }, [setLines]);

  const run = useCallback(async (raw: string) => {
    const line = raw.trim();
    if (!line || abortRef.current) return;
    print(`${cwd} $ ${line}`, "in");
    pushHistory(line);
    setHistIdx(-1);
    const ctrl = new AbortController();
    const shell = shellRef.current ?? newShell();
    shellRef.current = shell;
    abortRef.current = ctrl;
    setBusy(true);
    const { host, changed } = makeHost(setLines);
    await runLine(line, shell, host, ctrl.signal);
    // A write to full storage does not fail by itself.
    if (changed() && !vfsSaved()) print(NOT_SAVED, "err");
    abortRef.current = null;
    setCwd(shell.cwd);
    setBusy(false);
  }, [cwd, print, pushHistory, setLines]);

  const tabComplete = useCallback(() => {
    const paths = listEntries().filter((e) => !isTrashed(e.path)).map((e) => (e.dir ? `${e.path}/` : e.path));
    const c = complete(input, COMMANDS, paths, cwd);
    if (c.options.length > 1) print(c.options.join("   "), "sys");
    setInput(c.line);
  }, [input, cwd, print]);

  const match = search ? history[search.at] : undefined;

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const ctrl = e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey ? e.key.toLowerCase() : "";
    if (ctrl === "c") {
      if (busy) { abortRef.current?.abort(); return; }
      const box = e.currentTarget;
      // With text selected, Ctrl+C is copy on Windows and Linux.
      if (window.getSelection()?.toString() || box.selectionStart !== box.selectionEnd) return;
      e.preventDefault();
      if (!search) print(`${cwd} $ ${input}^C`, "in");
      setSearch(null); setInput(""); setHistIdx(-1);
      return;
    }
    if (ctrl === "l") { e.preventDefault(); setLines(() => []); return; }
    // Kept from the browser even while busy: there it reloads the page.
    if (ctrl === "r") {
      e.preventDefault();
      if (busy) return;
      if (!search) { setSearch({ at: searchHistory(history, input) }); return; }
      const next = searchHistory(history, input, search.at + 1);
      if (next >= 0) setSearch({ at: next });
      return;
    }
    if (busy) { if (e.key === "Tab") e.preventDefault(); return; }
    if (search) {
      if (e.key === "Enter") { e.preventDefault(); setSearch(null); setInput(""); if (match) void run(match); }
      else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setSearch(null); setInput(""); }
      else if (["Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) { e.preventDefault(); setSearch(null); setInput(match ?? input); }
      return;
    }
    if (e.key === "Enter") { void run(input); setInput(""); }
    else if (e.key === "Tab") { e.preventDefault(); tabComplete(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); const n = Math.min(histIdx + 1, history.length - 1); if (n >= 0) { setHistIdx(n); setInput(history[n]); } }
    else if (e.key === "ArrowDown") { e.preventDefault(); const n = Math.max(-1, histIdx - 1); setHistIdx(n); setInput(n >= 0 ? history[n] : ""); }
  };

  /* Right-click: copy (selection, or all output), paste, clear. */
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    return registerContextTarget(el, () => ({
      id: "terminal",
      entries: [
        { id: "copy", label: "Copy output", icon: "copy", run: () => {
          const sel = window.getSelection()?.toString();
          const text = sel || lines.map((l) => l.text).join("\n");
          navigator.clipboard.writeText(text).then(
            () => bus.emit("notify", { title: sel ? "Selection copied" : "Terminal output copied", kind: "success" }),
            () => bus.emit("notify", { title: "The browser refused clipboard access", kind: "warn" }),
          );
        } },
        { id: "paste", label: "Paste", icon: "claim", run: () => {
          navigator.clipboard.readText().then(
            (t) => { setInput((v) => v + t.replace(/\r?\n/g, " ")); inputRef.current?.focus(); },
            () => bus.emit("notify", { title: "The browser refused clipboard access — use the keyboard shortcut", kind: "warn" }),
          );
        } },
        { id: "clear", label: "Clear", icon: "close", run: () => setLines(() => []) },
      ],
    }));
  }, [lines, setLines]);

  return (
    <div
      ref={rootRef}
      className="flex h-full flex-col font-[family-name:var(--font-mono)] text-[12.5px]"
      onClick={() => { if (!window.getSelection()?.toString()) inputRef.current?.focus(); }}
    >
      <div className="min-h-0 flex-1 overflow-y-auto p-2.5 leading-relaxed">
        {lines.map((l, i) => (
          <pre
            key={i}
            className="whitespace-pre-wrap break-words"
            style={{ color: l.kind === "err" ? "var(--os-danger)" : l.kind === "in" ? "var(--accent)" : l.kind === "sys" ? "var(--muted)" : "inherit" }}
          >
            {l.text}
          </pre>
        ))}
        <div ref={endRef} />
      </div>
      {search && (
        <div role="status" className="shrink-0 truncate border-t border-[var(--border)] px-2.5 py-1 text-[var(--muted)]">
          {match ?? (input ? "No match in history" : "Type to search history")}
        </div>
      )}
      <div className="flex shrink-0 items-center gap-2 border-t border-[var(--border)] px-2.5 py-2">
        <span className="shrink-0 text-[var(--accent-ink)]">{search ? "search:" : `${cwd} $`}</span>
        <input
          ref={inputRef}
          value={input}
          onChange={(e) => { setInput(e.target.value); if (search) setSearch({ at: searchHistory(history, e.target.value) }); }}
          onKeyDown={onKey}
          // Not disabled: a disabled box loses the focus and never hears Ctrl+C.
          readOnly={busy}
          spellCheck={false}
          autoCapitalize="none"
          autoCorrect="off"
          aria-label={search ? "Search command history" : "Terminal command"}
          className="flex-1 bg-transparent outline-none read-only:opacity-50"
          style={{ fontSize: 16 }}
          placeholder={busy ? "working…" : ""}
        />
        {busy && <button type="button" className="os-btn min-h-[28px] shrink-0" onClick={() => abortRef.current?.abort()}>Stop</button>}
      </div>
    </div>
  );
}
