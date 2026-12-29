/* Tasks: which column means done, entry in plain words with repeats and tags, what a finished
   repeating task leaves behind, and finding one again. PURE. */

import { parseQuickAdd, type CheckItem, type QuickAdd } from "./quickadd";
import { DAY, momentOf, readRule, starts, wallOf, WEEKDAYS, type Event, type Repeat, type Rule } from "./recur";

export interface Task {
  id: string;
  title: string;
  notes: string;
  column: string;
  priority: "low" | "med" | "high";
  createdAt: number;
  tags: string[];
  /** Epoch ms. Date-only dues are the end of that local day (see src/lib/quickadd.ts). */
  due?: number;
  dueHasTime?: boolean;
  checklist?: CheckItem[];
  /** Set when archived. Archived tasks leave the board but are never deleted. */
  archivedAt?: number;
  /** Comes back when done, on its next date. Needs a due date. */
  repeat?: Repeat;
  rule?: Rule;
  /** On a finished repeating task: the one that took its place. */
  nextId?: string;
}
export interface Column { id: string; name: string; wip: number }

/** The column that means finished: the original one, else one with such a name, else the last. */
export const doneColumn = (columns: readonly Column[]): string | undefined => (columns.find((c) => c.id === "done") ?? columns.find((c) => /^\s*(done|completed?|finished)\s*$/i.test(c.name)) ?? columns[columns.length - 1])?.id;

/* ── Entry ────────────────────────────────────────────────────────────────── */

/** "#tags" out of a line of text. Only at the start of a word, so a link keeps its #section, and never a bare number: "fix #12" is about number 12. */
export function takeTags(text: string): { text: string; tags: string[] } {
  const tags: string[] = [];
  const rest = text.replace(/(^|\s)#(?=[\p{N}_-]*\p{L})([\p{L}\p{N}_-]+)(?![^\s,.;:!?)])/gu, (_, before: string, t: string) => { if (!tags.some((x) => x.toLowerCase() === t.toLowerCase())) tags.push(t); return before; });
  return { text: rest.replace(/[^\S\n]+/g, " ").trim(), tags };
}

export interface Entry extends QuickAdd { repeat: Repeat; rule?: Rule }
const WD = "(sunday|monday|tuesday|wednesday|thursday|friday|saturday|tues|thurs|thur|sun|mon|tue|wed|thu|fri|sat)s?";
const UNIT: Record<string, Repeat> = { day: "daily", week: "weekly", month: "monthly", year: "yearly" };

/** parseQuickAdd, and "every day", "every 2 weeks", "every weekday", "every mon and thu". */
export function parseEntry(input: string, now: Date): Entry {
  let every = 1, repeat: Repeat = "none", days: string[] | undefined;
  const N = "(?:(\\d{1,2}|other|second)\\s+)?", nth = (v?: string) => (!v ? 1 : /^\d/.test(v) ? Math.max(1, Number(v)) : 2);
  let s = ` ${input} `;
  const cut = (re: RegExp) => { const m = re.exec(s); if (m) s = `${s.slice(0, m.index)} ${s.slice(m.index + m[0].length)}`; return m; };
  let m = cut(new RegExp(`\\s(?:repeat\\s+)?every\\s+${N}(day|week|month|year)s?(?=[\\s,])`, "i"));
  if (m) { every = nth(m[1]); repeat = UNIT[m[2].toLowerCase()]; }
  else if (cut(/\s(?:repeat\s+)?every\s+(?:weekday|workday)s?(?=[\s,])/i)) repeat = "weekdays";
  else if ((m = cut(new RegExp(`\\s(?:repeat\\s+)?every\\s+${N}(${WD}(?:(?:\\s*,\\s*(?:and\\s+)?|\\s+and\\s+|\\s+)${WD})*)(?=[\\s,])`, "i")))) {
    every = nth(m[1]); repeat = "weekly";
    days = WEEKDAYS.filter((d) => new RegExp(`(^|[\\s,])${d}`, "i").test(m![2]));
  }
  const q = parseQuickAdd(repeat === "none" ? input : s.trim(), now);
  if (repeat === "none") return { ...q, repeat };
  let due = q.due ?? new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).getTime();
  // The first date is the first that matches, today included. Stepped on the wall clock.
  const match = (w: number) => { const d = WEEKDAYS[new Date(w).getUTCDay()]; return repeat === "weekdays" ? d !== "SU" && d !== "SA" : !days || days.includes(d); };
  let wall = wallOf(due);
  while (!match(wall)) { wall += DAY; due = momentOf(wall); }
  const rule: Rule = { ...(every > 1 && { every }), ...(days && days.length > 1 && { days }) };
  return { ...q, title: q.title || input.trim(), due, repeat, ...(Object.keys(rule).length && { rule }) };
}
/** Tags as well, for a new task. */
export function parseTask(input: string, now: Date): Entry & { tags: string[] } {
  const t = takeTags(input), e = parseEntry(t.text, now);
  return { ...e, title: e.title || input.trim(), tags: t.tags };
}

/* ── Repeating ────────────────────────────────────────────────────────────── */

/** The next date of a repeating task, after both its own and now: three days late does not mean three copies. */
export function nextDate(t: Pick<Task, "due" | "repeat" | "rule">, now: number): number | null {
  if (t.due === undefined || !t.repeat || t.repeat === "none") return null;
  const ev: Event = { id: "", title: "", start: t.due, end: t.due, allDay: false, repeat: t.repeat, rule: t.rule, color: 0, remind: null }, after = Math.max(t.due, now);
  for (const s of starts(ev, after, after + 40_000 * DAY)) if (s.at > after) return s.at;
  return null;
}

/** Move a task on the board. Into the done column, a repeating one leaves its next copy behind; back out, that copy goes again unless somebody has touched it. */
export function moveTask(tasks: readonly Task[], id: string, to: { column: string; before?: string }, columns: readonly Column[], now: number, newId: string): Task[] {
  const task = tasks.find((t) => t.id === id), done = doneColumn(columns);
  if (!task) return tasks as Task[];
  let moved: Task = { ...task, column: to.column }, rest = tasks.filter((t) => t.id !== id);
  if (task.column !== done && to.column === done && !task.nextId) {
    const due = nextDate(task, now);
    if (due !== null) {
      moved = { ...moved, nextId: newId };
      rest.push({ ...task, id: newId, due, createdAt: now, ...(task.checklist && { checklist: task.checklist.map((c) => ({ ...c, done: false })) }) });
    }
  } else if (task.column === done && to.column !== done && task.nextId) {
    const next = rest.find((t) => t.id === task.nextId), fresh = (t: Task) => JSON.stringify([t.title, t.notes, t.priority, t.tags, t.repeat, t.rule, t.archivedAt, t.checklist?.map((c) => c.text)]);
    const untouched = next && fresh(next) === fresh(task) && next.column !== done && !next.checklist?.some((c) => c.done);
    if (untouched) rest = rest.filter((t) => t !== next);
    // The copy has a life of its own now, so it is the one that goes on repeating.
    else if (next) { delete moved.repeat; delete moved.rule; }
    delete moved.nextId;
  }
  const i = to.before ? rest.findIndex((t) => t.id === to.before) : -1;
  return i < 0 ? [...rest, moved] : [...rest.slice(0, i), moved, ...rest.slice(i)];
}

/* ── Finding ──────────────────────────────────────────────────────────────── */

/** Every word must be somewhere in the task; "#tag" must be one of its tags. */
export function matchesSearch(t: Pick<Task, "title" | "notes" | "tags" | "checklist">, query: string): boolean {
  const text = [t.title, t.notes, ...t.tags, ...(t.checklist ?? []).map((c) => c.text)].join("\n").toLowerCase();
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((w) => (/^#./.test(w) ? t.tags.some((x) => x.toLowerCase().startsWith(w.slice(1))) || text.includes(w) : text.includes(w)));
}
/** Tags in use, the most used first. */
export function tagList(tasks: ReadonlyArray<Pick<Task, "tags">>): Array<{ tag: string; count: number }> {
  const by = new Map<string, { tag: string; count: number }>();
  for (const t of tasks) for (const tag of t.tags) { const k = tag.toLowerCase(), had = by.get(k); if (had) had.count++; else by.set(k, { tag, count: 1 }); }
  return [...by.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

/* ── Saved tasks ──────────────────────────────────────────────────────────── */

export function readTasks(raw: unknown): Task[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((x: Task | null) => {
    if (!x || typeof x !== "object" || typeof x.id !== "string" || typeof x.title !== "string") return [];
    const { due, dueHasTime, repeat, rule: r, ...rest } = x, rule = readRule(r), repeats = repeat && ["daily", "weekdays", "weekly", "monthly", "yearly"].includes(repeat);
    return [{
      ...rest, notes: typeof x.notes === "string" ? x.notes : "", column: typeof x.column === "string" ? x.column : "todo", priority: ["low", "med", "high"].includes(x.priority) ? x.priority : "med",
      tags: Array.isArray(x.tags) ? x.tags.filter((t) => typeof t === "string") : [],
      ...(Number.isFinite(due) && { due, dueHasTime: Boolean(dueHasTime) }), ...(repeats && { repeat, ...(rule && { rule }) }),
    }];
  });
}
export function readColumns(raw: unknown, fallback: Column[]): Column[] {
  const list = Array.isArray(raw) ? raw.filter((c: Column | null) => c && typeof c === "object" && typeof c.id === "string" && typeof c.name === "string") as Column[] : [];
  return list.length ? list : fallback;
}
/** Open tasks with a time of day: these ring. */
export function ringing(tasks: readonly Task[], columns: readonly Column[]): Array<{ id: string; title: string; due: number }> {
  const done = doneColumn(columns);
  return tasks.flatMap((t) => (t.due !== undefined && t.dueHasTime && !t.archivedAt && t.column !== done ? [{ id: t.id, title: t.title, due: t.due }] : []));
}
