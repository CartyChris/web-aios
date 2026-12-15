"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSettings } from "@/kernel/settings";
import { ggufSupported, importGguf, isPhone, listGguf, removeGguf, type GgufEntry } from "@/kernel/gguf-engine";
import { memoryAdvice } from "@/lib/gguf";

const mb = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(2)} GB` : `${Math.round(n / 1024 ** 2)} MB`);

/** Import a .gguf model from the device's own storage and choose it as the model.
 *  Runs entirely in the page (llama.cpp in WebAssembly): nothing is uploaded. */
export function GgufSetup() {
  const s = useSettings();
  const input = useRef<HTMLInputElement>(null);
  const [models, setModels] = useState<GgufEntry[] | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  const supported = ggufSupported();
  const refresh = useCallback(() => { void listGguf().then(setModels).catch(() => setModels([])); }, []);
  useEffect(() => { if (supported) refresh(); }, [supported, refresh]);

  const choose = (name: string) => { s.setAI("provider", "gguf"); s.setAI("model", name); };
  const pick = async (file: File | undefined) => {
    if (!file) return;
    const advice = memoryAdvice(file.size, isPhone());
    setNote(advice.level === "ok" ? null : { text: advice.text, bad: advice.level === "too-big" });
    setBusy(0);
    try {
      const entry = await importGguf(file, setBusy);
      choose(entry.name);
      setNote({ text: `Imported ${entry.name}. ${advice.level === "ok" ? "" : advice.text}`.trim(), bad: false });
      refresh();
    } catch (e) {
      setNote({ text: e instanceof Error ? e.message : String(e), bad: true });
    } finally { setBusy(null); if (input.current) input.current.value = ""; }
  };

  return (
    <div className="mt-2 rounded-[calc(var(--radius)*0.5)] border border-[var(--border)] p-2 text-[11px]" data-gguf={supported ? "ready" : "unsupported"}>
      <div className="font-medium">Your own model file (provider: GGUF)</div>
      <div className="text-[var(--muted)]">
        {supported
          ? "Pick a .gguf model from this device (on an iPhone: Files, iCloud Drive or On My iPhone). It is copied into this app's private storage and runs here, offline, with nothing uploaded. Small models work best: about 1 GB or less, 4-bit (Q4)."
          : "This browser cannot keep a model file (it needs private file storage). A current Safari or Chrome can."}
      </div>
      {supported && (
        <>
          {/* No accept filter: iOS greys out files whose type it does not know, and .gguf is unknown to it.
              The file is checked by its first bytes instead. */}
          <input ref={input} type="file" className="hidden" aria-label="Model file" onChange={(e) => void pick(e.target.files?.[0])} />
          <button className="os-btn mt-1 !py-0.5 text-[11px]" disabled={busy !== null} onClick={() => input.current?.click()}>
            {busy === null ? "Choose a .gguf file" : `Copying ${Math.round(busy * 100)}%`}
          </button>
          {busy !== null && <div className="mt-1 h-1 overflow-hidden rounded bg-[var(--border)]"><div className="h-full bg-[var(--accent)]" style={{ width: `${Math.round(busy * 100)}%` }} /></div>}
          {note && <div className={`mt-1 ${note.bad ? "text-[var(--danger)]" : "text-[var(--muted)]"}`} role={note.bad ? "alert" : "status"}>{note.text}</div>}
          {models && models.length > 0 && (
            <ul className="mt-1.5 grid gap-1">
              {models.map((m) => (
                <li key={m.name} className="flex items-center gap-1.5">
                  <span className="min-w-0 flex-1 truncate" title={m.name}>{m.name} <span className="text-[var(--muted)]">{mb(m.size)}{m.info?.quant ? ` ${m.info.quant}` : ""}</span></span>
                  <button className="os-btn !py-0.5 text-[11px]" aria-label={`Use ${m.name}`} aria-pressed={s.ai.provider === "gguf" && s.ai.model === m.name} onClick={() => choose(m.name)}>
                    {s.ai.provider === "gguf" && s.ai.model === m.name ? "In use" : "Use"}
                  </button>
                  <button className="os-btn !py-0.5 text-[11px]" aria-label={`Remove ${m.name}`} onClick={() => { void removeGguf(m.name).then(refresh); }}>Remove</button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
