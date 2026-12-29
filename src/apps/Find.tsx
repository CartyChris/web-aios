"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { followTabs } from "@/kernel/follow-tabs";
import { onSavedChange, openFound, searchAll } from "@/kernel/search";
import { bus } from "@/kernel/bus";
import type { AppProps } from "@/kernel/types";
import { KINDS, KIND_LABELS, addRecent, preview, type Hit, type SearchDoc, type SearchKind, type SearchResult } from "@/lib/search-all";
import { cn } from "@/lib/cn";
import { useViewport } from "@/lib/useViewport";
import { Icon } from "@/shell/icons";
import { Marked } from "@/shell/Marked";
import { Empty, Spinner } from "./_ui";

/* Find: one search box over everything saved here. The search is kernel/search.ts, which the
   command palette and agents use too. */

const useRecent = create<{ items: string[]; push: (q: string) => void; clear: () => void }>()(
  persist(
    (set) => ({
      items: [],
      push: (q) => set((s) => ({ items: addRecent(s.items, q) })),
      clear: () => set({ items: [] }),
    }),
    {
      name: "webaios.find.recent.v1", storage: createJSONStorage(() => localStorage),
      merge: (raw, now) => ({ ...now, items: addRecent((raw as { items?: unknown } | null)?.items) }),
    },
  ),
);
followTabs(useRecent);

const SHOWN = 100;
const DEBOUNCE = 120;

const OPERATORS: Array<[string, string]> = [
  ['"red door"', "these words, next to each other"],
  ["-draft", "leave out anything with this word"],
  ["kind:task", "one kind: file, note, chat, task, event, memory, mission, bookmark, app"],
  ["after:2026-12-01", "from that day on. A month or a year works too"],
  ["before:2026-12-01", "earlier than that day"],
  ["kind:trace", "records of agent runs, which are left out otherwise"],
];

const dated = (ms: number) => new Date(ms).toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" });
const facts = (d: SearchDoc) => [KIND_LABELS[d.kind].one, d.when === undefined ? "" : dated(d.when), d.where ?? ""].filter(Boolean).join(" · ");

export default function Find({ args }: AppProps) {
  const { touch } = useViewport();
  const recent = useRecent();
  const [q, setQ] = useState(() => (typeof args?.q === "string" ? args.q : ""));
  const [kind, setKind] = useState<SearchKind | null>(null);
  const [sel, setSel] = useState(0);
  const [found, setFound] = useState<{ q: string; kind: SearchKind | null; r: SearchResult } | null>(null);
  const [failed, setFailed] = useState(false);
  const [changes, setChanges] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // The palette can send a new search to a window that is already open.
  const [seenArgs, setSeenArgs] = useState(args);
  if (args !== seenArgs) {
    setSeenArgs(args);
    if (typeof args?.q === "string") { setQ(args.q); setKind(null); setSel(0); }
  }

  // On a touch screen the keyboard would cover the recent searches before they are seen.
  useEffect(() => { if (!touch) inputRef.current?.focus(); }, [touch, args]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = onSavedChange(() => { clearTimeout(timer); timer = setTimeout(() => setChanges((n) => n + 1), 600); });
    return () => { off(); clearTimeout(timer); };
  }, []);

  useEffect(() => {
    if (!q.trim()) return;
    let on = true;
    const t = setTimeout(() => {
      searchAll(q, { limit: SHOWN, ...(kind ? { kinds: [kind] } : {}) }).then(
        (r) => { if (on) { setFound({ q, kind, r }); setFailed(false); } },
        () => { if (on) setFailed(true); },
      );
    }, DEBOUNCE);
    // An answer to an earlier query that arrives late is dropped.
    return () => { on = false; clearTimeout(t); };
  }, [q, kind, changes]);

  const asking = q.trim() !== "";
  const result = asking ? found?.r ?? null : null;
  const stale = found?.q !== q || found.kind !== kind, waiting = asking && !failed && stale;
  const hits = result?.hits ?? [];
  const at = Math.min(sel, Math.max(0, hits.length - 1));
  const picked: Hit | undefined = hits[at];
  const shownText = useMemo(() => (picked && found ? preview(picked.doc, found.q) : null), [picked, found]);

  useEffect(() => { listRef.current?.querySelector(`[data-i="${at}"]`)?.scrollIntoView({ block: "nearest" }); }, [at]);

  const change = (next: string) => { setQ(next); setSel(0); };
  const open = (hit: Hit | undefined) => {
    if (!hit) return;
    recent.push(q);
    openFound(hit.doc).catch(() => bus.emit("notify", { title: "It could not be opened", body: "Check the connection and try again.", kind: "error" }));
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown") { e.preventDefault(); setSel(Math.min(at + 1, Math.max(0, hits.length - 1))); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setSel(Math.max(at - 1, 0)); }
    // Not while the list still answers an earlier query: it would open the wrong thing.
    else if (e.key === "Enter") { e.preventDefault(); if (!stale) open(picked); }
    else if (e.key === "Escape" && q) { e.preventDefault(); e.stopPropagation(); change(""); }
  };

  const every = result ? Object.values(result.counts).reduce((a, n) => a + n, 0) : 0;
  const chips = result ? KINDS.filter((k) => result.counts[k] || k === kind) : [];
  const count = result ? `${result.total.toLocaleString()} ${result.total === 1 ? "result" : "results"}${result.total > hits.length ? `, the best ${hits.length} shown` : ""}` : "";

  return (
    <div className="flex h-full w-full flex-col overflow-hidden">
      <div className="shrink-0 border-b border-[var(--border)] p-2.5">
        <div className="flex items-center gap-2">
          <Icon name="search" size={15} className="shrink-0 text-[var(--muted)]" />
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => change(e.target.value)}
            onKeyDown={onKey}
            className="os-input min-w-0 flex-1"
            placeholder="Search everything saved here"
            aria-label="Search everything saved here"
            role="combobox"
            aria-expanded={hits.length > 0}
            aria-controls="find-results"
            aria-activedescendant={picked ? `find-hit-${at}` : undefined}
            enterKeyHint="search"
            autoComplete="off"
            spellCheck={false}
          />
          {q && <button className="os-btn shrink-0" onClick={() => { change(""); inputRef.current?.focus(); }}>Clear</button>}
        </div>
        {chips.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Kinds">
            <button className={cn("os-btn !py-1 text-[11.5px]", !kind && "!border-[var(--accent)] !bg-[var(--accent)]/16")} aria-pressed={!kind} onClick={() => { setKind(null); setSel(0); }}>All {every.toLocaleString()}</button>
            {chips.map((k) => (
              <button key={k} className={cn("os-btn !py-1 text-[11.5px]", kind === k && "!border-[var(--accent)] !bg-[var(--accent)]/16")} aria-pressed={kind === k} onClick={() => { setKind(kind === k ? null : k); setSel(0); }}>
                {KIND_LABELS[k].many} {(result?.counts[k] ?? 0).toLocaleString()}
              </button>
            ))}
          </div>
        )}
        <div role="status" className="mt-1.5 text-[11px] text-[var(--muted)] empty:hidden">
          {failed && asking ? "Search could not load. Check the connection, then change the search to try again."
            : waiting && !result ? <Spinner label="Reading what is saved" />
            : result && result.total > 0 ? `${count}${result.partial ? ". Nothing has every word, so these have some of them" : ""}` : null}
        </div>
      </div>

      {!asking ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {recent.items.length > 0 && (
            <div className="mb-4">
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="os-label">Recent searches</span>
                <button className="os-btn !py-1 text-[11px]" onClick={() => recent.clear()}>Clear recent</button>
              </div>
              {recent.items.map((r) => (
                <button key={r} className="os-menu-item flex min-h-[32px] w-full items-center gap-2 rounded-[calc(var(--radius)*0.6)] px-2 text-left text-[13px]" onClick={() => { change(r); inputRef.current?.focus(); }}>
                  <Icon name="clock" size={12} className="shrink-0 text-[var(--muted)]" />
                  <span className="min-w-0 truncate">{r}</span>
                </button>
              ))}
            </div>
          )}
          <div className="mb-1 text-[13px]">Looks inside your files, notes, chats, tasks, events, memories, research, bookmarks and the apps you built. The search runs in this browser.</div>
          <div className="os-label mb-1 mt-4">Narrow a search</div>
          <dl className="text-[12.5px]">
            {OPERATORS.map(([op, what]) => (
              <div key={op} className="flex flex-wrap items-baseline gap-x-3 py-1">
                <dt className="w-36 shrink-0 font-mono text-[12px]">{op}</dt>
                <dd className="min-w-0 flex-1 basis-44 text-[var(--muted)]">{what}</dd>
              </div>
            ))}
          </dl>
        </div>
      ) : result && hits.length === 0 && !waiting ? (
        <Empty icon="search" title="Nothing found" body="Try fewer words, or the start of one. Filters such as kind: and after: narrow the search too." />
      ) : (
        <div className="flex min-h-0 flex-1">
          <div ref={listRef} id="find-results" role="listbox" aria-label="Results" className="min-w-0 flex-1 overflow-y-auto p-1.5">
            {hits.map((h, i) => (
              <div key={h.doc.id} data-i={i} className={cn("flex items-center gap-2 rounded-[calc(var(--radius)*0.6)] pr-2", i === at && "bg-[var(--accent)]/16 ring-1 ring-inset ring-[var(--accent)]/45")}>
                <button id={`find-hit-${i}`} role="option" aria-selected={i === at} tabIndex={-1} onClick={() => setSel(i)} onDoubleClick={() => open(h)} className="os-menu-item flex min-w-0 flex-1 gap-2.5 rounded-[calc(var(--radius)*0.6)] px-2.5 py-2 text-left">
                  <Icon name={KIND_LABELS[h.doc.kind].icon} size={14} className="mt-0.5 shrink-0 text-[var(--muted)]" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium"><Marked of={h.title} /></span>
                    {h.snippet.text && <span className="line-clamp-2 break-words text-[12px]"><Marked of={h.snippet} /></span>}
                    <span className="block truncate text-[11px] text-[var(--muted)]">{facts(h.doc)}</span>
                  </span>
                </button>
                {i === at && <button className="os-btn shrink-0 !py-1 text-[11.5px]" aria-label={`Open ${h.doc.title}`} onClick={() => open(h)}>Open</button>}
              </div>
            ))}
          </div>
          {picked && shownText && (
            // Only where there is room for both. The row itself has an Open button.
            <section aria-label="Preview" className="hidden w-1/2 min-w-0 flex-col border-l border-[var(--border)] @min-[680px]:flex">
              <div className="flex shrink-0 items-start gap-2 border-b border-[var(--border)] p-2.5">
                <div className="min-w-0 flex-1">
                  <div className="break-words text-[13px] font-medium">{picked.doc.title}</div>
                  <div className="break-words text-[11px] text-[var(--muted)]">{facts(picked.doc)}</div>
                </div>
                <button className="os-btn shrink-0" onClick={() => open(picked)}>Open</button>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap break-words p-3 text-[12.5px] leading-relaxed">
                {shownText.text ? <Marked of={shownText} /> : <span className="text-[var(--muted)]">Nothing to read in this one.</span>}
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
