"use client";

/** Runs automations: the assistant's own loop with nobody at the chat, or a ring.
 *
 *  What is due, what may be spent and what is kept is decided in lib/automations.ts. This holds
 *  the queue, the lock between tabs and the notices. One runs at a time in a tab, and nothing runs
 *  while the master switch is off, not even by hand.
 *
 *  Loaded when the first automation has something to do, or with the Automations app. */

import { ring } from "./alarms";
import { bus } from "./bus";
import { isActive, useJobs, type JobAction } from "./jobs";
import { modelPrice } from "./modelcatalog";
import { useSettings } from "./settings";
import { useTriggers } from "./triggers";
import { aiMark, useVFS, vfsSaved, NOT_SAVED } from "./vfs";
import { MAX_AGENT_STEPS, needsApproval, validateToolCall } from "@/lib/aios-agent";
import { parseCheckpoint, planResume, type ResumePlan } from "@/lib/aios-resume";
import { EVENT_GAP_MS, HOW, afterRun, capNext, charged, fitTurns, isAutomation, missedNotice, panelText, settle, slotState, spentOn, withRun, type Automation } from "@/lib/automations";
import { uid } from "@/lib/format";
import { dedupeKeyFor, parseSchedule } from "@/lib/harness/triggers";
import type { AutomationRun, TriggerSpec } from "@/lib/harness/types";
import { freeName } from "@/lib/import-file";
import { noteFileName } from "@/lib/notelinks";
import { wallOf } from "@/lib/recur";
import { runAiosAgent, type RunEnd } from "@/shell/AiosChat";

/** A folder is read once it has been quiet this long, so ten files dropped in are one run. */
const FILE_QUIET_MS = 20_000;
const MAX_FILES = 20;
/** A model that never answers must not hold up every automation after it. */
const MAX_RUN_MS = 10 * 60_000;

const all = () => useTriggers.getState().triggers.filter(isAutomation);
const find = (id: string) => all().find((t) => t.id === id);
const change = (id: string, fn: (t: TriggerSpec) => TriggerSpec) => useTriggers.getState().change(id, fn);
const today = () => new Date(wallOf(Date.now())).toISOString().slice(0, 10);
const nameOf = (t: Automation) => t.name || "Untitled";
export const jobIdOf = (id: string) => `automation-${id}`;

/* ── one at a time, in one tab ───────────────────────────────────────────── */

let queue: Promise<unknown> = Promise.resolve();
const queued = new Set<string>();
let current: AbortController | null = null;

function enqueue(id: string, work: () => Promise<unknown>): Promise<void> {
  if (queued.has(id)) return Promise.resolve();
  queued.add(id);
  const mine = queue.then(work).then(() => {}, (e: unknown) => console.error("[automations]", e)).finally(() => queued.delete(id));
  queue = mine;
  return mine;
}

const lockName = (id: string) => `web-aios-automation-${id}`;
// Missing in older browsers and on plain http, whatever the types say.
const locks = () => navigator.locks as LockManager | undefined;
/** False when another tab is running this one. */
async function alone(id: string, work: () => Promise<unknown>): Promise<boolean> {
  const manager = locks();
  if (!manager) { await work(); return true; }
  return manager.request(lockName(id), { ifAvailable: true }, async (lock) => { if (lock) await work(); return !!lock; });
}
/** The runs on disk. Another tab's are there before this one hears of them. */
function savedRuns(id: string): AutomationRun[] {
  try {
    const saved = JSON.parse(localStorage.getItem(useTriggers.persist.getOptions().name ?? "") ?? "null") as { state?: { triggers?: TriggerSpec[] } } | null;
    return saved?.state?.triggers?.find((t) => t.id === id)?.runs ?? [];
  } catch { return []; }
}

/* ── one run ─────────────────────────────────────────────────────────────── */

interface Start { runId: string; context?: { label: string; text: string }; /** Going on with a run that waited. */ resume?: { plan: ResumePlan; was?: AutomationRun } }

async function perform(id: string, { runId, context, resume }: Start): Promise<void> {
  const t = find(id);
  // Deleted, or the master switch went off, while it waited for its turn.
  if (!t || !useTriggers.getState().armed) return;
  const at = Date.now(), action = t.action, name = nameOf(t), target = { appId: "automations", args: { id } };
  let run: AutomationRun = { id: runId, at: resume?.was?.at ?? at, how: "running", text: "", costUsd: resume?.was?.costUsd ?? 0, ...(resume?.was?.priceKnown === false ? { priceKnown: false } : {}), steps: [...(resume?.was?.steps ?? [])] };
  if (!resume) useTriggers.getState().markFired(id, at);
  if (action.kind === "remind") {
    ring({ id: runId, title: name, body: action.text, snooze: true });
    change(id, (x) => afterRun(x, { ...run, how: "done", text: action.text }).next);
    return;
  }

  const ctrl = new AbortController(), jobs = useJobs.getState(), jobId = jobIdOf(id);
  let late = false;
  const timer = setTimeout(() => { late = true; ctrl.abort(); }, MAX_RUN_MS);
  const actions: JobAction[] = [{ id: "stop", label: "Stop", run: () => ctrl.abort() }];
  current = ctrl;
  change(id, (x) => ({ ...withRun(x, run), waiting: undefined }));
  jobs.start({ id: jobId, title: `Automation: ${name}`, kind: "agent", progress: 0, detail: "Thinking", target, actions });

  const chosen = action.provider && action.model ? { provider: action.provider, model: action.model } : {};
  let end: RunEnd;
  try {
    end = await runAiosAgent(action.prompt, context, resume?.plan, {
      name: `Automation: ${name}`, jobId, actions, ctrl, maxSteps: MAX_AGENT_STEPS, model: chosen,
      note: [
        `This is the automation "${name}", which the user set up. It runs by itself, so the user may not be there to answer. It is now ${new Date().toLocaleString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" })}, local time.`,
        "Put the whole answer in final, as Markdown. Do not use a panel.",
        action.saveTo === "note" ? "Web-AIOS saves that answer as a note: do not write it to a file yourself." : "",
        "Tools marked [asks the user first] stop the run when nobody answers. Use one only if the request needs it.",
      ].filter(Boolean).join("\n"),
      say: (m) => { if (m.role === "tool") run.steps?.push(m.text); },
      room: (sent) => {
        const ai = useSettings.getState().ai, now = find(id) ?? t;
        return capNext({ price: modelPrice(chosen.provider ?? ai.provider, chosen.model ?? ai.model), sent, maxTokens: ai.maxTokens, runUsd: run.costUsd, capRunUsd: now.capRunUsd ?? 0, dayUsd: spentOn(now, today()), capDayUsd: now.capDayUsd ?? 0 });
      },
      onCharge: (c) => {
        run = { ...run, costUsd: +(run.costUsd + c.costUsd).toFixed(6), ...(c.priceKnown || !c.costUsd ? {} : { priceKnown: false }) };
        change(id, (x) => charged(x, today(), c.costUsd));
      },
    });
  } finally {
    clearTimeout(timer);
    if (current === ctrl) current = null;
  }
  if (late) end = { how: "failed", text: "It took longer than 10 minutes." };
  finish(t, { ...run, how: end.how, text: end.text }, end);
}

function finish(t: Automation, ended: AutomationRun, end: RunEnd) {
  const id = t.id, name = nameOf(t), action = t.action, jobs = useJobs.getState(), jobId = jobIdOf(id), target = { appId: "automations", args: { id } };
  let run = ended, trouble = "";
  if (end.how === "done") {
    const answer = [end.text, panelText(end.panel)].filter(Boolean).join("\n\n");
    run = { ...run, text: answer };
    if (action.kind === "agent" && action.saveTo === "note") {
      const vfs = useVFS.getState(), path = freeName(Object.keys(vfs.nodes), `/notes/${noteFileName(`${name} ${today()}`)}`);
      vfs.write(path, `# ${name}\n\n${answer}\n`, { appId: "notes", ...aiMark(`Automation: ${name}`, action.model) });
      run = { ...run, note: path };
      if (!vfsSaved()) trouble = NOT_SAVED;
    }
  }
  const checkpoint = end.how === "waiting" ? end.checkpoint : undefined;
  let off = false;
  change(id, (x) => {
    const r = afterRun(x, run);
    off = r.off;
    return checkpoint ? { ...r.next, waiting: { runId: run.id, question: end.text, checkpoint: { ...checkpoint, convo: fitTurns(checkpoint.convo) } } } : r.next;
  });

  if (run.how === "done") {
    jobs.finish(jobId, "done", run.note ? `Saved to ${run.note}` : run.text.slice(0, 120));
    if (trouble) bus.emit("notify", { title: `${name}: the note was not saved`, body: trouble, kind: "error", target });
    else if (action.kind !== "agent" || action.notify) bus.emit("notify", { title: `${name} is done`, body: run.note ? `Saved to ${run.note}` : run.text.slice(0, 200), kind: "success", target: run.note ? { appId: "notes", args: { path: run.note } } : target });
  } else if (run.how === "waiting") {
    jobs.update(jobId, { actions: [{ id: "review", label: "Review and continue", run: () => { useJobs.getState().remove(jobId); void continueRun(id); } }] });
    jobs.finish(jobId, "timeout", `Nobody answered within 60 seconds: ${end.text}`);
    bus.emit("notify", { title: `${name} is waiting for you`, body: end.text, kind: "warn", target });
  } else if (off) {
    jobs.finish(jobId, "error", run.text);
    bus.emit("notify", { title: `${name} was switched off`, body: `It failed three times in a row. The last time: ${run.text}`, kind: "error", target });
  } else {
    jobs.finish(jobId, "error", run.text);
    // Told once: at its limit for the day, every later run stops the same way.
    const before = find(id)?.runs?.[1]?.how;
    if (run.how !== "stopped" && !(run.how === "capped" && before === "capped")) bus.emit("notify", { title: `${name}: ${HOW[run.how].toLowerCase()}`, body: run.text, kind: "warn", target });
  }
}

/* ── what starts one ─────────────────────────────────────────────────────── */

/** Look at every schedule: run what is due, note what was missed, and offer that. */
export async function checkAutomations(): Promise<void> {
  await closeCutOff();
  if (!useTriggers.getState().armed) return;
  const now = Date.now();
  for (const t of all()) {
    if (!t.enabled || t.kind !== "schedule" || queued.has(t.id)) continue;
    const p = parseSchedule(t.match);
    if (!p.ok) continue;
    const slot = slotState(p.schedule, t.settledAt ?? t.createdAt, now);
    if (slot.state === "wait") continue;
    // The same in every tab, so a slot that another one has taken shows on disk.
    const { id } = t, runId = dedupeKeyFor(id, { slot: slot.at });
    if (slot.state === "missed") {
      change(id, (x) => ({ ...withRun(settle(x, slot.at), { id: runId, at: slot.at, how: "missed", text: "Web-AIOS was closed or asleep.", costUsd: 0 }), missedAt: slot.at }));
      continue;
    }
    void enqueue(id, () => alone(id, async () => {
      const taken = savedRuns(id).some((r) => r.id === runId);
      change(id, (x) => settle(x, slot.at));
      if (!taken) await perform(id, { runId });
    }));
  }
}

/** A run that the page went away from is over. The lock says whether another tab still has it. */
async function closeCutOff() {
  const open = all().flatMap((t) => (t.runs ?? []).filter((r) => r.how === "running" && !queued.has(t.id)).map((r) => ({ id: t.id, r })));
  if (!open.length) return;
  const held = await locks()?.query().then((q) => new Set(q.held?.map((l) => l.name)), () => null);
  for (const { id, r } of open) {
    if (held ? held.has(lockName(id)) : Date.now() - r.at < MAX_RUN_MS + EVENT_GAP_MS) continue;
    // Its end may have been written since: the disk is read after the lock was seen to be free.
    if (queued.has(id) || savedRuns(id).find((x) => x.id === r.id)?.how !== "running") continue;
    change(id, (x) => withRun(x, { ...r, how: "stopped", text: "Web-AIOS was closed before it finished." }));
  }
}

const elsewhere = (t: Automation) => bus.emit("notify", { title: `${nameOf(t)} is already running`, body: "It is running in another tab.", kind: "info" });

export async function runNow(id: string): Promise<void> {
  const t = find(id);
  if (!t) return;
  if (!useTriggers.getState().armed) { bus.emit("notify", { title: "Automations are switched off", body: "Switch them on in Automations first.", kind: "info", target: { appId: "automations" } }); return; }
  let context: Start["context"];
  if (t.kind === "file") {
    const inside = Object.values(useVFS.getState().nodes).filter((n) => n.kind === "file" && n.path.startsWith(t.match === "/" ? "/" : `${t.match}/`)).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_FILES);
    context = { label: "the list of files in the folder", text: inside.map((n) => n.path).join("\n") || "(no files)" };
  }
  await enqueue(id, async () => { if (!(await alone(id, () => perform(id, { runId: uid("run"), context })))) elsewhere(t); });
}

/** Go on with a run that stopped at a question. The question is asked again. */
export async function continueRun(id: string): Promise<void> {
  const t = find(id), w = t?.waiting;
  if (!t || !w) return;
  if (!useTriggers.getState().armed) return runNow(id);
  // However old it is: the person asked for it. Everything else about it is checked like a model's reply.
  const raw = w.checkpoint as { savedAt?: unknown }, cp = parseCheckpoint(raw, Number(raw.savedAt));
  const call = cp?.pending && validateToolCall(cp.pending.tool, cp.pending.args);
  const plan = cp && planResume({ ...cp, pending: cp.pending && call?.kind === "tool" ? { ...cp.pending, args: call.args } : null }, needsApproval, MAX_AGENT_STEPS);
  if (!plan) { change(id, (x) => ({ ...x, waiting: undefined })); return runNow(id); }
  await enqueue(id, async () => { if (!(await alone(id, () => perform(id, { runId: w.runId, resume: { plan, was: t.runs?.find((r) => r.id === w.runId) } })))) elsewhere(t); });
}
export const dropWaiting = (id: string) => {
  change(id, (x) => ({ ...x, waiting: undefined }));
  const job = useJobs.getState().jobs.find((j) => j.id === jobIdOf(id));
  if (job && !isActive(job)) useJobs.getState().remove(job.id);
};

const changed = new Map<string, { paths: Set<string>; timer: ReturnType<typeof setTimeout> | undefined }>();
export function fileChanged(id: string, path: string): void {
  const c = changed.get(id) ?? { paths: new Set<string>(), timer: undefined };
  changed.set(id, c);
  if (c.paths.size < MAX_FILES) c.paths.add(path);
  const go = () => {
    // Still busy with the files before these.
    if (queued.has(id)) { c.timer = setTimeout(go, FILE_QUIET_MS); return; }
    changed.delete(id);
    const paths = [...c.paths].filter((p) => useVFS.getState().read(p)?.kind === "file");
    if (paths.length && find(id)?.enabled) void enqueue(id, () => alone(id, () => perform(id, { runId: uid("run"), context: { label: "the list of files that changed", text: paths.join("\n") } })));
  };
  clearTimeout(c.timer);
  c.timer = setTimeout(go, FILE_QUIET_MS);
}

export function eventHappened(id: string, event: string, payload: unknown): void {
  const t = find(id);
  // What happens during a run may be its own doing.
  if (!t || queued.size || Date.now() - (t.lastFiredAt ?? 0) < EVENT_GAP_MS) return;
  let said = "";
  try { said = JSON.stringify(payload)?.slice(0, 2000) ?? ""; } catch { /* a payload with a cycle: the name will do */ }
  void enqueue(id, () => alone(id, () => perform(id, { runId: uid("run"), context: { label: `the app event ${event}`, text: said || "(nothing)" } })));
}

/* ── missed while the app was closed ─────────────────────────────────────── */

export const missedOnes = (triggers: readonly TriggerSpec[]) => triggers.filter(isAutomation).filter((t) => t.missedAt !== undefined);
export const skipMissed = () => { for (const t of missedOnes(all())) change(t.id, (x) => ({ ...x, missedAt: undefined })); };
export const runMissed = () => { const list = missedOnes(all()); skipMissed(); for (const t of list) void runNow(t.id); };

const MISSED = "automations-missed";
function offerMissed() {
  const { armed, triggers } = useTriggers.getState(), jobs = useJobs.getState(), have = jobs.jobs.find((j) => j.id === MISSED), list = armed ? missedOnes(triggers) : [];
  if (!list.length) { if (have) jobs.remove(MISSED); return; }
  const { title, body } = missedNotice(list.map(nameOf));
  if (have?.title === title && have.detail === body) return;
  jobs.start({ id: MISSED, kind: "task", status: "blocked", title, detail: body, target: { appId: "automations" }, actions: [{ id: "run", label: "Run them", run: runMissed }, { id: "skip", label: "Skip", run: skipMissed }] });
}
offerMissed();
useTriggers.subscribe((s, was) => {
  if (was.armed && !s.armed) current?.abort();
  if (s.triggers !== was.triggers || s.armed !== was.armed) offerMissed();
});
