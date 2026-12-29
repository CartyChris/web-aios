"use client";

import { useState } from "react";
import type { AppProps } from "@/kernel/types";
import { continueRun, dropWaiting, jobIdOf, missedOnes, runMissed, runNow, skipMissed } from "@/kernel/automation-run";
import { goTo, isActive, useJobs } from "@/kernel/jobs";
import { useTriggers } from "@/kernel/triggers";
import { useVFS } from "@/kernel/vfs";
import { costLabel } from "@/lib/ai-cost";
import { STARTERS } from "@/lib/automation-starters";
import {
  EMPTY_DRAFT, EVENTS, EVERY_DAY, HOW, WORKDAYS, draftProblem, fromDraft, isAutomation, missedNotice, nextRun, toDraft, whenText,
  type Automation, type Draft, type When,
} from "@/lib/automations";
import { cn } from "@/lib/cn";
import { uid } from "@/lib/format";
import type { AutomationRun } from "@/lib/harness/types";
import { momentOf, wallOf } from "@/lib/recur";
import { useNow } from "@/lib/useNow";
import { Icon } from "@/shell/icons";
import { ModelOverride } from "@/shell/ModelOverride";
import { ErrorNote, Field, Markdown } from "./_ui";

/* Things that run by themselves, set up in a minute. The rules are in lib/automations.ts, the runs
   in kernel/automation-run.ts and the timers in lib/harness-triggers.ts, so they go on with this
   window closed. The master switch is the trigger layer's: Harness has the same one. */

const WEEK = [[1, "Mon", "Monday"], [2, "Tue", "Tuesday"], [3, "Wed", "Wednesday"], [4, "Thu", "Thursday"], [5, "Fri", "Friday"], [6, "Sat", "Saturday"], [0, "Sun", "Sunday"]] as const;
const dateTime = (ms: number) => new Date(ms).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const COLOR: Record<AutomationRun["how"], string> = { running: "var(--accent)", done: "var(--os-ok)", failed: "var(--os-danger)", waiting: "var(--os-warn)", capped: "var(--os-warn)", stopped: "var(--muted)", missed: "var(--os-warn)" };

type View = { at: "list" } | { at: "pick" } | { at: "edit"; id?: string; draft: Draft };

export default function Automations({ args }: AppProps) {
  const triggers = useTriggers((s) => s.triggers), armed = useTriggers((s) => s.armed);
  const list = triggers.filter(isAutomation), harness = triggers.filter((t) => !isAutomation(t) && t.enabled).length, missed = armed ? missedOnes(triggers) : [];
  const [view, setView] = useState<View>({ at: "list" });
  const asked = typeof args?.id === "string" ? args.id : null;
  const [open, setOpen] = useState<string | null>(asked);
  // A notice about one opens it here, also when this window is already there.
  const [seen, setSeen] = useState(asked);
  if (asked !== seen) { setSeen(asked); if (asked) { setOpen(asked); setView({ at: "list" }); } }

  if (view.at === "edit") return <Editor key={view.id ?? "new"} id={view.id} start={view.draft} onClose={() => setView({ at: "list" })} />;
  return (
    <div className="h-full overflow-y-auto p-3">
      <div className="mx-auto grid max-w-3xl gap-3">
        <div className="os-card flex items-center gap-3" data-human-only>
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-medium">Automations are {armed ? "on" : "off"}</div>
            <div className="text-[11.5px] text-[var(--muted)]">
              {armed ? "They run by themselves" : "Nothing runs until you switch this on. Then they run by themselves"}, only while Web-AIOS is open in a tab.
              {harness > 0 && ` This switch is also for ${harness} ${harness === 1 ? "trigger" : "triggers"} in Harness.`}
            </div>
          </div>
          <button className="os-btn" data-variant={armed ? undefined : "primary"} role="switch" aria-checked={armed} aria-label="Run automations" onClick={() => useTriggers.getState().setArmed(!armed)}>{armed ? "Switch off" : "Switch on"}</button>
        </div>

        {missed.length > 0 && (
          <div className="os-card !border-[var(--os-warn)]" data-human-only>
            <div className="text-[13px] font-medium">{missedNotice(missed.map((t) => t.name ?? "")).title}</div>
            <div className="mb-2 text-[11.5px] text-[var(--muted)]">{missedNotice(missed.map((t) => t.name ?? "")).body}</div>
            <div className="flex gap-1.5">
              <button className="os-btn" data-variant="primary" onClick={runMissed}>Run them</button>
              <button className="os-btn" onClick={skipMissed}>Skip</button>
            </div>
          </div>
        )}

        {view.at === "list" && list.length > 0 ? (
          <>
            <button className="os-btn justify-self-start" onClick={() => setView({ at: "pick" })}><Icon name="plus" size={12} /> New automation</button>
            {list.map((t) => <Row key={t.id} t={t} armed={armed} open={open === t.id} onOpen={() => setOpen(open === t.id ? null : t.id)} onEdit={() => setView({ at: "edit", id: t.id, draft: toDraft(t) })} />)}
          </>
        ) : (
          <>
            <div className="flex items-center gap-2">
              <div className="flex-1 text-[13px] font-medium">Start from one of these</div>
              {list.length > 0 && <button className="os-btn" onClick={() => setView({ at: "list" })}>Cancel</button>}
            </div>
            <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 230px), 1fr))" }}>
              {STARTERS.map((s) => (
                <button key={s.id} className="os-card flex flex-col items-start gap-1 text-left hover:border-[var(--accent)]" aria-label={s.draft.name} onClick={() => setView({ at: "edit", draft: s.draft })}>
                  <span className="flex items-center gap-1.5 text-[13px] font-medium"><Icon name={s.icon} size={14} /> {s.draft.name}</span>
                  <span className="text-[11.5px] text-[var(--muted)]">{s.about}</span>
                </button>
              ))}
            </div>
            <button className="os-btn justify-self-start" onClick={() => setView({ at: "edit", draft: EMPTY_DRAFT })}><Icon name="plus" size={12} /> Start from nothing</button>
          </>
        )}
      </div>
    </div>
  );
}

function Row({ t, armed, open, onOpen, onEdit }: { t: Automation; armed: boolean; open: boolean; onOpen: () => void; onEdit: () => void }) {
  const now = useNow(20_000), job = useJobs((s) => s.jobs.find((j) => j.id === jobIdOf(t.id))), busy = !!job && isActive(job);
  const name = t.name || "Untitled", next = nextRun(t, now), runs = t.runs ?? [], last = runs[0];
  const [sure, setSure] = useState(false);
  return (
    <div className={cn("os-card grid gap-2", !t.enabled && "opacity-75")} data-automation={t.id}>
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-40 flex-1">
          <div className="text-[13.5px] font-medium [overflow-wrap:anywhere]">{name}</div>
          <div className="text-[11.5px] text-[var(--muted)]">
            {whenText(t.kind, t.match, (wall) => dateTime(momentOf(wall)))}
            {!t.enabled ? ". Off" : next !== null ? `. Next: ${dateTime(next)}${armed ? "" : ", once automations are on"}` : ""}
          </div>
          {last && !busy && <div className="mt-0.5 text-[11.5px]"><span style={{ color: COLOR[last.how] }}>{HOW[last.how]}</span> <span className="text-[var(--muted)]">{dateTime(last.at)}</span></div>}
        </div>
        <button className="os-btn" role="switch" aria-checked={t.enabled} aria-label={`${name} on`} data-human-only onClick={() => useTriggers.getState().setEnabled(t.id, !t.enabled)}>{t.enabled ? "On" : "Off"}</button>
      </div>

      {busy && (
        <div className="rounded-md border border-[var(--border)] p-2 text-[12px]" role="status" data-human-only>
          <div className="mb-1.5 max-h-40 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{job.detail}</div>
          <div className="flex gap-1.5">{job.actions?.map((a) => <button key={a.id} className="os-btn" onClick={a.run}>{a.label}</button>)}</div>
        </div>
      )}
      {t.waiting && !busy && (
        <div className="rounded-md border border-[var(--os-warn)] p-2 text-[12px]" data-human-only>
          <div className="mb-1.5 whitespace-pre-wrap [overflow-wrap:anywhere]">It stopped at a question: {t.waiting.question}</div>
          <div className="flex gap-1.5">
            <button className="os-btn" data-variant="primary" disabled={!armed} onClick={() => void continueRun(t.id)}>Review and continue</button>
            <button className="os-btn" onClick={() => dropWaiting(t.id)}>Forget it</button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-1.5">
        <button className="os-btn" disabled={!armed || busy} title={armed ? undefined : "Switch automations on first"} onClick={() => void runNow(t.id)}><Icon name="play" size={11} /> Run now</button>
        <button className="os-btn" onClick={onEdit}>Edit</button>
        <button className="os-btn" aria-expanded={open} onClick={onOpen}>{`History (${runs.length})`}</button>
        <div className="flex-1" />
        {sure
          ? <><button className="os-btn" onClick={() => { job?.actions?.find((a) => a.id === "stop")?.run(); useTriggers.getState().remove(t.id); }}>Delete it</button><button className="os-btn" onClick={() => setSure(false)}>Keep it</button></>
          : <button className="os-btn" aria-label={`Delete ${name}`} onClick={() => setSure(true)}><Icon name="trash" size={12} /></button>}
      </div>

      {open && (runs.length === 0
        ? <div className="text-[12px] text-[var(--muted)]">It has not run yet.</div>
        : <ul className="grid gap-1.5" aria-label={`Runs of ${name}`}>{runs.map((r) => <Run key={r.id} r={r} />)}</ul>)}
    </div>
  );
}

function Run({ r }: { r: AutomationRun }) {
  const there = useVFS((s) => !!r.note && !!s.nodes[r.note]);
  return (
    <li className="rounded-md border border-[var(--border)] p-2 text-[12px]" data-how={r.how}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span style={{ color: COLOR[r.how] }}>{HOW[r.how]}</span>
        <span className="text-[var(--muted)]">{dateTime(r.at)}, {costLabel(r)}</span>
        <div className="flex-1" />
        {there && <button className="os-btn" onClick={() => goTo({ appId: "notes", args: { path: r.note } })}><Icon name="notes" size={11} /> Open note</button>}
      </div>
      {r.text && (
        <details>
          <summary className="cursor-pointer py-1.5 text-[var(--muted)]">{r.how === "done" ? "What it said" : "What happened"}</summary>
          <Markdown text={r.text} className="!text-[12px]" />
          {!!r.steps?.length && <ol className="mt-1.5 grid gap-0.5 font-mono text-[11px] text-[var(--muted)]">{r.steps.map((s, i) => <li key={i} className="[overflow-wrap:anywhere]">{s}</li>)}</ol>}
        </details>
      )}
    </li>
  );
}

/* ── the editor ──────────────────────────────────────────────────────────── */

const same = (a: readonly number[], b: readonly number[]) => a.length === b.length && b.every((d) => a.includes(d));
type Pick = "daily" | "weekdays" | "days" | "hours" | "once" | "file" | "event";
const pickOf = (w: When): Pick => (w.on !== "days" ? w.on : same(w.days, EVERY_DAY) ? "daily" : same(w.days, WORKDAYS) ? "weekdays" : "days");

function Editor({ id, start, onClose }: { id?: string; start: Draft; onClose: () => void }) {
  const [d, setD] = useState(start), [problem, setProblem] = useState<string | null>(null);
  // Chosen, not worked out: ticking Monday to Friday by hand must not swap the day buttons away.
  const [pick, setPick] = useState<Pick>(() => pickOf(start.when));
  const [other, setOther] = useState(() => start.when.on === "event" && !EVENTS.some((e) => e.id === (start.when as { event: string }).event));
  const set = (p: Partial<Draft>) => { setD((x) => ({ ...x, ...p })); setProblem(null); };
  const when = d.when, time = when.on === "days" ? when.time : "08:00";

  const choose = (p: Pick) => {
    setPick(p);
    const tomorrow = new Date(wallOf(Date.now()) + 86_400_000).toISOString().slice(0, 10);
    set({ when: p === "hours" ? { on: "hours", hours: 3 } : p === "once" ? { on: "once", at: `${tomorrow}T09:00` } : p === "file" ? { on: "file", folder: "/Inbox" } : p === "event" ? { on: "event", event: EVENTS[0].id } : { on: "days", time, days: p === "daily" ? EVERY_DAY : p === "weekdays" ? WORKDAYS : when.on === "days" ? when.days : [1] } });
  };
  const save = () => {
    const now = Date.now(), wrong = draftProblem(d, now);
    if (wrong) { setProblem(wrong); return; }
    const store = useTriggers.getState(), made = fromDraft(d, { id: id ?? uid("auto"), now });
    // Changed as it is now: it may have run while this was open.
    if (id && store.triggers.some((t) => t.id === id)) store.change(id, (was) => fromDraft(d, { id, now, was })); else store.save(made);
    // So that there is somewhere to put the files.
    if (made.kind === "file" && made.match !== "/") useVFS.getState().mkdir(made.match);
    onClose();
  };

  return (
    <form className="h-full overflow-y-auto p-3" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <div className="mx-auto grid max-w-2xl gap-3">
        <Field label="Name"><input className="os-input w-full" aria-label="Name" value={d.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} /></Field>
        <Field label="What happens">
          <select className="os-input w-full" aria-label="What happens" value={d.does} onChange={(e) => set({ does: e.target.value === "remind" ? "remind" : "agent" })}>
            <option value="agent">The assistant does something</option>
            <option value="remind">Remind me, without a model</option>
          </select>
        </Field>
        <Field label={d.does === "agent" ? "What to do" : "What to say"} hint={d.does === "agent" ? "It can read your calendar, tasks, notes and the web by itself. It asks before it changes anything." : undefined}>
          <textarea className="os-input w-full" rows={d.does === "agent" ? 5 : 2} aria-label={d.does === "agent" ? "What to do" : "What to say"} value={d.prompt} maxLength={8000} onChange={(e) => set({ prompt: e.target.value })} />
        </Field>

        <div className="grid gap-2">
          <Field label="When">
            <select className="os-input w-full" aria-label="When" value={pick} onChange={(e) => choose(e.target.value as Pick)}>
              <option value="daily">Every day</option>
              <option value="weekdays">Weekdays</option>
              <option value="days">On chosen days</option>
              <option value="hours">Every few hours</option>
              <option value="once">Once</option>
              <option value="file">When a file in a folder changes</option>
              <option value="event">When something happens in an app</option>
            </select>
          </Field>
          {pick === "days" && when.on === "days" && (
            <div className="flex flex-wrap gap-1" role="group" aria-label="Days">
              {WEEK.map(([n, short, long]) => {
                const on = when.days.includes(n);
                return <button key={n} type="button" className="os-btn" aria-label={long} aria-pressed={on} style={on ? { background: "var(--accent)", color: "var(--on-accent)" } : undefined} onClick={() => set({ when: { ...when, days: on ? when.days.filter((x) => x !== n) : [...when.days, n] } })}>{short}</button>;
              })}
            </div>
          )}
          {when.on === "days" && <input type="time" className="os-input !w-auto justify-self-start" aria-label="Time" value={when.time} onChange={(e) => set({ when: { ...when, time: e.target.value } })} />}
          {when.on === "hours" && <label className="flex items-center gap-2 text-[12.5px]">Every <input type="number" className="os-input !w-20" aria-label="Hours" min={1} max={720} value={when.hours || ""} onChange={(e) => set({ when: { on: "hours", hours: Number(e.target.value) } })} /> hours</label>}
          {when.on === "once" && <input type="datetime-local" className="os-input !w-auto justify-self-start" aria-label="Date and time" value={when.at} onChange={(e) => set({ when: { on: "once", at: e.target.value } })} />}
          {when.on === "file" && <Field label="Folder" hint="It waits until the folder has been quiet for 20 seconds, then reads what changed."><input className="os-input w-full" aria-label="Folder" value={when.folder} onChange={(e) => set({ when: { on: "file", folder: e.target.value } })} /></Field>}
          {when.on === "event" && (
            <>
              <select className="os-input w-full" aria-label="App event" value={other ? "other" : when.event} onChange={(e) => { setOther(e.target.value === "other"); set({ when: { on: "event", event: e.target.value === "other" ? "" : e.target.value } }); }}>
                {EVENTS.map((e) => <option key={e.id} value={e.id}>{e.label[0].toUpperCase() + e.label.slice(1)}</option>)}
                <option value="other">Another event, by its name</option>
              </select>
              {other && <input className="os-input w-full" aria-label="Event name" placeholder="app:open" value={when.event} onChange={(e) => set({ when: { on: "event", event: e.target.value } })} />}
            </>
          )}
        </div>

        {d.does === "agent" && (
          <>
            <Field label="Where the answer goes">
              <select className="os-input w-full" aria-label="Where the answer goes" value={d.saveTo} onChange={(e) => set({ saveTo: e.target.value === "note" ? "note" : "none" })}>
                <option value="note">A new note each time</option>
                <option value="none">Only the history here</option>
              </select>
            </Field>
            <label className="flex min-h-[28px] items-center gap-2 text-[12.5px]"><input type="checkbox" checked={d.notify} onChange={(e) => set({ notify: e.target.checked })} /> Tell me when it is done</label>
            <div>
              <div className="os-label mb-1">Model</div>
              <ModelOverride id="automation" value={{ provider: d.provider, model: d.model }} onChange={(v) => set({ provider: v.provider, model: v.model })} />
            </div>
            <div className="flex flex-wrap gap-3">
              <Field label="Most it may spend per run ($)"><input type="number" className="os-input !w-28" aria-label="Limit per run" min={0.01} step={0.01} value={d.capRunUsd || ""} onChange={(e) => set({ capRunUsd: Number(e.target.value) })} /></Field>
              <Field label="Per day ($)"><input type="number" className="os-input !w-28" aria-label="Limit per day" min={0.01} step={0.01} value={d.capDayUsd || ""} onChange={(e) => set({ capDayUsd: Number(e.target.value) })} /></Field>
            </div>
          </>
        )}
        <ErrorNote error={problem} />
        <div className="flex gap-1.5">
          <button className="os-btn" data-variant="primary" type="submit" data-human-only>{id ? "Save" : "Create"}</button>
          <button className="os-btn" type="button" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </form>
  );
}
