"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { useVFS } from "@/kernel/vfs";
import { bridgeFetch, useBridge } from "@/kernel/bridge";
import { bus } from "@/kernel/bus";
import { planSync, safeRelPath, type BaseEntry, type SideFile, type SyncAction } from "@/lib/sync-plan";
import { Toggle, Spinner } from "./_ui";

/* Desktop sync (Bridge app, Sync tab): a folder in this OS and a folder in the bridge's
   workspace on the person's computer kept the same, two ways (lib/sync-plan.ts decides).
   It never deletes on either side. */

interface SyncPrefs {
  local: string;
  remote: string;
  auto: boolean;
  /** Per pair "local|remote": what both sides held when they last agreed. */
  bases: Record<string, Record<string, BaseEntry>>;
  last: Record<string, number>;
  set: (p: Partial<Omit<SyncPrefs, "set">>) => void;
}
const useSyncPrefs = create<SyncPrefs>()(
  persist(
    (set) => ({ local: "/documents", remote: "Web-AIOS", auto: false, bases: {}, last: {}, set: (p) => set(p) }),
    {
      name: "webaios.bridgesync.v1",
      storage: createJSONStorage(() => localStorage),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<SyncPrefs>;
        return {
          ...current,
          local: typeof p.local === "string" && p.local.startsWith("/") ? p.local : current.local,
          remote: typeof p.remote === "string" && safeRelPath(p.remote) ? p.remote : current.remote,
          auto: p.auto === true,
          bases: p.bases && typeof p.bases === "object" ? p.bases : {},
          last: p.last && typeof p.last === "object" ? p.last : {},
        };
      },
    },
  ),
);

async function sha32(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

export function BridgeSync() {
  const nodes = useVFS((s) => s.nodes);
  const prefs = useSyncPrefs();
  const root = useBridge((s) => s.info?.root ?? "");
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<string[]>([]);
  const dirs = useMemo(() => ["/", ...Object.values(nodes).filter((n) => n.kind === "dir").map((n) => n.path).sort()], [nodes]);
  const key = `${prefs.local}|${prefs.remote}`;

  const syncNow = useCallback(async () => {
    const { local, remote, bases } = useSyncPrefs.getState();
    if (!safeRelPath(remote)) { setLog(["The computer folder must be a plain name like Web-AIOS or notes/work."]); return; }
    setBusy(true);
    const lines: string[] = [];
    try {
      const prefix = local === "/" ? "/" : `${local.replace(/\/+$/, "")}/`;
      const vfs = useVFS.getState();
      const localFiles: SideFile[] = await Promise.all(
        Object.values(vfs.nodes)
          .filter((n) => n.kind === "file" && n.path.startsWith(prefix))
          .map(async (n) => ({ path: n.path.slice(prefix.length), sha: await sha32(n.content) })),
      );
      const remoteDir = `sync/${remote}`;
      const tr = await bridgeFetch(`/tree?path=${encodeURIComponent(remoteDir)}`);
      const tree = (await tr.json()) as { entries?: Array<{ path: string; dir: boolean; sha?: string }>; error?: string };
      if (!tr.ok) throw new Error(tree.error ?? `tree ${tr.status}`);
      const remoteFiles: SideFile[] = (tree.entries ?? []).filter((e) => !e.dir).map((e) => ({ path: e.path, sha: e.sha }));
      const plan = planSync(localFiles, remoteFiles, bases[key] ?? {});

      const pull = async (rel: string, to: string) => {
        const r = await bridgeFetch(`/read?path=${encodeURIComponent(`${remoteDir}/${rel}`)}`);
        const j = (await r.json()) as { content?: string; error?: string };
        if (!r.ok) throw new Error(j.error ?? `read ${rel}`);
        vfs.write(prefix + to, j.content ?? "");
      };
      const push = async (rel: string) => {
        const content = vfs.read(prefix + rel)?.content ?? "";
        const r = await bridgeFetch("/write", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: `${remoteDir}/${rel}`, content }) });
        if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `write ${rel}`);
      };
      const done: SyncAction[] = [];
      for (const a of plan.actions) {
        if (a.kind === "push") { await push(a.path); lines.push(`sent      ${a.path}`); }
        else if (a.kind === "pull") { await pull(a.path, a.path); lines.push(`received  ${a.path}`); }
        else if (a.kind === "conflict" && a.copyPath) { await pull(a.path, a.copyPath); await push(a.path); lines.push(`both kept ${a.path}  (computer's copy: ${a.copyPath})`); }
        else if (a.kind === "too-large") lines.push(`skipped   ${a.path}  (over 5 MB)`);
        done.push(a);
      }
      useSyncPrefs.getState().set({ bases: { ...useSyncPrefs.getState().bases, [key]: plan.nextBase }, last: { ...useSyncPrefs.getState().last, [key]: Date.now() } });
      lines.unshift(`${done.filter((a) => a.kind !== "too-large").length} changed, ${plan.inSync} already the same.`);
      if (done.length) bus.emit("notify", { title: "Synced with your computer", body: lines[0], kind: "success" });
    } catch (e) {
      lines.unshift(`Stopped: ${e instanceof Error ? e.message : String(e)}. Nothing after this point was changed; run it again.`);
    } finally {
      setLog(lines);
      setBusy(false);
    }
  }, [key]);

  // "Every minute while this window is open": an interval owned by the effect.
  useEffect(() => {
    if (!prefs.auto) return;
    const t = setInterval(() => { void syncNow(); }, 60_000);
    return () => clearInterval(t);
  }, [prefs.auto, syncNow]);

  const last = prefs.last[key];
  return (
    <div className="max-w-2xl" data-bridge-sync>
      <div className="os-card mb-3">
        <div className="mb-2 text-[13px] font-medium">Keep a folder the same here and on your computer</div>
        <div className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2 text-[12px]">
          <label htmlFor="sync-local" className="text-[var(--muted)]">Here</label>
          <select id="sync-local" className="os-input !py-1 text-[12px]" value={prefs.local} onChange={(e) => prefs.set({ local: e.target.value })}>
            {dirs.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
          <label htmlFor="sync-remote" className="text-[var(--muted)]">On your computer</label>
          <div className="flex items-center gap-1 text-[11.5px]">
            <code className="shrink-0 truncate text-[var(--muted)]" title={root}>{root ? `${root}/sync/` : "workspace/sync/"}</code>
            <input id="sync-remote" className="os-input min-w-0 flex-1 !py-1 text-[12px]" value={prefs.remote} onChange={(e) => prefs.set({ remote: e.target.value })} spellCheck={false} />
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button className="os-btn !py-1 text-[12px]" data-variant="primary" onClick={() => void syncNow()} disabled={busy} data-sync-now>{busy ? "Syncing..." : "Sync now"}</button>
          {busy && <Spinner />}
          <span className="text-[11px] text-[var(--muted)]">{last ? `Last synced ${new Date(last).toLocaleTimeString()}` : "Not synced yet"}</span>
        </div>
        <div className="mt-2"><Toggle label="Sync every minute while this window is open" checked={prefs.auto} onChange={(v) => prefs.set({ auto: v })} /></div>
        <p className="mt-2 text-[11.5px] leading-relaxed text-[var(--muted)]">
          Changes cross in both directions. If a file changed on both sides, both versions are kept and the computer&apos;s
          arrives beside yours as &quot;(from computer)&quot;. Sync never deletes anything: remove a file on both sides yourself.
        </p>
      </div>
      {log.length > 0 && (
        <pre className="max-h-72 overflow-auto rounded-[var(--radius)] border border-[var(--border)] p-2.5 font-[family-name:var(--font-mono)] text-[11px] leading-relaxed" data-sync-log>{log.join("\n")}</pre>
      )}
    </div>
  );
}
