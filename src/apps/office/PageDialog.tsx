"use client";

import { useState } from "react";
import { useViewport } from "@/lib/useViewport";
import { MAX_MARGIN, PAPERS, SIDES, parsePage, type PageSetup, type Paper } from "@/lib/office/page";

/** Writer's page setup. Nothing changes until Apply. Margins are typed in centimetres on A4
 *  and in inches on the US sizes. */
export function PageDialog({ page, onApply, onClose }: { page: PageSetup; onApply: (p: PageSetup) => void; onClose: () => void }) {
  const unit = (paper: Paper) => (paper === "a4" ? { name: "cm", per: 2.54 } : { name: "in", per: 1 });
  const inUnit = (m: PageSetup["margins"], paper: Paper) => Object.fromEntries(SIDES.map((s) => [s, String(Math.round(m[s] * unit(paper).per * 100) / 100)])) as Record<(typeof SIDES)[number], string>;
  const [p, setP] = useState(page);
  const [text, setText] = useState(() => inUnit(page.margins, page.paper));
  const touch = useViewport().touch;
  const u = unit(p.paper);
  const wrong = SIDES.some((s) => { const n = Number(text[s]); return !text[s].trim() || !(n >= 0 && n <= MAX_MARGIN * u.per + 0.005); });
  const setMargin = (s: (typeof SIDES)[number], v: string) => { setText({ ...text, [s]: v }); setP({ ...p, margins: { ...p.margins, [s]: Number(v) / u.per } }); };
  const setPaper = (paper: Paper) => { setP({ ...p, paper }); if (!wrong) setText(inUnit(p.margins, paper)); };
  return (
    <div className="absolute inset-0 z-40 grid place-items-center bg-black/40 p-3" onClick={onClose}>
      <form
        className="grid max-h-full w-full max-w-sm gap-2.5 overflow-auto rounded-[var(--radius)] border border-[var(--border)] bg-[var(--panel-solid)] p-3 text-[12px]"
        role="dialog" aria-modal="true" aria-label="Page setup" data-writer-page-dialog
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}
        onSubmit={(e) => { e.preventDefault(); const next = parsePage(p); if (!wrong && next) onApply(next); }}
      >
        <div className="grid grid-cols-2 gap-2">
          <label className="grid gap-0.5"><span className="text-[var(--muted)]">Paper</span>
            <select className="os-input" value={p.paper} autoFocus={!touch} onChange={(e) => setPaper(e.target.value as Paper)}>
              {(Object.keys(PAPERS) as Paper[]).map((k) => <option key={k} value={k}>{PAPERS[k].name}</option>)}
            </select>
          </label>
          <label className="grid gap-0.5"><span className="text-[var(--muted)]">Orientation</span>
            <select className="os-input" value={p.landscape ? "landscape" : "portrait"} onChange={(e) => setP({ ...p, landscape: e.target.value === "landscape" })}>
              <option value="portrait">Portrait</option>
              <option value="landscape">Landscape</option>
            </select>
          </label>
        </div>
        <fieldset className="grid grid-cols-4 gap-2">
          <legend className="mb-0.5 text-[var(--muted)]">Margins ({u.name})</legend>
          {SIDES.map((s) => (
            <label key={s} className="grid gap-0.5">
              <input className="os-input w-full" type="number" inputMode="decimal" min={0} max={Math.round(MAX_MARGIN * u.per * 100) / 100} step="any" value={text[s]} onChange={(e) => setMargin(s, e.target.value)} />
              <span className="text-[11px] capitalize text-[var(--muted)]">{s}</span>
            </label>
          ))}
        </fieldset>
        {wrong && <p className="text-[var(--os-danger)]" role="alert">Each margin must be from 0 to {Math.round(MAX_MARGIN * u.per * 100) / 100} {u.name}.</p>}
        {(["header", "footer"] as const).map((k) => (
          <div key={k} className="grid gap-1">
            <label className="grid gap-0.5"><span className="capitalize text-[var(--muted)]">{k}</span>
              <input className="os-input" maxLength={300} value={p[k]} onChange={(e) => setP({ ...p, [k]: e.target.value })} />
            </label>
            <div className="flex flex-wrap gap-1">
              <button type="button" className="os-btn !py-0.5 text-[11px]" aria-label={`Add the page number to the ${k}`} onClick={() => setP({ ...p, [k]: `${p[k]}{page}` })}>Page number</button>
              <button type="button" className="os-btn !py-0.5 text-[11px]" aria-label={`Add the page count to the ${k}`} onClick={() => setP({ ...p, [k]: `${p[k]}{pages}` })}>Page count</button>
            </div>
          </div>
        ))}
        <p className="text-[10.5px] leading-snug text-[var(--muted)]">{"{page} and {pages} become the page number and the page count in Word, LibreOffice and PDF files. In print and PDF, headers and footers need Chrome or Edge."}</p>
        <div className="flex justify-end gap-1.5">
          <button type="button" className="os-btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="os-btn" data-variant="primary" disabled={wrong}>Apply</button>
        </div>
      </form>
    </div>
  );
}
