"use client";

import { memo, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { mdBlocks } from "@/lib/markdown";
import { Icon } from "@/shell/icons";

/** Shared chrome for every app, so twenty modules look like one product
 *  instead of twenty ports. */

export function AppShell({ sidebar, children, toolbar }: { sidebar?: React.ReactNode; children: React.ReactNode; toolbar?: React.ReactNode }) {
  return (
    <div className="flex h-full w-full flex-col overflow-hidden">
      {toolbar && (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-[var(--border)] px-2.5 py-1.5">{toolbar}</div>
      )}
      <div className="app-split flex min-h-0 flex-1">
        {sidebar && <div className="app-sidebar w-52 shrink-0 overflow-y-auto border-r border-[var(--border)] p-2">{sidebar}</div>}
        <div className="min-w-0 flex-1 overflow-hidden">{children}</div>
      </div>
    </div>
  );
}

export function Tabs({ tabs, active, onChange }: { tabs: { id: string; label: string; icon?: string }[]; active: string; onChange: (id: string) => void }) {
  return (
    <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-[var(--border)] px-2 py-1.5">
      {tabs.map((t) => (
        <button
          key={t.id}
          onClick={() => onChange(t.id)}
          className={cn("os-btn shrink-0 !py-1 text-[12px]", active === t.id && "!border-[var(--accent)] !bg-[var(--accent)]/16")}
        >
          {t.icon && <Icon name={t.icon} size={12} className="mr-1 inline-block align-[-1px]" />}
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <div className="os-label mb-1">{label}</div>
      {children}
      {hint && <div className="mt-1 text-[11px] text-[var(--muted)]">{hint}</div>}
    </label>
  );
}

export function Slider({ label, value, min, max, step = 1, onChange, format }: {
  label: string; value: number; min: number; max: number; step?: number;
  onChange: (v: number) => void; format?: (v: number) => string;
}) {
  return (
    <div className="mb-3">
      <div className="mb-1 flex items-baseline justify-between">
        <span className="os-label">{label}</span>
        <span className="tabular-nums text-[11px] text-[var(--muted)]">{format ? format(value) : value}</span>
      </div>
      <input type="range" aria-label={label} min={min} max={max} step={step} value={value}
        onChange={(e) => onChange(Number(e.target.value))} className="w-full accent-[var(--accent)]" />
    </div>
  );
}

export function Toggle({ label, checked, onChange, hint }: { label: string; checked: boolean; onChange: (v: boolean) => void; hint?: string }) {
  return (
    <button onClick={() => onChange(!checked)} className="mb-2 flex w-full items-center gap-2.5 text-left">
      <span className="relative h-5 w-9 shrink-0 rounded-full transition"
        style={{ background: checked ? "var(--accent)" : "color-mix(in srgb, var(--muted) 35%, transparent)" }}>
        <span className="absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all" style={{ left: checked ? 18 : 2 }} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[12.5px]">{label}</span>
        {hint && <span className="block text-[10.5px] text-[var(--muted)]">{hint}</span>}
      </span>
    </button>
  );
}

export function Empty({ icon, title, body, action }: { icon: string; title: string; body?: string; action?: React.ReactNode }) {
  return (
    <div className="grid h-full place-items-center p-6 text-center">
      <div className="max-w-md">
        <div className="empty-art"><Icon name={icon} size={28} /></div>
        <div className="mb-1 text-[14px] font-semibold">{title}</div>
        {body && <div className="mx-auto mb-4 max-w-sm text-[12px] leading-relaxed text-[var(--os-muted)]">{body}</div>}
        {action}
      </div>
    </div>
  );
}

/** What to do on an empty screen: each one does the thing, or writes it in the box ready to send. */
export function Starters({ items, label = "Start with" }: { items: { label: string; icon?: string; primary?: boolean; run: () => void }[]; label?: string }) {
  return (
    <div className="flex flex-wrap justify-center gap-1.5" role="group" aria-label={label}>
      {items.map((i) => (
        <button key={i.label} type="button" className="os-btn starter" data-variant={i.primary ? "primary" : undefined} onClick={i.run}>
          {i.icon && <Icon name={i.icon} size={12} />}{i.label}
        </button>
      ))}
    </div>
  );
}

export function Spinner({ label }: { label?: string }) {
  return (
    <span className="inline-flex items-center gap-2 text-[var(--muted)]">
      <span className="inline-block h-3.5 w-3.5 rounded-full border-2 border-[var(--accent)] border-t-transparent" style={{ animation: "os-spin 700ms linear infinite" }} />
      {label}
    </span>
  );
}

export function ErrorNote({ error, onDismiss }: { error: string | null; onDismiss?: () => void }) {
  if (!error) return null;
  return (
    <div className="mb-2 flex items-start gap-2 rounded-[calc(var(--radius)*0.6)] border border-[var(--danger)] bg-[var(--danger)]/12 p-2.5 text-[12px]">
      <span aria-hidden>!</span>
      <span className="min-w-0 flex-1 break-words">{error}</span>
      {onDismiss && <button onClick={onDismiss} className="shrink-0 opacity-70 hover:opacity-100" aria-label="Dismiss"><Icon name="close" size={11} /></button>}
    </div>
  );
}

/** One block of an answer. Its HTML is a string, so a block that did not change is not touched. */
const MdBlock = memo(function MdBlock({ html }: { html: string }) {
  return <div className="os-md-block" dangerouslySetInnerHTML={{ __html: html }} />;
});

/** Markdown, drawn by lib/markdown.ts: tables, nested and task lists, callouts, formulas and code
 *  with colours. The source is escaped before any tag is added, so model output cannot inject markup.
 *
 *  An answer is drawn again with every word that arrives. Only the block it grows in is: the rest
 *  keep their elements, so a selection or a scrolled table in them survives.
 *
 *  `onToggleTask` makes the task boxes real; it is given the box's place in the source. */
export function Markdown({ text, className, onToggleTask }: { text: string; className?: string; onToggleTask?: (n: number) => void }) {
  const root = useRef<HTMLDivElement>(null);
  const parts = useMemo(() => mdBlocks(text), [text]);
  const live = Boolean(onToggleTask);

  // Each code block gets a Copy button, and each box its switch. Added to the finished elements,
  // because the HTML is the same whether or not somebody can press them.
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    for (const pre of el.querySelectorAll<HTMLElement>(".os-pre:not(:has(> .os-copy))")) {
      const b = document.createElement("button");
      b.type = "button"; b.className = "os-copy"; b.textContent = "Copy"; b.setAttribute("aria-label", "Copy this code");
      pre.append(b);
    }
    for (const box of el.querySelectorAll<HTMLInputElement>("input[data-task]")) box.disabled = !live;
  }, [parts, live]);

  const onClick = (e: React.MouseEvent) => {
    const at = e.target as HTMLElement;
    const copy = at.closest<HTMLElement>(".os-copy");
    if (copy) {
      void copyText(copy.parentElement?.querySelector("code")?.textContent ?? "");
      copy.textContent = "Copied";
      setTimeout(() => { copy.textContent = "Copy"; }, 1400);
      return;
    }
    const box = at.closest<HTMLInputElement>("input[data-task]");
    if (box && onToggleTask) onToggleTask(Number(box.dataset.task));
  };

  return (
    <div ref={root} className={cn("os-md text-[13px] leading-relaxed", className)} onClick={onClick}>
      {parts.map((html, i) => <MdBlock key={i} html={html} />)}
    </div>
  );
}

/** Puts text on the clipboard, also where the page is not allowed the Clipboard API (plain http). */
export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.append(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
}

/** Copy-to-clipboard with the confirmation the user actually needs. */
export function CopyButton({ text, label = "Copy", className }: { text: string; label?: string; className?: string }) {
  const [done, setDone] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  return (
    <button
      className={cn("os-btn !py-1 text-[11px]", className)}
      onClick={async () => {
        await copyText(text);
        setDone(true);
        timer.current = setTimeout(() => setDone(false), 1400);
      }}
    >
      {done ? "Copied" : label}
    </button>
  );
}
