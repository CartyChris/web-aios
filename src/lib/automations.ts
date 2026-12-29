/* Automations: triggers that ask the assistant, or ring, instead of starting a harness run.

   They are kept and matched by the harness trigger layer (lib/harness/triggers.ts). What is here
   is what they add: when a time slot is due and when it is missed, what a run may still spend,
   what is remembered of it, and all of it in words. kernel/automation-run.ts does the running.

   PURE. */

import { costOf, overBudget, type Price } from "./ai-cost";
import type { Panel } from "./aios-agent";
import type { ConvoTurn } from "./aios-resume";
import { newTrigger, parseSchedule, slotAfter, slotBefore, type Schedule } from "./harness/triggers";
import type { AutomationRun, TriggerAction, TriggerKind, TriggerSpec } from "./harness/types";
import { estimateTokens } from "./providers";
import { DAY, WEEKDAYS } from "./recur";

export type Automation = TriggerSpec & { action: Exclude<TriggerAction, { kind: "harness" }> };
export const isAutomation = (t: TriggerSpec): t is Automation => t.action !== undefined && t.action.kind !== "harness";

export const DEFAULT_CAP_RUN = 0.1, DEFAULT_CAP_DAY = 0.5;
/** Later than this and a run is missed: a plan for the morning is no use in the afternoon. */
export const LATE_MS = 10 * 60_000;
export const MAX_RUNS = 20;
export const MAX_FAILS = 3;
/** An app event sets the same automation off at most this often. */
export const EVENT_GAP_MS = 60_000;

/* ── when, as a person picks it ──────────────────────────────────────────── */

export type When =
  | { on: "days"; days: number[]; time: string }
  | { on: "hours"; hours: number }
  | { on: "once"; at: string }
  | { on: "file"; folder: string }
  | { on: "event"; event: string };

export const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6], WORKDAYS = [1, 2, 3, 4, 5];
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const sameDays = (a: readonly number[], b: readonly number[]) => a.length === b.length && b.every((d) => a.includes(d));
const two = (n: number) => String(n).padStart(2, "0");

/** The app events worth offering by name. Any other can be typed. */
export const EVENTS: ReadonlyArray<{ id: string; label: string }> = [
  { id: "intel:watch-refreshed", label: "a watch in Signals refreshes" },
  { id: "linux:on", label: "Linux starts" },
  { id: "celebrate", label: "you win a game" },
];
/** Sent by a run itself, or many times a minute: such an automation would set itself off. */
const LOUD = new Set(["*", "notify", "span", "activity", "vfs:write"]);

export function toMatch(w: When): { kind: TriggerKind; match: string } {
  switch (w.on) {
    case "days": return { kind: "schedule", match: `at:${w.time}${sameDays(w.days, EVERY_DAY) ? "" : ` ${[...w.days].sort().map((d) => WEEKDAYS[d]).join(",")}`}` };
    case "hours": return { kind: "schedule", match: `every:${w.hours}h` };
    case "once": return { kind: "schedule", match: `once:${w.at}` };
    case "file": return { kind: "file", match: w.folder.trim().replace(/(.)\/+$/, "$1") };
    case "event": return { kind: "event", match: w.event.trim() };
  }
}
export function toWhen(kind: TriggerKind, match: string): When {
  if (kind === "file") return { on: "file", folder: match };
  if (kind === "event") return { on: "event", event: match };
  const p = parseSchedule(match);
  if (p.ok && p.schedule.kind === "at") return { on: "days", days: p.schedule.days ?? EVERY_DAY, time: `${two(p.schedule.hour)}:${two(p.schedule.minute)}` };
  if (p.ok && p.schedule.kind === "once") return { on: "once", at: new Date(p.schedule.wall).toISOString().slice(0, 16) };
  return { on: "hours", hours: p.ok && p.schedule.kind === "every" ? Math.max(1, Math.round(p.schedule.ms / 3_600_000)) : 1 };
}

const listed = (l: string[]) => (l.length > 1 ? `${l.slice(0, -1).join(", ")} and ${l[l.length - 1]}` : l[0]);
/** "Weekdays at 08:00". `date` writes a date and time given as recur.ts holds it. */
export function whenText(kind: TriggerKind, match: string, date: (wall: number) => string): string {
  if (kind === "file") return `When a file in ${match} changes`;
  if (kind === "event") return `When ${EVENTS.find((e) => e.id === match)?.label ?? `the app event "${match}" happens`}`;
  const p = parseSchedule(match);
  if (!p.ok) return "No time set";
  const s = p.schedule;
  if (s.kind === "once") return `Once, ${date(s.wall)}`;
  if (s.kind === "every") {
    const [n, unit] = ([[DAY, "day"], [3_600_000, "hour"], [60_000, "minute"]] as const).map(([ms, u]) => [s.ms / ms, u] as const).find(([x]) => Number.isInteger(x)) ?? [Math.round(s.ms / 60_000), "minute"];
    return n === 1 ? `Every ${unit}` : `Every ${n} ${unit}s`;
  }
  const time = `${two(s.hour)}:${two(s.minute)}`, days = s.days ?? EVERY_DAY;
  if (sameDays(days, EVERY_DAY)) return `Every day at ${time}`;
  if (sameDays(days, WORKDAYS)) return `Weekdays at ${time}`;
  // Monday first, as a week is read.
  return `${listed([...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((d) => `${DAY_NAMES[d]}s`))} at ${time}`;
}

/* ── due, missed, next ───────────────────────────────────────────────────── */

export type Slot = { state: "wait"; next: number | null } | { state: "due" | "missed"; at: number };

/** Where a schedule stands. Several slots that went by count as one, the last of them. */
export function slotState(s: Schedule, settledAt: number, now: number): Slot {
  // A clock that was far ahead and has been put right must not hold it back for ever.
  const from = settledAt - now > DAY ? now : settledAt;
  let last: number | null, next: number | null;
  if (s.kind === "every") {
    const gone = Math.max(0, Math.floor((now - from) / s.ms));
    last = from + gone * s.ms;
    next = last + s.ms;
  } else {
    last = slotBefore(s, now);
    next = slotAfter(s, Math.max(now, from));
  }
  if (last === null || last <= from) return { state: "wait", next };
  return { state: now - last > LATE_MS ? "missed" : "due", at: last };
}

/** When it runs next, or null: it is off, it has no time, or there is none left. */
export function nextRun(t: TriggerSpec, now: number): number | null {
  if (!t.enabled || t.kind !== "schedule") return null;
  const p = parseSchedule(t.match);
  if (!p.ok) return null;
  let s = slotState(p.schedule, t.settledAt ?? t.createdAt, now);
  if (s.state === "missed") s = slotState(p.schedule, s.at, now);
  return s.state === "wait" ? s.next : s.at;
}

/** A slot dealt with. One that comes once is over then, so it goes off. */
export const settle = <T extends TriggerSpec>(t: T, at: number): T => ({ ...t, settledAt: Math.max(at, t.settledAt ?? 0), ...(t.match.startsWith("once:") ? { enabled: false } : {}) });

/** Switched on, or the master switch was: what went by while it was off was not missed. */
export const woken = <T extends TriggerSpec>(t: T, now: number): T => (isAutomation(t) ? { ...t, settledAt: now, fails: 0 } : t);

export function missedNotice(names: readonly string[]): { title: string; body: string } {
  const n = names.length;
  return { title: `${n} automation${n === 1 ? " was" : "s were"} due while the app was closed`, body: listed(names.map((x) => x || "Untitled")) };
}

/* ── the editor's draft ──────────────────────────────────────────────────── */

export interface Draft {
  name: string; does: "agent" | "remind"; /** The request, or the text of the reminder. */ prompt: string; when: When;
  saveTo: "note" | "none"; notify: boolean; provider?: string; model?: string; capRunUsd: number; capDayUsd: number;
}
export const EMPTY_DRAFT: Draft = { name: "", does: "agent", prompt: "", when: { on: "days", days: WORKDAYS, time: "08:00" }, saveTo: "note", notify: true, capRunUsd: DEFAULT_CAP_RUN, capDayUsd: DEFAULT_CAP_DAY };

/** What is still wrong with a draft, or null. */
export function draftProblem(d: Draft, now: number): string | null {
  if (!d.name.trim()) return "Give it a name.";
  if (!d.prompt.trim()) return d.does === "agent" ? "Write what it should do." : "Write what to be reminded of.";
  const blank = /\[your [a-z ]+\]/.exec(d.prompt)?.[0];
  if (blank) return `Put your own words in place of ${blank}.`;
  if (d.when.on === "days" && !d.when.days.length) return "Pick at least one day.";
  if (d.when.on === "hours" && !(Number.isInteger(d.when.hours) && d.when.hours >= 1 && d.when.hours <= 720)) return "Hours must be a whole number from 1 to 720.";
  const { kind, match } = toMatch(d.when);
  if (kind === "schedule") {
    const p = parseSchedule(match);
    if (!p.ok) return "Pick a date and time.";
    if (p.schedule.kind === "once" && slotAfter(p.schedule, now) === null) return "That time has passed.";
  }
  if (kind === "file" && !/^\/./.test(match)) return "The folder starts with /, like /Inbox.";
  if (kind === "event" && !match) return "Pick an app event.";
  if (kind === "event" && LOUD.has(match)) return `"${match}" happens all the time, also because of the automation itself. Pick another event.`;
  if (d.does === "agent" && d.provider && !d.model?.trim()) return "Type the name of a model, or pick the one in the top bar.";
  if (d.does === "agent" && !(d.capRunUsd > 0 && d.capDayUsd > 0)) return "The spending limits must be more than 0.";
  return null;
}

export function fromDraft(d: Draft, o: { id: string; now: number; was?: TriggerSpec }): Automation {
  const prompt = d.prompt.trim(), when = toMatch(d.when);
  const was = o.was ?? newTrigger({ id: o.id, createdAt: o.now, enabled: true });
  const moved = was.kind !== when.kind || was.match !== when.match;
  return {
    ...was, ...when, name: d.name.trim().slice(0, 80), objectiveTemplate: prompt, fails: 0, waiting: undefined,
    // A new time counts from now, and a date that had passed is one to wait for again.
    ...(moved ? { settledAt: o.now, missedAt: undefined, enabled: was.enabled || d.when.on === "once" } : {}),
    capRunUsd: d.capRunUsd, capDayUsd: d.capDayUsd,
    action: d.does === "remind" ? { kind: "remind", text: prompt } : { kind: "agent", prompt, saveTo: d.saveTo, notify: d.notify, ...(d.provider && d.model?.trim() ? { provider: d.provider, model: d.model.trim() } : {}) },
  };
}
export function toDraft(t: Automation): Draft {
  const a = t.action, common = { name: t.name ?? "", when: toWhen(t.kind, t.match), capRunUsd: t.capRunUsd ?? DEFAULT_CAP_RUN, capDayUsd: t.capDayUsd ?? DEFAULT_CAP_DAY };
  return a.kind === "remind"
    ? { ...EMPTY_DRAFT, ...common, does: "remind", prompt: a.text }
    : { ...common, does: "agent", prompt: a.prompt, saveTo: a.saveTo, notify: a.notify, ...(a.provider ? { provider: a.provider, model: a.model } : {}) };
}

/* ── money ───────────────────────────────────────────────────────────────── */

const usd = (n: number) => `$${n.toFixed(2)}`;
/** Fewer tokens than this is no answer. */
const MIN_ANSWER = 200;

/** Whether the next model call fits both limits, and how long its answer may be so that it still
 *  does. A model on this computer costs nothing and is never held back. */
export function capNext(o: { price: Price; sent: string; maxTokens: number; runUsd: number; capRunUsd: number; dayUsd: number; capDayUsd: number }): { maxTokens: number } | { stop: string } {
  if (o.price.source === "local") return { maxTokens: o.maxTokens };
  let room = o.maxTokens;
  for (const [spentUsd, budgetUsd, what] of [[o.dayUsd, o.capDayUsd, "a day"], [o.runUsd, o.capRunUsd, "one run"]] as const) {
    const left = budgetUsd - spentUsd - costOf(o.price, estimateTokens(o.sent), 0);
    const fits = o.price.out > 0 ? Math.floor((left / o.price.out) * 1e6) : Infinity;
    if (spentUsd >= budgetUsd || overBudget({ price: o.price, sent: o.sent, spentUsd, budgetUsd }) || fits < MIN_ANSWER) return { stop: `Stopped at its limit of ${usd(budgetUsd)} for ${what}. ${usd(spentUsd)} was spent, and the next step could cost more than what is left.` };
    room = Math.min(room, fits);
  }
  return { maxTokens: room };
}
export const spentOn = (t: TriggerSpec, day: string): number => (t.spent?.day === day ? t.spent.usd : 0);
/** Every charge at once, so that a page closed in the middle of a run has still counted it. */
export const charged = <T extends TriggerSpec>(t: T, day: string, costUsd: number): T => ({ ...t, spent: { day, usd: +(spentOn(t, day) + costUsd).toFixed(6) } });

/* ── what is remembered of a run ─────────────────────────────────────────── */

const LONG = 4000, SHORT = 300, WHOLE = 3;
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}...` : s);

/** Add a run, or put its end in place of its beginning. The newest few are kept whole, the rest
 *  as a line each: this shares the browser's few megabytes with everything else. */
export function withRun<T extends TriggerSpec>(t: T, run: AutomationRun): T {
  const old = t.runs ?? [], all = (old.some((r) => r.id === run.id) ? old.map((r) => (r.id === run.id ? run : r)) : [run, ...old]).sort((a, b) => b.at - a.at).slice(0, MAX_RUNS);
  return { ...t, runs: all.map(({ steps, ...r }, i) => (i < WHOLE ? { ...r, text: cut(r.text, LONG), ...(steps?.length ? { steps: steps.slice(-MAX_RUNS).map((s) => cut(s, 160)) } : {}) } : { ...r, text: cut(r.text, SHORT) })) };
}
/** Store how a run ended. The third failure in a row switches the automation off. */
export function afterRun<T extends TriggerSpec>(t: T, run: AutomationRun): { next: T; off: boolean } {
  const fails = run.how === "failed" ? (t.fails ?? 0) + 1 : run.how === "done" ? 0 : t.fails ?? 0, off = run.how === "failed" && fails >= MAX_FAILS;
  return { next: { ...withRun(t, run), fails, ...(off ? { enabled: false } : {}) }, off };
}
export const HOW: Record<AutomationRun["how"], string> = { running: "Running", done: "Done", failed: "Failed", waiting: "Waiting for you", capped: "Stopped at its limit", stopped: "Stopped", missed: "Missed" };

/** The conversation of a run that waits, small enough to keep. Only results are shortened, at their
 *  end: the private-data gate reads which tools ran, and what they were given, from the rest. */
export function fitTurns(convo: readonly ConvoTurn[], max = 100_000): ConvoTurn[] {
  const size = convo.reduce((n, t) => n + t.content.length, 0);
  if (size <= max) return [...convo];
  const each = Math.max(1000, Math.floor(max / convo.length));
  return convo.map((t, i) => (i > 0 && t.role === "user" && t.content.length > each ? { ...t, content: `${t.content.slice(0, each)}\n[cut]` } : t));
}

/** What a panel says, for a note, which cannot hold one. */
export function panelText(p: Panel | undefined): string {
  if (p?.type === "checklist") return p.items.map((i) => `- [${i.done ? "x" : " "}] ${i.text}`).join("\n");
  if (p?.type === "table") return [p.columns, p.columns.map(() => "---"), ...p.rows].map((r) => `| ${r.map((c) => c.replace(/\|/g, "\\|").replace(/\n/g, " ")).join(" | ")} |`).join("\n");
  if (p?.type === "timeline") return p.items.map((i) => `- ${i.when}: ${i.text}`).join("\n");
  return "";
}

/* ── reading saved ones ──────────────────────────────────────────────────── */

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);
const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
const KINDS: readonly string[] = ["manual", "event", "schedule", "file", "eval"] satisfies TriggerKind[];

function readAction(a: unknown): TriggerAction | null {
  if (!isObj(a) || a.kind === "harness") return { kind: "harness" };
  if (a.kind === "remind") return { kind: "remind", text: text(a.text, 8000) };
  if (a.kind !== "agent") return null;
  const provider = text(a.provider, 80), model = text(a.model, 200);
  return { kind: "agent", prompt: text(a.prompt, 8000), saveTo: a.saveTo === "note" ? "note" : "none", notify: a.notify !== false, ...(provider && model ? { provider, model } : {}) };
}
function readRun(r: unknown): AutomationRun[] {
  if (!isObj(r) || typeof r.id !== "string" || num(r.at) === undefined || !Object.prototype.hasOwnProperty.call(HOW, String(r.how))) return [];
  return [{
    id: r.id, at: r.at as number, how: r.how as AutomationRun["how"], text: text(r.text, LONG + 3), costUsd: num(r.costUsd) ?? 0,
    ...(r.priceKnown === false ? { priceKnown: false } : {}), ...(typeof r.note === "string" && r.note.startsWith("/") ? { note: r.note } : {}),
    ...(Array.isArray(r.steps) ? { steps: r.steps.filter((s): s is string => typeof s === "string").slice(0, MAX_RUNS) } : {}),
  }];
}
/** One saved trigger, or null when it is none. One made before Automations is passed on as it is. */
export function readTrigger(raw: unknown): TriggerSpec | null {
  if (!isObj(raw) || typeof raw.id !== "string" || !KINDS.includes(String(raw.kind)) || typeof raw.match !== "string" || typeof raw.objectiveTemplate !== "string") return null;
  if (raw.action === undefined) return raw as unknown as TriggerSpec;
  const action = readAction(raw.action);
  if (!action) return null;
  const { waiting: w, spent, missedAt, ...rest } = raw as unknown as TriggerSpec;
  if (action.kind === "harness") return { ...rest, action };
  const createdAt = num(raw.createdAt) ?? 0;
  return {
    ...rest, action, createdAt, enabled: raw.enabled === true, name: text(raw.name, 80), firedCount: num(raw.firedCount) ?? 0, settledAt: num(raw.settledAt) ?? createdAt, fails: num(raw.fails) ?? 0,
    capRunUsd: num(raw.capRunUsd) || DEFAULT_CAP_RUN, capDayUsd: num(raw.capDayUsd) || DEFAULT_CAP_DAY, runs: Array.isArray(raw.runs) ? raw.runs.flatMap(readRun).slice(0, MAX_RUNS) : [],
    ...(num(missedAt) !== undefined ? { missedAt } : {}),
    ...(isObj(spent) && typeof spent.day === "string" && num(spent.usd) !== undefined ? { spent: { day: spent.day, usd: spent.usd } } : {}),
    ...(isObj(w) && typeof w.runId === "string" && isObj(w.checkpoint) ? { waiting: { runId: w.runId, question: text(w.question, 2000), checkpoint: w.checkpoint } } : {}),
  };
}
