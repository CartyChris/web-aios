"use client";

/** The day tools against the live Calendar, Tasks and Memory Vault, for every agent. What each
 *  one does is in lib/day-tools.ts. Asking the person first is the caller's job. */

import { bus } from "./bus";
import { newId, useAlarms } from "./alarms";
import { useJobs, isActive } from "./jobs";
import { useSettings } from "./settings";
import { useTasks } from "./tasks";
import { useVault } from "./vault";
import { newSweep, sweepText } from "@/lib/backup-secrets";
import { isDayTool } from "@/lib/day-tool-spec";
import { describeDayCall as describe, planDay, undoChange, type DayChange, type DayData } from "@/lib/day-tools";
import { uid } from "@/lib/format";
import { remainingSteps, stepProgress, type StepStatus } from "@/lib/run-resume";

export { DAY_TOOLS, isDayTool } from "@/lib/day-tool-spec";

const known = () => Object.values(useSettings.getState().ai.keys ?? {}).filter((k): k is string => typeof k === "string");
const data = (now: number): DayData => ({
  events: useAlarms.getState().events, tasks: useTasks.getState().tasks, columns: useTasks.getState().columns, memories: useVault.getState().memories,
  now, newId: (kind) => (kind === "event" ? newId() : uid(kind === "task" ? "task" : "mem")), known: known(),
});

/** When the person was last shown the question for these arguments. "In 10 minutes" means ten
 *  minutes from then, however long they took to answer. */
const asked = new WeakMap<object, number>();

/** The approval question. Pass the same args object to runDayTool, so that what runs is what was shown. */
export function describeDayCall(tool: string, args: Record<string, unknown>): string {
  const now = Date.now();
  asked.set(args, now);
  return describe(tool, args, data(now));
}

const stores = {
  events: { get: () => useAlarms.getState().events, set: (events: DayData["events"]) => useAlarms.setState({ events: [...events] }), app: "calendar" },
  tasks: { get: () => useTasks.getState().tasks, set: (tasks: DayData["tasks"]) => useTasks.setState({ tasks: [...tasks] }), app: "tasks" },
  memories: { get: () => useVault.getState().memories, set: (memories: DayData["memories"]) => useVault.setState({ memories: [...memories] }), app: "vault" },
} as const;
type Item = { id: string };
interface Store { get: () => readonly Item[]; set: (list: readonly Item[]) => void; app: string }

/** False when the browser would not keep it; the list is then put back as it was. */
function save(s: Store, list: readonly Item[]): boolean {
  const before = s.get();
  try { s.set(list); return true; } catch { /* storage is full or blocked */ }
  try { s.set(before); } catch { /* the list is back; only the saving fails again */ }
  return false;
}

const UNDO = "day-undo-", UNDOS = 10;
function tell(change: DayChange, before: readonly Item[], s: Store, notice: { title: string; body: string }, by: string) {
  const after = Object.values(change)[0] as Item[], jobs = useJobs.getState(), id = `${UNDO}${newId()}`, target = { appId: s.app };
  // The list of jobs is short, and old undos must not push running work off it.
  for (const j of jobs.jobs.filter((x) => x.id.startsWith(UNDO)).slice(UNDOS - 1)) jobs.remove(j.id);
  // A notification shows the buttons of the job it names.
  jobs.start({
    id, kind: "agent", status: "done", title: notice.title, detail: notice.body, target,
    actions: [{ id: "undo", label: "Undo", run: () => {
      if (!save(s, undoChange(s.get(), before, after))) { bus.emit("notify", { title: "Could not undo", body: "This browser's storage is full or blocked.", kind: "error" }); return; }
      useJobs.getState().remove(id);
      bus.emit("notify", { title: `Undone: ${notice.title}`, kind: "info", target });
    } }],
  });
  bus.emit("notify", { title: notice.title, body: `${notice.body}. By ${by}.`, kind: "success", jobId: id, target });
}

/** What is going, waiting, or was cut off. */
async function unfinishedRuns(): Promise<string[]> {
  const STATE = { running: "running", blocked: "waiting for the user", timeout: "timed out waiting for the user" } as Record<string, string>;
  // The chat or automation that asks is itself a running job.
  const out = useJobs.getState().jobs.filter((j) => j.kind !== "load" && (isActive(j) || j.status === "timeout") && !(j.status === "running" && /^(AIOS Chat|Automation):/.test(j.title))).map((j) => `${j.title} (${STATE[j.status]})`);
  try {
    const loop = await import("./looprun");
    await loop.refreshSaved();
    const cut = loop.useLoopRun.getState().saved;
    if (cut) out.push(`Agent Loop: ${cut.inputs.objective} (stopped, can be resumed in Agent Loop)`);
  } catch { /* offline before the Agent Loop was ever loaded: the rest still stands */ }
  try {
    // Deep Work's store lives in its app, so its saved copy is read, as kernel/activity.ts reads Chat's.
    const plans = (JSON.parse(localStorage.getItem("webaios.deepwork.v1") ?? "null") as { state?: { plans?: unknown } } | null)?.state?.plans;
    for (const p of (Array.isArray(plans) ? plans : []) as Array<{ goal?: unknown; stages?: Array<{ id: string; status: StepStatus }> } | null>) {
      if (typeof p?.goal !== "string" || !Array.isArray(p.stages)) continue;
      const { done, total } = stepProgress(p.stages);
      if (done && remainingSteps(p.stages).length) out.push(`Deep Work: ${p.goal} (${done} of ${total} stages done)`);
    }
  } catch { /* damaged or blocked storage */ }
  return out;
}

export async function dayCall(tool: string, args: Record<string, unknown>, by = "an agent"): Promise<{ text: string; isError?: boolean }> {
  const runs = tool === "day_brief" ? await unfinishedRuns() : [];
  const plan = planDay(tool, args, { ...data(asked.get(args) ?? Date.now()), runs });
  if (!plan.ok) return { text: plan.error, isError: true };
  // A key someone wrote into a note must not go to a model.
  if (!plan.change) return { text: sweepText(plan.text, newSweep(known())) };
  const [key, list] = Object.entries(plan.change)[0] as [keyof typeof stores, readonly Item[]], s = stores[key] as unknown as Store, before = s.get();
  if (!save(s, list)) return { text: "Nothing was changed: this browser's storage is full or blocked. Tell the user.", isError: true };
  tell(plan.change, before, s, plan.notice, by);
  return { text: plan.text };
}
export const runDayTool = async (tool: string, args: Record<string, unknown>, by?: string): Promise<string> => (await dayCall(tool, args, by)).text;
