"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSettings } from "@/kernel/settings";
import { useModelCatalog, modelsFor, modelPrice } from "@/kernel/modelcatalog";
import { PROVIDERS, getProvider, pickJudgeModel } from "@/lib/providers";
import { costLabel, fitsBudget } from "@/lib/ai-cost";
import { ask } from "@/lib/useAI";
import type { ChatMessage } from "@/lib/ai-transport";
import { MAX_COMPARED as MAX_MODELS, type Compared, type CompareColumn as Column } from "@/lib/chat-thread";
import { Icon } from "@/shell/icons";
import { Markdown, CopyButton } from "./_ui";
import type { Turn } from "./Chat";

/* ────────────────────────────────────────────────────────────────────────────
   One question to two to four models at once.

   The answers wait beside the thread's turns until one is chosen: a thread is
   one conversation, and only one answer can be what the next question follows.
   They are saved there at the start and as each one ends, because they are paid
   for whether or not this window is still open when the choice is made.
   The budget is checked for all of them together before any is sent, because
   calls that run side by side cannot see what the others are spending.
   ──────────────────────────────────────────────────────────────────────────── */

const MIN_MODELS = 2;

export interface Pick { provider: string; model: string }

export type CompareRun = Compared<Turn>;

const money = (n: number) => `$${n.toFixed(n < 0.1 ? 4 : 2)}`;

/** `keep` saves a comparison. `began` is true for the first save of one, which makes a place for it. */
export function useCompare(keep: (run: CompareRun, began: boolean) => void) {
  /** null while comparing is off. */
  const [picks, setPicks] = useState<Pick[] | null>(null);
  const [run, setRun] = useState<CompareRun | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => () => abortRef.current?.abort(), []);

  const toggle = useCallback((now: Pick) => {
    setPicks((p) => (p ? null : [now, { provider: now.provider, model: pickJudgeModel(now.provider, now.model).model }]));
  }, []);

  /** Why these models cannot be asked now, or null. */
  const refuse = useCallback((sent: string): string | null => {
    const list = (picks ?? []).map((p) => ({ ...p, model: p.model.trim() }));
    if (list.some((p) => !p.model)) return "Choose a model in every row first.";
    if (new Set(list.map((p) => `${p.provider} ${p.model}`)).size < list.length) return "The same model is chosen twice. Choose different ones to compare.";
    const { ai } = useSettings.getState();
    const fit = fitsBudget({ prices: list.map((p) => modelPrice(p.provider, p.model)), sent, maxTokens: ai.maxTokens, spentUsd: ai.spentUsd, budgetUsd: ai.budgetUsd });
    return fit.ok ? null : `These answers could cost up to about ${money(fit.worstUsd)} together, and ${money(fit.leftUsd)} of your AI budget is left. Choose fewer or cheaper models, or raise the budget in Settings.`;
  }, [picks]);

  const start = useCallback(async (threadId: string, question: Turn, history: ChatMessage[], system: string) => {
    if (!picks) return;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const columns = picks.map((p): Column => ({ provider: p.provider, model: p.model.trim(), text: "", reasoning: "", state: "writing" }));
    // Kept here as well as in state, which is gone once the window is closed.
    let now: CompareRun = { threadId, question, columns };
    // Full storage must not break off a call that is being paid for. The answers still show here.
    const save = (began: boolean) => { try { keep(now, began); } catch { /* storage is full */ } };
    setRun(now);
    save(true);
    const patch = (i: number, f: Partial<Column>) => {
      now = { ...now, columns: now.columns.map((c, k) => (k === i ? { ...c, ...f } : c)) };
      const next = now;
      setRun((r) => (r?.question.id === question.id ? next : r));
    };
    await Promise.all(columns.map(async (c, i) => {
      const began = performance.now();
      try {
        const res = await ask({
          provider: c.provider, model: c.model, messages: history, system, signal: ctrl.signal,
          // A second try would be a cost the check above did not count.
          rescueEmpty: false,
          onDelta: (_d, text) => patch(i, { text }),
          onReasoning: (_d, reasoning) => patch(i, { reasoning }),
          onCharge: (charge) => patch(i, { charge }),
        });
        patch(i, { text: res.text, state: "done", ms: res.ms });
      } catch (e) {
        const stopped = ctrl.signal.aborted || (e as Error).name === "AbortError";
        patch(i, { state: stopped ? "stopped" : "failed", ms: Math.round(performance.now() - began), ...(stopped ? {} : { error: e instanceof Error ? e.message : "Request failed." }) });
      }
      save(false);
    }));
    abortRef.current = null;
  }, [picks, keep]);

  const stop = useCallback(() => abortRef.current?.abort(), []);
  const clear = useCallback((threadId: string) => setRun((r) => (r?.threadId === threadId ? null : r)), []);
  return { picks, setPicks, toggle, run, running: run?.columns.some((c) => c.state === "writing") ?? false, refuse, start, stop, clear };
}

/** What an answer needs to join the thread. */
export const usable = (c: Column) => c.state !== "failed" && c.state !== "writing" && Boolean(c.text.trim());

export function ComparePicker({ picks, onChange, onClose, sent }: { picks: Pick[]; onChange: (p: Pick[]) => void; onClose: () => void; sent: string }) {
  const ai = useSettings((s) => s.ai);
  const lists = useModelCatalog((s) => s.lists);
  const prices = picks.map((p) => modelPrice(p.provider, p.model.trim(), lists));
  const unpriced = picks.filter((p, i) => p.model.trim() && prices[i].source === "unknown").map((p) => p.model.trim());
  const { worstUsd } = fitsBudget({ prices, sent, maxTokens: ai.maxTokens, spentUsd: 0, budgetUsd: 0 });
  const put = (i: number, p: Pick) => onChange(picks.map((x, k) => (k === i ? p : x)));
  return (
    <div className="os-card mb-1.5 !p-2" role="group" aria-label="Models to compare">
      <div className="mb-1.5 flex items-center gap-1.5">
        <span className="os-label min-w-0 flex-1">Ask these models the same question</span>
        <button className="os-btn !min-h-[28px] !min-w-[28px] !px-1.5 !py-0.5" onClick={onClose} aria-label="Stop comparing"><Icon name="close" size={10} /></button>
      </div>
      {picks.map((p, i) => (
        <div key={i} className="mb-1 flex flex-wrap items-center gap-1.5">
          <select
            className="os-input min-w-0 flex-1 !py-1 text-[11px]"
            value={p.provider}
            aria-label={`Provider ${i + 1}`}
            onChange={(e) => put(i, { provider: e.target.value, model: modelsFor(e.target.value, lists)[0]?.id ?? "" })}
          >
            {PROVIDERS.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
          <input
            className="os-input min-w-0 flex-1 !py-1 text-[11px]"
            list={`compare-models-${i}`}
            value={p.model}
            onChange={(e) => put(i, { ...p, model: e.target.value })}
            placeholder="model id"
            aria-label={`Model ${i + 1}`}
          />
          <datalist id={`compare-models-${i}`}>
            {modelsFor(p.provider, lists).map((m) => <option key={m.id} value={m.id} />)}
          </datalist>
          <button className="os-btn !min-h-[28px] !min-w-[28px] !px-1.5 !py-0.5" onClick={() => onChange(picks.filter((_, k) => k !== i))} disabled={picks.length <= MIN_MODELS} aria-label={`Remove model ${i + 1}`}>
            <Icon name="trash" size={11} />
          </button>
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--muted)]">
        <button className="os-btn !min-h-[28px] !py-0.5 text-[11px]" onClick={() => onChange([...picks, { provider: ai.provider, model: "" }])} disabled={picks.length >= MAX_MODELS}>
          <Icon name="plus" size={10} /> Add a model
        </button>
        <span>At most about {money(worstUsd)} for all {picks.length}, if every answer runs to its full length.{unpriced.length > 0 && ` The price of ${unpriced.join(" and ")} is not known, so a cautious one is counted.`}</span>
      </div>
    </div>
  );
}

export function CompareColumns({ run, onChoose, onDiscard }: { run: CompareRun; onChoose: (index: number) => void; onDiscard: () => void }) {
  const running = run.columns.some((c) => c.state === "writing");
  return (
    <section aria-label="Answers to compare" className="mb-4">
      <div className="mb-3 ml-auto w-fit max-w-[88%] whitespace-pre-wrap rounded-[calc(var(--radius)*0.85)] bg-[var(--accent2)]/16 px-3 py-2 text-[13px] leading-relaxed">{run.question.content}</div>
      <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 230px), 1fr))" }}>
        {run.columns.map((c, i) => (
          <article key={i} className="os-card flex min-w-0 flex-col !p-2.5" aria-label={`Answer from ${c.model}`} aria-busy={c.state === "writing"}>
            <div className="mb-1.5 flex items-start gap-1.5">
              <div className="min-w-0 flex-1">
                <div className="truncate text-[12.5px] font-medium" title={c.model}>{c.model}</div>
                <div className="truncate text-[11px] text-[var(--muted)]">{getProvider(c.provider)?.name ?? c.provider}</div>
              </div>
              {c.text && <CopyButton text={c.text} label="Copy" className="!px-1.5 !py-0 !text-[10px]" />}
            </div>
            <div className="max-h-96 min-h-16 flex-1 overflow-y-auto">
              {c.text ? <Markdown text={c.text} /> : c.state !== "failed" && (
                <p className="text-[12px] text-[var(--muted)]">
                  {c.state === "writing" ? (c.reasoning ? "Thinking…" : "Waiting for the first words…") : c.state === "stopped" ? "Stopped before it wrote anything." : "It gave no answer."}
                </p>
              )}
              {c.error && <p className="break-words text-[12px] text-[var(--os-danger)]">{c.error}</p>}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] tabular-nums text-[var(--muted)]">
              <span>{c.state === "writing" ? "Writing" : c.state === "done" ? "Done" : c.state === "stopped" ? "Stopped" : "Failed"}{c.ms !== undefined ? ` in ${(c.ms / 1000).toFixed(1)}s` : ""}</span>
              {c.charge && <span>{c.charge.tokensIn.toLocaleString()} in, {c.charge.tokensOut.toLocaleString()} out{c.charge.estimated ? " (estimate)" : ""}</span>}
              {c.charge && <span>{costLabel(c.charge)}</span>}
            </div>
            <button className="os-btn mt-2 !min-h-[28px] w-full text-[11.5px]" data-variant="primary" onClick={() => onChoose(i)} disabled={running || !usable(c)}>
              Continue with this one
            </button>
          </article>
        ))}
      </div>
      {!running && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-[var(--muted)]">
          <span className="min-w-0 flex-1">The answers you don&apos;t choose stay in the thread as other versions.</span>
          <button className="os-btn !min-h-[28px] !py-0.5 text-[11px]" onClick={onDiscard}>Discard all</button>
        </div>
      )}
    </section>
  );
}
