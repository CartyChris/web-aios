"use client";

import { useState } from "react";
import { useHarness, type RunSummary } from "@/kernel/harness";
import { alreadyFailed, canBecomeTest, needsSignOff, signedNote, signOff, testFromRun, toSign } from "@/lib/harness/sign-off";
import { antiCaseFor } from "@/lib/harness/evals";
import { relTime } from "@/lib/format";
import { Icon } from "@/shell/icons";
import { Field, Markdown } from "./_ui";

/* What a person does with a run that did not pass. Used under a finished run and in Receipts. */

/** The last person who signed, so a name is typed once. */
const lastSigner = (runs: RunSummary[]) => runs.find((r) => r.review?.verdict.decidedBy)?.review?.verdict.decidedBy ?? "";

export function RunReviewPanel({ run, showAnswer }: { run: RunSummary; showAnswer?: boolean }) {
  const signed = signedNote(run);
  return (
    <>
      {needsSignOff(run) && <SignOff run={run} showAnswer={showAnswer} />}
      {signed && (
        <p className="mt-1.5 break-words text-[11px] text-[var(--muted)]">
          {run.pendingHuman.length === 0 && run.pass ? "Approved" : "Decided"} {relTime(run.review?.verdict.decidedAt ?? 0)}. {signed}
        </p>
      )}
      {canBecomeTest(run) && <TurnIntoTest run={run} />}
    </>
  );
}

function SignOff({ run, showAnswer }: { run: RunSummary; showAnswer?: boolean }) {
  const [name, setName] = useState(() => lastSigner(useHarness.getState().runs));
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const failed = alreadyFailed(run);

  const decide = (approve: boolean) => {
    const r = signOff(run, { approve, name, note, at: Date.now() });
    if (r.ok) useHarness.getState().replaceRun(r.run);
    else setProblem(r.reason);
  };

  return (
    <div className="mt-2 rounded border border-[var(--os-warn)] p-2" role="group" aria-label="Needs your sign-off" data-harness-signoff={run.runId}>
      <div className="mb-1 flex items-center gap-1.5 text-[12px] font-medium">
        <Icon name="gate" size={12} style={{ color: "var(--os-warn)" }} /> Needs your sign-off
      </div>
      {toSign(run).map((c) => (
        <p key={c.id} className="text-[11.5px]">{c.label}: <span className="text-[var(--muted)]">{c.question}</span></p>
      ))}
      {showAnswer && (
        <div className="mt-1.5 max-h-48 overflow-y-auto rounded border border-[var(--border)] p-2">
          {run.answer ? <Markdown text={run.answer} className="!text-[11.5px]" /> : <span className="text-[11px] text-[var(--muted)]">The answer is empty.</span>}
        </div>
      )}
      {failed.length > 0 && (
        <p className="mt-1.5 text-[11px] text-[var(--muted)]">This check already failed, so the run will not pass even if you approve it: {failed.join(", ")}.</p>
      )}
      <div className="mt-2 grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}>
        <Field label="Your name">
          <input className="os-input text-[12px]" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Note (needed to send back)">
          <input className="os-input text-[12px]" value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
      {problem && <p className="mt-1.5 text-[11px] text-[var(--os-danger)]" role="alert">{problem}</p>}
      <div className="mt-2 flex flex-wrap gap-1.5" data-human-only>
        <button className="os-btn text-[11px]" data-variant="primary" onClick={() => decide(true)}><Icon name="check" size={12} className="mr-1" />Approve</button>
        <button className="os-btn text-[11px]" onClick={() => decide(false)}><Icon name="refresh" size={12} className="mr-1" />Send back</button>
      </div>
    </div>
  );
}

function TurnIntoTest({ run }: { run: RunSummary }) {
  const existing = useHarness((s) => s.tasks.find((t) => t.sourceRunId === run.runId));
  const [open, setOpen] = useState(false);
  if (existing) return <p className="mt-1.5 text-[11px] text-[var(--muted)]">In the golden set as &quot;{existing.title}&quot;. It runs with the next suite.</p>;
  if (!open) {
    return <button className="os-btn mt-2 text-[11px]" onClick={() => setOpen(true)}><Icon name="doubleCheck" size={12} className="mr-1" />Turn into a test</button>;
  }
  return <TestForm run={run} onCancel={() => setOpen(false)} />;
}

function TestForm({ run, onCancel }: { run: RunSummary; onCancel: () => void }) {
  const steps = run.review?.steps ?? [];
  const [wrong, setWrong] = useState("");
  const [expected, setExpected] = useState("");
  const [step, setStep] = useState(steps.at(-1)?.index ?? 0);
  const [anti, setAnti] = useState("");
  const [name, setName] = useState(() => lastSigner(useHarness.getState().runs));
  const [problem, setProblem] = useState<string | null>(null);
  const needsAnti = antiCaseFor(run.objective) === null;

  const add = () => {
    if (needsAnti && !anti.trim()) { setProblem("Write a question this answer would be wrong for."); return; }
    const r = testFromRun(run, { wrongStepIndex: step, whatWasWrong: wrong, expected, correctedBy: name, at: Date.now(), antiObjective: needsAnti ? anti : undefined });
    if (r.ok) useHarness.getState().addTask(r.task);
    else setProblem(r.reason);
  };

  return (
    <div className="mt-2 grid gap-2 rounded border border-[var(--border)] p-2" role="group" aria-label="Turn into a test">
      <div className="text-[12px] font-medium">Turn into a test</div>
      <Field label="What was wrong">
        <input className="os-input text-[12px]" value={wrong} maxLength={500} onChange={(e) => setWrong(e.target.value)} />
      </Field>
      <Field label="The right answer must contain" hint="A figure, or a few exact words. If you write a number, the first one is what gets checked.">
        <input className="os-input text-[12px]" value={expected} maxLength={500} onChange={(e) => setExpected(e.target.value)} />
      </Field>
      {steps.length > 1 && (
        <Field label="Where it went wrong">
          <select className="os-input text-[12px]" value={step} onChange={(e) => setStep(Number(e.target.value))}>
            {steps.map((s) => <option key={s.index} value={s.index}>{`Step ${s.index}${s.tool ? ` (${s.tool})` : ""}${s.thought ? `: ${s.thought.slice(0, 60)}` : ""}`}</option>)}
          </select>
        </Field>
      )}
      {needsAnti && (
        <Field label="A question this answer would be wrong for" hint="The test also asks this and must fail it. That shows it can tell a right answer from a wrong one.">
          <input className="os-input text-[12px]" value={anti} maxLength={500} onChange={(e) => setAnti(e.target.value)} />
        </Field>
      )}
      <Field label="Your name">
        <input className="os-input text-[12px]" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
      </Field>
      {problem && <p className="text-[11px] text-[var(--os-danger)]" role="alert">{problem}</p>}
      <div className="flex flex-wrap gap-1.5" data-human-only>
        <button className="os-btn text-[11px]" data-variant="primary" onClick={add}>Add to the golden set</button>
        <button className="os-btn text-[11px]" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}
