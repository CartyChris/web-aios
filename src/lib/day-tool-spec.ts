/* The tools that know the person's day (Calendar, Tasks and the Memory Vault), as every agent
   sees them. Apart from day-tools.ts, which does the work, because aios-agent.ts lists them and
   day-tools.ts needs quickadd.ts, which needs aios-agent.ts: one file would import itself.

   PURE, and imports nothing. */

export type DayToolName =
  | "list_events" | "add_event" | "update_event" | "delete_event"
  | "list_tasks" | "add_task" | "update_task" | "complete_task"
  | "recall" | "remember" | "day_brief";

export interface DayToolSpec {
  name: DayToolName;
  /** Argument names; a trailing "?" marks an optional one (the AIOS Chat convention). */
  args: string[];
  desc: string;
  /** True for everything that writes: the person is asked first. */
  sideEffect: boolean;
  /** JSON types for the schemas. */
  props: Record<string, { type: "string" | "number" | "boolean"; description: string }>;
}

const text = (description: string) => ({ type: "string" as const, description });
const WHEN = "2027-01-05T09:00 (local time), or words such as tomorrow 3pm, friday or 5 jan 9am";
const REPEAT = text("none, daily, weekdays, weekly, monthly, yearly, or words such as every 2 weeks or every mon and thu");
const EVENT = {
  title: text("What it is"), start: text(`When it starts: ${WHEN}. A date with no time makes it all day`), end: text("When it ends, in the same forms. A time alone means the same day. Default: one hour, or that day"),
  allDay: { type: "boolean" as const, description: "True for whole days" }, notes: text("Notes"), repeat: REPEAT,
  remindMinutes: { type: "number" as const, description: "Minutes before to remind; -1 for no reminder. Default 15, or none for all day" },
};
const TASK = {
  title: text("What to do"), due: text(`When it is due: ${WHEN}`), tag: text("One or more tags, separated by commas"), priority: text("low, med or high"),
  repeat: REPEAT, notes: text("Notes"),
};

export const DAY_TOOL_SPECS: readonly DayToolSpec[] = [
  { name: "list_events", args: ["from?", "to?", "query?"], sideEffect: false,
    desc: "The user's Calendar: events in order with their ids, repeats included. Default: today and the next 7 days. from and to are dates like 2027-01-05 or words like tomorrow, friday, last month; query keeps events with these words.",
    props: { from: text("First day"), to: text("Last day, included"), query: text("Words to look for") } },
  { name: "add_event", args: ["title", "start", "end?", "allDay?", "notes?", "repeat?", "remindMinutes?"], sideEffect: true,
    desc: "Add an event to the user's Calendar. start is 2027-01-05T09:00 (local time) or words like tomorrow 3pm; a date with no time makes it all day. repeat is daily, weekdays, weekly, monthly, yearly or every mon and thu. The answer names events it clashes with.",
    props: EVENT },
  { name: "update_event", args: ["id", "title?", "start?", "end?", "allDay?", "notes?", "repeat?", "remindMinutes?"], sideEffect: true,
    desc: "Change an event in the user's Calendar. id comes from list_events. Give only what changes; \"none\" clears notes or repeat. A repeating event changes on every date, and start is its first date.",
    props: { id: text("The event's id, from list_events"), ...EVENT } },
  { name: "delete_event", args: ["id"], sideEffect: true,
    desc: "Delete an event from the user's Calendar, with all its repeats. id comes from list_events.",
    props: { id: text("The event's id, from list_events") } },
  { name: "list_tasks", args: ["column?", "tag?", "due?", "query?"], sideEffect: false,
    desc: "The user's task board with ids, soonest first. Finished tasks are left out unless column names theirs. due is overdue, today or week.",
    props: { column: text("A column's name"), tag: text("Only this tag"), due: text("overdue, today or week"), query: text("Words to look for") } },
  { name: "add_task", args: ["title", "due?", "tag?", "priority?", "repeat?", "notes?"], sideEffect: true,
    desc: "Add a task to the user's board. due is 2027-01-05, 2027-01-05T09:00 or words like friday 5pm; repeat needs a due date; priority is low, med or high.",
    props: TASK },
  { name: "update_task", args: ["id", "title?", "due?", "tag?", "priority?", "repeat?", "notes?", "column?"], sideEffect: true,
    desc: "Change a task. id comes from list_tasks. Give only what changes; \"none\" clears due, tag, repeat or notes. tag replaces the tags it has. column moves it.",
    props: { id: text("The task's id, from list_tasks"), ...TASK, column: text("The column to move it to") } },
  { name: "complete_task", args: ["id"], sideEffect: true,
    desc: "Mark a task done. A repeating one comes back on its next date. id comes from list_tasks.",
    props: { id: text("The task's id, from list_tasks") } },
  { name: "recall", args: ["query", "limit?"], sideEffect: false,
    desc: "What the user keeps in their Memory Vault that is closest to a question: facts, preferences and notes they wrote down.",
    props: { query: text("What to look for"), limit: { type: "number", description: "Most memories to return, 1 to 20 (default 8)" } } },
  { name: "remember", args: ["text", "tags?"], sideEffect: true,
    desc: "Add one memory to the user's Memory Vault. Never for passwords, keys or card numbers: those are refused.",
    props: { text: text("What to remember, in one or two sentences"), tags: text("Tags, separated by commas") } },
  { name: "day_brief", args: [], sideEffect: false,
    desc: "The user's day at a glance: today's events, tasks overdue and due today, the next free hour between 9:00 and 18:00, and unfinished runs.",
    props: {} },
];

/** In the shape of AGENT_TOOLS (aios-agent.ts), to be spread into it. */
export const DAY_TOOLS: Array<{ name: string; args: string[]; desc: string; sideEffect: boolean }> = DAY_TOOL_SPECS.map(({ name, args, desc, sideEffect }) => ({ name, args, desc, sideEffect }));

export const isDayTool = (name: string): name is DayToolName => DAY_TOOL_SPECS.some((t) => t.name === name);

export function dayToolSchema(t: DayToolSpec): { type: "object"; properties: Record<string, unknown>; required: string[] } {
  return { type: "object", properties: Object.fromEntries(Object.entries(t.props).map(([k, v]) => [k, { ...v }])), required: t.args.filter((a) => !a.endsWith("?")) };
}
