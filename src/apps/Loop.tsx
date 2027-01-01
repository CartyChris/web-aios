"use client";

import { useCallback, useEffect, useState } from "react";
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { useVFS, aiMark, notifySaved } from "@/kernel/vfs";
import { bus } from "@/kernel/bus";
import { useSettings } from "@/kernel/settings";
import { useLoopRun, startLoop, resumeLoop, stopLoop, refreshSaved, discardSaved, SOURCE_TEXT } from "@/kernel/looprun";
import { useUserApps } from "@/kernel/userapps";
import { PROVIDERS } from "@/lib/providers";
import type { LoopFile } from "@/lib/agent-loop";
import { describeStopped, MAX_ROUNDS } from "@/lib/loop-resume";
import { useModelCatalog, modelsFor } from "@/kernel/modelcatalog";
import { ModelRefreshButton } from "@/shell/ModelRefresh";
import type { AppProps } from "@/kernel/types";
import { uid, download } from "@/lib/format";
import { costLabel } from "@/lib/ai-cost";
import { Markdown, CopyButton, ErrorNote, Empty, Spinner, Slider, Starters } from "./_ui";
import { LookFirst } from "./_look";
import { cn } from "@/lib/cn";

/* ────────────────────────────────────────────────────────────────────────────
   Agent Loop: plan / act / verify / learn, ported from forge-harness-0.1.0.

   The loop itself lives in lib/agent-loop.ts so the harness router can run it
   without this window, and the run in kernel/looprun.ts so closing the window
   does not lose it. This file is the view: the objective, the price the
   user is willing to pay, an optional separate judge model, the live stream
   (including a reasoning model's thinking, which used to be invisible and made
   the panel look blank), every iteration, and the final result, which a run
   now always has.
   ──────────────────────────────────────────────────────────────────────────── */

interface LoopPrefs {
  priceCapUsd: number;
  judgeProvider: string;
  judgeModel: string;
  plansFirst: boolean;
  finalPass: boolean;
  /** Stop as soon as the judges pass a result; off runs every round. */
  stopOnPass: boolean;
  gauntlet: boolean;
  llmJudge: boolean;
  jevJudge: boolean;
  jevThreshold: number;
  set: (patch: Partial<Omit<LoopPrefs, "set">>) => void;
}

const useLoopPrefs = create<LoopPrefs>()(
  persist(
    (set) => ({ priceCapUsd: 0, judgeProvider: "", judgeModel: "", plansFirst: false, finalPass: true, stopOnPass: true, gauntlet: false, llmJudge: true, jevJudge: false, jevThreshold: 0.7, set: (patch) => set(patch) }),
    { name: "webaios.loop.v1", storage: createJSONStorage(() => localStorage), partialize: (s) => ({ priceCapUsd: s.priceCapUsd, judgeProvider: s.judgeProvider, judgeModel: s.judgeModel, plansFirst: s.plansFirst, finalPass: s.finalPass, stopOnPass: s.stopOnPass, gauntlet: s.gauntlet, llmJudge: s.llmJudge, jevJudge: s.jevJudge, jevThreshold: s.jevThreshold }) },
  ),
);

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "loop";

export default function Loop({ win }: AppProps) {
  const vfs = useVFS();
  const settings = useSettings();
  const prefs = useLoopPrefs();
  const { running, inputs, iterations, result, phase, live, spent, priceUnknown, error, note, saved } = useLoopRun();
  // A window opened on a run that is already going shows what that run was asked.
  const [objective, setObjective] = useState(inputs?.objective ?? "");
  const [dod, setDod] = useState(inputs?.dod ?? "");
  const [maxIters, setMaxIters] = useState(inputs?.maxIters ?? 4);
  const [preview, setPreview] = useState<{ key: string; file: LoopFile } | null>(null);
  const lists = useModelCatalog((s) => s.lists);
  const typesafeKey = useSettings((s) => s.ai.keys.typesafe ?? "");
  const [showJudge, setShowJudge] = useState(false);
  // The boxes can be edited while a run goes on; logs and files are about the run.
  const ranFor = inputs?.objective ?? objective;
  const capUsd = inputs?.priceCapUsd ?? prefs.priceCapUsd;

  // A run cut off in another tab becomes resumable only once that tab has been
  // silent for a while, so keep looking.
  useEffect(() => {
    if (running) return;
    void refreshSaved();
    const t = setInterval(() => void refreshSaved(), 5000);
    return () => clearInterval(t);
  }, [running]);

  const judgeProviderId = prefs.judgeProvider || settings.ai.provider;
  const judgeModels = modelsFor(judgeProviderId, lists).map((m) => m.id);

  const run = () => {
    const p = useLoopPrefs.getState();
    setPreview(null);
    void startLoop({
      objective, dod, maxIters, priceCapUsd: p.priceCapUsd, stopOnPass: p.stopOnPass, gauntlet: p.gauntlet,
      judge: { provider: p.judgeProvider, model: p.judgeModel, plansFirst: p.plansFirst, finalPass: p.finalPass, llm: p.llmJudge, jev: p.jevJudge, jevThreshold: p.jevThreshold },
    }, win.id);
  };

  const resume = () => {
    if (!saved) return;
    setObjective(saved.inputs.objective);
    setDod(saved.inputs.dod);
    setMaxIters(saved.inputs.maxIters);
    setPreview(null);
    void resumeLoop(win.id);
  };

  const log = useCallback(() => {
    const lines = [`# Agent loop`, "", `**Objective:** ${ranFor}`, "", `> ${new Date().toISOString()} · ${iterations.length} iterations · ${costLabel({ costUsd: result?.costUsd ?? iterations.reduce((a, i) => a + i.costUsd, 0), priceKnown: !priceUnknown })} estimated`, ""];
    for (const it of iterations) {
      lines.push(`## Iteration ${it.n} — ${it.verdict?.pass ? "PASSED" : "FAILED"}`, "", `**Plan:** ${it.plan}`, "", "**Result:**", "", it.action || (it.dropped ? "(not kept when this loop was saved)" : "(empty)"), "", `**Verdict:** ${it.verdict?.reason ?? "—"}`, "");
    }
    if (result) lines.push(`## Final result (${SOURCE_TEXT[result.final.source].label})`, "", result.final.text, "");
    return lines.join("\n");
  }, [ranFor, iterations, result, priceUnknown]);

  const saveFiles = useCallback(() => {
    if (!result) return;
    const dir = `/loops/${slug(ranFor)}-${uid("r").slice(-5)}`;
    vfs.write(`${dir}/RESULT.md`, result.final.text, { appId: "loop", ...aiMark("Agent Loop", result.final.by) });
    for (const f of result.final.files) vfs.write(`${dir}/${f.path}`, f.content, { appId: "loop", ...aiMark("Agent Loop", result.final.by) });
    notifySaved({ title: `Saved ${result.final.files.length + 1} file${result.final.files.length ? "s" : ""} to ${dir}`, target: { appId: "files", args: { path: dir } } });
  }, [result, ranFor, vfs]);

  const runAsApp = useCallback((html: string) => {
    const id = useUserApps.getState().install(ranFor.slice(0, 40) || "Loop result", html, "app", { prompt: `Agent Loop: ${ranFor}` });
    bus.emit("app:open", { appId: "studio", args: { runUserApp: id } });
  }, [ranFor]);

  const converged = iterations.some((i) => i.verdict?.pass);
  const cost = result?.costUsd ?? spent;
  const offer = saved && !running ? describeStopped(saved) : null;
  const src = result ? SOURCE_TEXT[result.final.source] : null;

  return (
    <div className="flex h-full flex-col">
      <div className="shrink-0 border-b border-[var(--border)] p-2.5">
        <ErrorNote error={error} onDismiss={() => useLoopRun.setState({ error: null })} />
        {note && <p className="mb-2 text-[11.5px] text-[var(--muted)]" role="status">{note}</p>}
        {offer && saved && (
          <div className="os-card mb-2 !p-2.5 text-[12px]" role="group" aria-label="Stopped loop" data-loop-resume>
            <p>{offer.text}</p>
            <p className="mt-0.5 line-clamp-2 break-words text-[11px] text-[var(--muted)]">{saved.inputs.objective}</p>
            {offer.note && <p className="mt-0.5 text-[11px]" style={{ color: "var(--os-warn)" }}>{offer.note}</p>}
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button className="os-btn min-h-[28px] pointer-coarse:min-h-[40px]" data-variant="primary" onClick={resume} aria-label={offer.action}>{offer.action}</button>
              <button className="os-btn min-h-[28px] pointer-coarse:min-h-[40px]" onClick={() => void discardSaved()}>Discard</button>
              <span className="text-[11px] text-[var(--muted)]">Starting a new loop also discards it.</span>
            </div>
          </div>
        )}
        <textarea
          value={objective}
          onChange={(e) => setObjective(e.target.value)}
          rows={2}
          aria-label="Objective"
          placeholder="The objective. Be specific about what 'done' looks like — the verifier is only as good as this line."
          className="os-input mb-2 resize-none text-[12px]"
        />
        <textarea
          value={dod}
          onChange={(e) => setDod(e.target.value)}
          rows={1}
          placeholder="Definition of done (optional). Every judge checks against this; empty means the objective itself."
          className="os-input mb-2 resize-y text-[11.5px]"
          aria-label="Definition of done"
        />
        <LookFirst className="mb-2" />
        <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px]">
          <label className="flex items-center gap-1.5" title="If the judges pass a result before the last round, stop there. Off runs every round, each improving on the last passing version.">
            <input type="checkbox" checked={prefs.stopOnPass} onChange={(e) => prefs.set({ stopOnPass: e.target.checked })} /> Stop when the definition of done is met
          </label>
          <span className="flex items-center gap-1" role="group" aria-label="Loop mode">
            <span className="text-[var(--muted)]">Mode</span>
            <button className={cn("os-btn !px-2 !py-0.5 text-[10.5px]", !prefs.gauntlet && "!border-[var(--accent)]")} onClick={() => prefs.set({ gauntlet: false })} aria-pressed={!prefs.gauntlet}>Standard</button>
            <button
              className={cn("os-btn !px-2 !py-0.5 text-[10.5px]", prefs.gauntlet && "!border-[var(--accent)]")} onClick={() => prefs.set({ gauntlet: true })} aria-pressed={prefs.gauntlet}
              title="Gauntlet: the bar rises every round. Round 1 is the definition of done; from round 2 a red team attacks the result and it must survive with no high-severity defect; from round 3 no medium one either. Stop-when-done only stops at the strictest bar."
            >Gauntlet</button>
          </span>
          <span className="text-[var(--muted)]">
            Judges: {[prefs.llmJudge || !prefs.jevJudge ? `LLM (${prefs.judgeModel || "auto"})` : null, prefs.jevJudge ? `Jev${typesafeKey ? "" : " (emulated)"}` : null, prefs.gauntlet ? "red team from round 2" : null].filter(Boolean).join(" + ")}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {running ? (
            <button className="os-btn !py-1 text-[11px]" onClick={stopLoop}>◼ Stop</button>
          ) : (
            <button className="os-btn !py-1 text-[11px]" data-variant="primary" onClick={run} disabled={!objective.trim()}>Run loop</button>
          )}
          <div className="w-36"><Slider label="Max iterations" value={maxIters} min={1} max={MAX_ROUNDS} onChange={setMaxIters} /></div>
          <label className="flex items-center gap-1 text-[11px] text-[var(--muted)]" title="The most this run may spend, in US dollars. 0 means no cap. If nothing has been produced when the cap is reached, one final call is still made so the run ends with a result.">
            Price cap $
            <input
              type="number" min={0} step={0.05} inputMode="decimal"
              value={prefs.priceCapUsd || ""}
              placeholder="none"
              onChange={(e) => prefs.set({ priceCapUsd: Math.max(0, Number(e.target.value) || 0) })}
              className="os-input !w-20 !py-0.5 text-[11px]"
              aria-label="Price cap in US dollars"
            />
          </label>
          <button className={cn("os-btn !py-1 text-[11px]", prefs.judgeModel && "!border-[var(--accent)]")} onClick={() => setShowJudge((v) => !v)} aria-expanded={showJudge}>
            Judges{prefs.jevJudge ? " + Jev" : ""}: {prefs.judgeModel ? prefs.judgeModel : "auto"} (set up judges, Jev)
          </button>
          {phase && <Spinner label={phase} />}
          <div className="flex-1" />
          {converged && <span className="os-chip" style={{ borderColor: "var(--os-ok)", color: "var(--os-ok)" }}>converged</span>}
          {(iterations.length > 0 || running) && <span className="os-chip">{costLabel({ costUsd: cost, priceKnown: !priceUnknown })}{capUsd > 0 ? ` / $${capUsd.toFixed(2)}` : ""}</span>}
          {iterations.length > 0 && (
            <>
              <CopyButton text={log()} label="Copy log" />
              <button className="os-btn !py-1 text-[11px]" onClick={() => { vfs.write(`/loops/${uid("loop")}.md`, log(), { appId: "loop" }); notifySaved({ title: "Log saved to Files" }); }}>Save</button>
              <button className="os-btn !py-1 text-[11px]" onClick={() => download(`loop-${Date.now()}.md`, log(), "text/markdown")}>Export</button>
            </>
          )}
        </div>

        {showJudge && (
          <div className="mt-2 grid gap-2 rounded-[calc(var(--radius)*0.5)] border border-[var(--border)] p-2 text-[11px] sm:grid-cols-[auto_1fr_1fr]">
            <div className="os-label self-center sm:col-span-3">Judges (separate from the builder model in the top bar: {settings.ai.model})</div>
            <select
              className="os-input !py-1 text-[11px]"
              value={prefs.judgeProvider}
              onChange={(e) => prefs.set({ judgeProvider: e.target.value, judgeModel: "" })}
              aria-label="Judge provider"
            >
              <option value="">Same provider ({settings.ai.provider})</option>
              {PROVIDERS.filter((p) => p.id !== "custom").map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <input
              className="os-input !py-1 text-[11px]"
              list={`loop-judge-models-${win.id}`}
              value={prefs.judgeModel}
              placeholder="auto: a different model on your provider"
              onChange={(e) => prefs.set({ judgeModel: e.target.value.trim() })}
              aria-label="Judge model id"
            />
            <datalist id={`loop-judge-models-${win.id}`}>
              {judgeModels.map((m) => <option key={m} value={m} />)}
            </datalist>
            <div className="flex items-center gap-2 sm:col-span-3">
              <ModelRefreshButton providerId={judgeProviderId} compact />
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={prefs.llmJudge} onChange={(e) => prefs.set({ llmJudge: e.target.checked })} /> LLM judge</label>
              <label className="flex items-center gap-1.5" title="Jev, TypeSafe's System One model, answers 'does this meet the definition of done' as a probability. Uses your TypeSafe key from the System One app; without one, the judge model emulates it and says so.">
                <input type="checkbox" checked={prefs.jevJudge} onChange={(e) => prefs.set({ jevJudge: e.target.checked })} /> Jev judge{typesafeKey ? "" : " (emulated: no TypeSafe key)"}
              </label>
              {prefs.jevJudge && (
                <div className="w-40"><Slider label="Jev pass at P >=" value={prefs.jevThreshold} min={0.5} max={0.95} step={0.05} onChange={(v) => prefs.set({ jevThreshold: v })} format={(v) => v.toFixed(2)} /></div>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={prefs.plansFirst} onChange={(e) => prefs.set({ plansFirst: e.target.checked })} /> Plans first</label>
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={prefs.finalPass} onChange={(e) => prefs.set({ finalPass: e.target.checked })} /> Writes the final pass</label>
            </div>
            <p className="text-[10.5px] leading-relaxed text-[var(--muted)] sm:col-span-3">
              The judge always verifies. With a model set, it can also make the first plan (a strong model sets direction, your selected model does the volume) and write the last pass, turning the best attempt and every verifier note into the finished deliverable.
              {!prefs.judgeModel && " With none set, verification uses a different model on your provider where one exists."}
            </p>
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {iterations.length === 0 && !running && !result && (
          <Empty
            icon="loop"
            title="No run yet"
            body="Each iteration plans one step, carries it out, then hands the result to a separate verifier that sees only the objective and the output. A failed verification becomes context for the next attempt — the loop cannot mark its own homework. Every run ends with a result, labelled with how far to trust it." action={<Starters items={[{ o: "Write a one-page HTML tip calculator with a dark theme", d: "One file, no errors in the console, splits a bill between 1 and 12 people" }, { o: "Write a product page for a reusable water bottle", d: "Under 250 words, three benefits, one clear call to action, no superlatives" }, { o: "Write a JavaScript function that parses ISO 8601 durations, with tests", d: "Handles weeks, fractions and invalid input; every test passes" }].map((x) => ({ label: x.o, run: () => { setObjective(x.o); setDod(x.d); } }))} />} />
        )}

        {result && src && (
          <div className="os-card mb-3" style={{ borderColor: src.color }} data-loop-final={result.final.source}>
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <span className="os-label">Result</span>
              <span className="os-chip" style={{ borderColor: src.color, color: src.color }}>{src.label}</span>
              {result.final.by && <span className="text-[10px] text-[var(--muted)]">by {result.final.by}</span>}
              {result.stopped === "price-cap" && <span className="os-chip" style={{ borderColor: "var(--os-warn)", color: "var(--os-warn)" }}>stopped at price cap</span>}
              {result.stopped === "error" && <span className="os-chip" style={{ borderColor: "var(--os-warn)", color: "var(--os-warn)" }}>stopped by an error</span>}
              <div className="flex-1" />
              <CopyButton text={result.final.text} label="Copy" />
              <button className="os-btn !py-1 text-[11px]" onClick={saveFiles}>Save to Files</button>
              <button className="os-btn !py-1 text-[11px]" onClick={() => download(`${slug(ranFor)}.md`, result.final.text, "text/markdown")}>Download</button>
            </div>
            <p className="mb-2 text-[11px] text-[var(--muted)]">{src.note}</p>
            {result.final.files.length > 0 && (
              <div className="mb-2"><FileChips files={result.final.files} round={0} preview={preview} setPreview={setPreview} onRun={runAsApp} /></div>
            )}
            <div className="max-h-96 overflow-y-auto rounded-[calc(var(--radius)*0.5)] border border-[var(--border)] p-2"><Markdown text={result.final.text} /></div>
          </div>
        )}

        {iterations.map((it) => (
          <div key={it.n} className={cn("os-card mb-2.5", it.verdict?.pass ? "!border-[var(--ok)]" : "!border-[var(--warn)]")}>
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <span className="os-chip">Iteration {it.n}</span>
              <span className="os-chip" style={{ borderColor: it.verdict?.pass ? "var(--ok)" : "var(--danger)", color: it.verdict?.pass ? "var(--os-ok)" : "var(--os-danger)" }}>
                {it.verdict?.pass ? "verified" : "failed"}
              </span>
              {it.rescued && <span className="os-chip" title="The first reply was empty; it was retried with more room and less thinking.">retried</span>}
              {it.bar && <span className="os-chip" title="The gauntlet bar this round was held to">bar: {it.bar}</span>}
              <div className="flex-1" />
              <span className="text-[10px] text-[var(--muted)]">{(it.ms / 1000).toFixed(1)}s · {costLabel({ costUsd: it.costUsd, priceKnown: !it.priceUnknown })}</span>
            </div>
            <div className="mb-2">
              <div className="os-label mb-0.5">Plan{it.planner ? ` · ${it.planner}` : ""}</div>
              <div className="text-[12px] leading-relaxed">{it.plan}</div>
            </div>
            <div className="mb-2">
              <div className="os-label mb-0.5">Result{it.actor ? ` · ${it.actor}` : ""}</div>
              <div className="max-h-72 overflow-y-auto rounded-[calc(var(--radius)*0.5)] border border-[var(--border)] p-2">
                {it.action ? <Markdown text={it.action} /> : <span className="text-[11px] text-[var(--muted)]">{it.dropped ? "This round's output was too large to keep when the loop was saved." : "(empty)"}</span>}
              </div>
            </div>
            {it.files && it.files.length > 0 && (
              <div className="mb-2">
                <div className="os-label mb-0.5">Artifacts from this round</div>
                <FileChips files={it.files} round={it.n} preview={preview} setPreview={setPreview} onRun={runAsApp} />
              </div>
            )}
            <div>
              <div className="os-label mb-0.5">Verifier</div>
              {it.votes && it.votes.length > 0 ? (
                <ul className="space-y-0.5 text-[12px]">
                  {it.votes.map((v) => (
                    <li key={v.name} style={{ color: v.pass ? "var(--os-ok)" : "var(--os-warn)" }}>
                      <span className="font-medium">{v.pass ? "Pass" : "Fail"} · {v.name}</span>{typeof v.p === "number" && <span className="ml-1 tabular-nums">({v.p.toFixed(2)})</span>}: {v.detail}
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="text-[12px]" style={{ color: it.verdict?.pass ? "var(--os-ok)" : "var(--os-warn)" }}>{it.verdict?.reason}</div>
              )}
              {it.defects && it.defects.length > 0 && (
                <ul className="mt-1 space-y-0.5 text-[11px] text-[var(--muted)]">
                  {it.defects.map((d, i) => <li key={i}><span style={{ color: d.severity === "high" ? "var(--os-danger)" : d.severity === "medium" ? "var(--os-warn)" : "var(--muted)" }}>[{d.severity}]</span> {d.issue}</li>)}
                </ul>
              )}
            </div>
          </div>
        ))}

        {running && (live.text || live.reasoning) && (
          <div className="os-card" data-loop-live>
            <div className="os-label mb-1">{phase}</div>
            {live.reasoning && !live.text && (
              <div className="mb-1 text-[11px] text-[var(--muted)]">
                <div className="mb-0.5">Thinking · {live.reasoning.length.toLocaleString()} characters so far</div>
                <div className="max-h-32 overflow-hidden whitespace-pre-wrap font-mono text-[10.5px] opacity-80">{live.reasoning.slice(-700)}</div>
              </div>
            )}
            {live.text && <Markdown text={live.text} />}
          </div>
        )}
      </div>
    </div>
  );
}

/** A round's files: download any, run an HTML one as an app, or preview it
 *  right here. The preview is a sandboxed frame with scripts but without
 *  same-origin, so a generated page can run its game loop but cannot read
 *  this OS's storage, where the API keys are. */
function FileChips({ files, round, preview, setPreview, onRun }: {
  files: LoopFile[];
  round: number;
  preview: { key: string; file: LoopFile } | null;
  setPreview: (p: { key: string; file: LoopFile } | null) => void;
  onRun: (html: string) => void;
}) {
  const open = preview && preview.key.startsWith(`${round}:`) ? preview : null;
  return (
    <div>
      <div className="flex flex-wrap gap-1.5">
        {files.map((f) => {
          const key = `${round}:${f.path}`;
          const html = /\.html?$/i.test(f.path);
          return (
            <span key={f.path} className={cn("flex items-center gap-1 rounded-[calc(var(--radius)*0.5)] border px-1.5 py-0.5 text-[11px]", open?.key === key ? "border-[var(--accent)]" : "border-[var(--border)]")}>
              <span className="font-mono">{f.path}</span>
              <span className="text-[var(--muted)]">{(f.content.length / 1024).toFixed(1)} KB</span>
              <button className="os-btn !px-1.5 !py-0 text-[10px]" onClick={() => setPreview(open?.key === key ? null : { key, file: f })} aria-label={`${open?.key === key ? "Hide" : "Preview"} ${f.path}`}>{open?.key === key ? "Hide" : "Preview"}</button>
              {html && <button className="os-btn !px-1.5 !py-0 text-[10px]" data-variant="primary" onClick={() => onRun(f.content)} aria-label={`Run ${f.path} as an app`}>Run</button>}
              <button className="os-btn !px-1.5 !py-0 text-[10px]" onClick={() => download(f.path.split("/").pop() ?? f.path, f.content)} aria-label={`Download ${f.path}`}>Download</button>
            </span>
          );
        })}
      </div>
      {open && (
        /\.html?$/i.test(open.file.path) ? (
          <iframe
            title={`Preview of ${open.file.path}`}
            srcDoc={open.file.content}
            sandbox="allow-scripts allow-pointer-lock allow-forms allow-modals"
            className="mt-2 h-[420px] w-full rounded-[calc(var(--radius)*0.5)] border border-[var(--border)] bg-white"
            data-loop-preview={open.key}
          />
        ) : (
          <pre className="mt-2 max-h-80 overflow-auto rounded-[calc(var(--radius)*0.5)] border border-[var(--border)] p-2 font-mono text-[11px]" data-loop-preview={open.key}>{open.file.content}</pre>
        )
      )}
    </div>
  );
}
