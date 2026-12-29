"use client";

import { useState } from "react";
import type { CondRule, Look } from "@/lib/office/sheetcond";
import { addr } from "@/lib/office/formula";
import { Icon } from "@/shell/icons";

/* The rows that open under the Sheets toolbar: colours, and rules that colour
   cells by their value. A row rather than a floating menu, because the toolbar
   scrolls sideways on a phone and would cut a menu off. */

/** A rule before it is told which cells it covers. */
export type RuleDraft =
  | { kind: "gt" | "lt"; a: number; bg: string; color?: string }
  | { kind: "between"; a: number; b: number; bg: string; color?: string }
  | { kind: "text"; text: string; bg: string; color?: string }
  | { kind: "scale"; lo: string; mid?: string; hi: string };

export function Swatches({ label, colors, current, onPick }: { label: string; colors: Array<[string, string]>; current: string | undefined; onPick: (c: string | undefined) => void }) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-[var(--border)] px-2 py-1" role="group" aria-label={label}>
      <span className="mr-1 text-[11px] text-[var(--muted)]">{label}</span>
      {colors.map(([value, name]) => (
        <button
          key={name}
          type="button"
          className="os-btn min-h-7 min-w-7 !px-1 text-[11px]"
          style={value ? { background: value } : undefined}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onPick(value || undefined)}
          aria-label={`${label}: ${name}`}
          aria-pressed={(current ?? "") === value}
          title={name}
        >
          {(current ?? "") === value ? <Icon name="check" size={12} style={value ? { color: "#111" } : undefined} /> : value ? null : name}
        </button>
      ))}
    </div>
  );
}

const LOOKS: Array<[string, Look & { bg: string }]> = [["Green", { bg: "#d3f9d8", color: "#1b5e20" }], ["Red", { bg: "#ffe3e3", color: "#9c0006" }], ["Yellow", { bg: "#fff3bf", color: "#7f6000" }], ["Blue", { bg: "#d0ebff", color: "#0b4a7a" }]];
const SCALES: Array<[string, { lo: string; mid?: string; hi: string }]> = [["White to green", { lo: "#ffffff", hi: "#63be7b" }], ["White to red", { lo: "#ffffff", hi: "#f8696b" }], ["Red, yellow, green", { lo: "#f8696b", mid: "#ffeb84", hi: "#63be7b" }], ["Green, yellow, red", { lo: "#63be7b", mid: "#ffeb84", hi: "#f8696b" }]];
const KINDS: Array<[CondRule["kind"], string]> = [["gt", "Greater than"], ["lt", "Less than"], ["between", "Between"], ["text", "Text contains"], ["scale", "Colour scale"]];

const describe = (q: CondRule): string => {
  const at = `${addr(q.c1, q.r1)}:${addr(q.c2, q.r2)}`;
  return q.kind === "gt" ? `${at} greater than ${q.a}` : q.kind === "lt" ? `${at} less than ${q.a}` : q.kind === "between" ? `${at} from ${q.a} to ${q.b}` : q.kind === "text" ? `${at} contains "${q.text}"` : `${at} colour scale`;
};

export function RulesPanel({ rules, target, onAdd, onRemove }: { rules: CondRule[]; target: string; onAdd: (d: RuleDraft) => void; onRemove: (i: number) => void }) {
  const [kind, setKind] = useState<CondRule["kind"]>("gt");
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [text, setText] = useState("");
  const [look, setLook] = useState(0);
  const [scale, setScale] = useState(0);
  const na = Number(a), nb = Number(b), okA = a.trim() !== "" && Number.isFinite(na), okB = b.trim() !== "" && Number.isFinite(nb);
  const paint = LOOKS[look][1];
  const draft: RuleDraft | null = kind === "scale" ? { kind, ...SCALES[scale][1] }
    : kind === "text" ? (text ? { kind, text, ...paint } : null)
    : kind === "between" ? (okA && okB ? { kind, a: Math.min(na, nb), b: Math.max(na, nb), ...paint } : null)
    : okA ? { kind, a: na, ...paint } : null;
  return (
    <div className="flex max-h-[40%] shrink-0 flex-col gap-1 overflow-y-auto border-b border-[var(--border)] px-2 py-1.5 text-[11.5px]" role="group" aria-label="Colour cells by value" data-sheet-rules>
      <form className="flex flex-wrap items-center gap-1" onSubmit={(e) => { e.preventDefault(); if (draft) onAdd(draft); }}>
        <select className="os-input !w-auto !py-0.5 text-[11.5px]" value={kind} onChange={(e) => setKind(e.target.value as CondRule["kind"])} aria-label="Rule">
          {KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        {(kind === "gt" || kind === "lt" || kind === "between") && <input className="os-input !w-20 !py-0.5 text-[11.5px]" inputMode="decimal" value={a} onChange={(e) => setA(e.target.value)} aria-label={kind === "between" ? "Lowest value" : "Value"} placeholder={kind === "between" ? "From" : "Value"} />}
        {kind === "between" && <input className="os-input !w-20 !py-0.5 text-[11.5px]" inputMode="decimal" value={b} onChange={(e) => setB(e.target.value)} aria-label="Highest value" placeholder="To" />}
        {kind === "text" && <input className="os-input !w-32 !py-0.5 text-[11.5px]" value={text} maxLength={200} onChange={(e) => setText(e.target.value)} aria-label="Text to look for" placeholder="Text" />}
        {kind === "scale" ? (
          <select className="os-input !w-auto !py-0.5 text-[11.5px]" value={scale} onChange={(e) => setScale(Number(e.target.value))} aria-label="Colours of the scale">
            {SCALES.map(([l], i) => <option key={l} value={i}>{l}</option>)}
          </select>
        ) : (
          <select className="os-input !w-auto !py-0.5 text-[11.5px]" value={look} onChange={(e) => setLook(Number(e.target.value))} aria-label="Colour">
            {LOOKS.map(([l], i) => <option key={l} value={i}>{l}</option>)}
          </select>
        )}
        <button type="submit" className="os-btn min-h-7 !py-0.5 text-[11.5px]" data-variant="primary" disabled={!draft}>Add to {target}</button>
      </form>
      {rules.map((q, i) => (
        <div key={i} className="flex items-center gap-1.5">
          <span className="h-4 w-4 shrink-0 rounded-sm border border-[var(--border)]" style={{ background: q.kind === "scale" ? `linear-gradient(90deg, ${[q.lo, q.mid, q.hi].filter(Boolean).join(", ")})` : q.bg }} aria-hidden />
          <span className="min-w-0 truncate">{describe(q)}</span>
          <button type="button" className="os-btn min-h-7 min-w-7 !px-1 !py-0" onClick={() => onRemove(i)} aria-label={`Remove rule: ${describe(q)}`} title="Remove rule"><Icon name="trash" size={12} /></button>
        </div>
      ))}
      <span className="text-[var(--muted)]">{rules.length ? "Rules are kept in Excel files (.xlsx), but not in .ods files." : "No rules on this sheet yet. The first rule that matches a cell sets its colour."}</span>
    </div>
  );
}
