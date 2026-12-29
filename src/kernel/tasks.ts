"use client";

/** The task board's store. In the kernel because the calendar shows dated tasks and
 *  kernel/alarms.ts rings them, whether or not Tasks is open. The rules are in lib/tasks.ts. */

import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { followTabs } from "./follow-tabs";
import { uid } from "@/lib/format";
import { moveTask, readColumns, readTasks, type Column, type Task, type parseTask } from "@/lib/tasks";

const COLUMNS: Column[] = [
  { id: "todo", name: "To do", wip: 0 },
  { id: "doing", name: "In progress", wip: 3 },
  { id: "done", name: "Done", wip: 0 },
];

interface TaskState {
  tasks: Task[];
  columns: Column[];
  add: (column: string, title: string) => void;
  patch: (id: string, p: Partial<Task>) => void;
  remove: (id: string) => void;
  move: (id: string, column: string, beforeId?: string) => void;
  addColumn: () => void;
  patchColumn: (id: string, p: Partial<Column>) => void;
  removeColumn: (id: string) => void;
  addMany: (column: string, titles: string[]) => void;
  addParsed: (column: string, q: ReturnType<typeof parseTask>) => void;
  archive: (id: string) => void;
  unarchive: (id: string) => void;
}

export const useTasks = create<TaskState>()(
  persist<TaskState>(
    (set) => ({
      tasks: [],
      columns: COLUMNS,
      add: (column, title) =>
        set((s) => ({ tasks: [...s.tasks, { id: uid("task"), title, notes: "", column, priority: "med", createdAt: Date.now(), tags: [] }] })),
      addMany: (column, titles) =>
        set((s) => ({
          tasks: [...s.tasks, ...titles.map((t) => ({ id: uid("task"), title: t, notes: "", column, priority: "med" as const, createdAt: Date.now(), tags: [] }))],
        })),
      addParsed: (column, q) =>
        set((s) => ({
          tasks: [...s.tasks, {
            id: uid("task"), title: q.title, notes: "", column, priority: q.priority ?? "med", createdAt: Date.now(), tags: q.tags,
            ...(q.due != null ? { due: q.due, dueHasTime: q.hasTime } : {}),
            ...(q.repeat !== "none" ? { repeat: q.repeat, ...(q.rule && { rule: q.rule }) } : {}),
          }],
        })),
      archive: (id) => set((s) => ({ tasks: s.tasks.map((t) => (t.id === id ? { ...t, archivedAt: Date.now() } : t)) })),
      unarchive: (id) => set((s) => ({ tasks: s.tasks.map((t) => (t.id === id ? { ...t, archivedAt: undefined } : t)) })),
      patch: (id, p) => set((s) => ({ tasks: s.tasks.map((t) => (t.id === id ? { ...t, ...p } : t)) })),
      remove: (id) => set((s) => ({ tasks: s.tasks.filter((t) => t.id !== id) })),
      move: (id, column, before) => set((s) => ({ tasks: moveTask(s.tasks, id, { column, before }, s.columns, Date.now(), uid("task")) })),
      addColumn: () => set((s) => ({ columns: [...s.columns, { id: uid("col"), name: `Column ${s.columns.length + 1}`, wip: 0 }] })),
      patchColumn: (id, p) => set((s) => ({ columns: s.columns.map((c) => (c.id === id ? { ...c, ...p } : c)) })),
      // Deleting a column must not delete the work in it.
      removeColumn: (id) =>
        set((s) => {
          const fallback = s.columns.find((c) => c.id !== id)?.id;
          if (!fallback) return s;
          return { columns: s.columns.filter((c) => c.id !== id), tasks: s.tasks.map((t) => (t.column === id ? { ...t, column: fallback } : t)) };
        }),
    }),
    {
      name: "webaios.tasks.v1", storage: createJSONStorage(() => localStorage),
      merge: (raw, now) => { const p = (raw ?? {}) as Partial<TaskState>; return { ...now, tasks: readTasks(p.tasks), columns: readColumns(p.columns, now.columns) }; },
    },
  ),
);
followTabs(useTasks);
