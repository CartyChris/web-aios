"use client";

import { useMemo, useState } from "react";
import type { AppProps } from "@/kernel/types";
import { useJobs } from "@/kernel/jobs";
import { useTasks } from "@/kernel/tasks";
import { doneColumn, type Column } from "@/lib/tasks";
import { useVFS } from "@/kernel/vfs";
import { useWM } from "@/kernel/wm";
import { bus } from "@/kernel/bus";
import { useNow } from "@/lib/useNow";
import { focusStats } from "@/lib/focusstats";
import { buildBrief, briefText, type DeskAction } from "@/lib/desk";
import { buildTimeline, queryTimeline, type TimelineEntry } from "@/lib/timeline";
import { useActivity } from "@/kernel/activity";
import { useAlarms } from "@/kernel/alarms";
import { occurrences, type Event } from "@/lib/recur";
import { useFocus } from "./Focus";
import { Icon } from "@/shell/icons";
import { PanelView } from "@/shell/PanelView";
import { useDeskPins } from "@/kernel/deskpins";

/* Desk: Claude Opus 5.5 at the front of the OS. It reads what is on this
   device (jobs, tasks, files, focus, notifications), tells you what needs you
   in order, and says out loud what it cannot see. The brief is computed by
   lib/desk.ts, not written by a model; "Plan my day" hands it to AIOS Chat as
   data when you want a conversation about it. */

const doneIds = (columns: readonly Column[]) => { const id = doneColumn(columns); return id ? [id] : []; };

/** What the Calendar app has for the local day that `now` is in. */
function eventsToday(events: readonly Event[], now: number) {
  const from = new Date(now); from.setHours(0, 0, 0, 0);
  const to = new Date(from); to.setDate(to.getDate() + 1);
  return occurrences(events, from.getTime(), to.getTime()).map((o) => ({ id: o.ev.id, title: o.ev.title, start: o.start, end: o.end, allDay: o.ev.allDay }));
}

/** The brief from the live stores. Shared with the WebMCP bridge
 *  (shell/webmcp.ts), so an outside agent sees exactly what the Desk shows. */
export function currentBrief(now = Date.now()) {
  const { tasks, columns } = useTasks.getState();
  const d = new Date(now);
  const end = new Date(d); end.setHours(23, 59, 59, 999);
  const f = focusStats(useFocus.getState().log, d);
  return buildBrief({
    now, hour: d.getHours(), endOfDay: end.getTime(), tasks, doneColumns: doneIds(columns),
    jobs: useJobs.getState().jobs,
    files: Object.values(useVFS.getState().nodes).map((n) => ({ path: n.path, kind: n.kind, updatedAt: n.updatedAt, size: n.size })),
    events: eventsToday(useAlarms.getState().events, now),
    unreadNotifications: useWM.getState().notifications.filter((n) => !n.read).length,
    focusMinutesToday: f.todayMinutes, focusStreakDays: f.streakDays,
  });
}

/** The timeline from the live stores (lib/timeline.ts), shared with WebMCP. */
export function currentTimeline(): TimelineEntry[] {
  return buildTimeline({
    activity: useActivity.getState().log.map((a) => ({ source: a.source, text: a.text, at: a.at })),
    files: Object.values(useVFS.getState().nodes).map((n) => ({ path: n.path, kind: n.kind, updatedAt: n.updatedAt, createdAt: n.createdAt })),
    tasks: useTasks.getState().tasks.map((t) => ({ title: t.title, createdAt: t.createdAt ?? 0, archivedAt: t.archivedAt })),
    jobs: useJobs.getState().jobs.map((j) => ({ title: j.title, status: j.status, startedAt: j.startedAt, endedAt: j.endedAt })),
    focus: useFocus.getState().log,
    notifications: useWM.getState().notifications.map((n) => ({ title: n.title, ts: n.ts })),
  });
}

function TimelineSearch() {
  const [q, setQ] = useState("today");
  const [res, setRes] = useState<ReturnType<typeof queryTimeline> | null>(null);
  const run = () => setRes(queryTimeline(currentTimeline(), q, Date.now(), new Date().getTimezoneOffset()));
  return (
    <div className="mt-4" data-desk-timeline>
      <div className="os-label mb-1">Timeline</div>
      <form className="flex gap-1.5" onSubmit={(e) => { e.preventDefault(); run(); }}>
        <input className="os-input flex-1 !py-1 text-[12px]" value={q} onChange={(e) => setQ(e.target.value)} placeholder="yesterday, tuesday notes, last week loop..." aria-label="Search your timeline" />
        <button className="os-btn !py-1 text-[11px]" type="submit">Search</button>
      </form>
      {res && (
        <div className="mt-1.5 text-[11.5px]">
          <div className="mb-1 text-[10.5px] text-[var(--muted)]">{res.hits.length} from {res.query.label}{res.query.words.length ? `, matching "${res.query.words.join(" ")}"` : ""}</div>
          {res.hits.map((e, i) => (
            <div key={i} className="flex items-baseline gap-2 border-b border-white/5 py-0.5">
              <span className="w-28 shrink-0 text-[10.5px] text-[var(--muted)]">{new Date(e.at).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}</span>
              <span className="min-w-0 flex-1 truncate">{e.text}</span>
              <span className="shrink-0 text-[10px] text-[var(--muted)]">{e.source}</span>
              {e.target && <button className="os-btn !px-1.5 !py-0 text-[10px]" onClick={() => bus.emit("app:open", { appId: e.target!.appId, args: e.target!.args })} aria-label={`Open ${e.text}`}>Open</button>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Panels pinned from AIOS Chat ("Pin to Desk"), rendered by the same
 *  PanelView, so a chart or checklist the agent made stays at hand. */
function PinnedPanels() {
  const pins = useDeskPins((s) => s.pins);
  if (!pins.length) return null;
  return (
    <div className="mt-4" data-desk-pins>
      <div className="os-label mb-1">Pinned from AIOS Chat</div>
      <div className="space-y-2">
        {pins.map((p) => (
          <div key={p.id} className="os-card !p-2.5" data-desk-pin={p.id}>
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1 text-[11.5px] text-[var(--muted)]">{p.caption}</div>
              <button className="os-btn shrink-0 !px-1.5 !py-0 text-[10px]" onClick={() => useDeskPins.getState().unpin(p.id)} aria-label={`Unpin ${p.caption || "this panel"} from the Desk`}>
                <Icon name="close" size={10} />
              </button>
            </div>
            <PanelView panel={p.panel} />
          </div>
        ))}
      </div>
    </div>
  );
}

const TONE = ["var(--muted)", "var(--accent)", "var(--warn)", "var(--danger)"];

export default function Desk({}: AppProps) {
  const now = useNow(60_000);
  const jobs = useJobs((s) => s.jobs);
  const nodes = useVFS((s) => s.nodes);
  const unread = useWM((s) => s.notifications.filter((n) => !n.read).length);
  const log = useFocus((s) => s.log);
  const tasks = useTasks((s) => s.tasks), columns = useTasks((s) => s.columns);
  const events = useAlarms((s) => s.events);
  const today = useMemo(() => eventsToday(events, now), [events, now]);
  const [epoch, setEpoch] = useState(0);

  const brief = useMemo(() => {
    void epoch;
    const d = new Date(now);
    const end = new Date(d); end.setHours(23, 59, 59, 999);
    const f = focusStats(log, d);
    return buildBrief({
      now, hour: d.getHours(), endOfDay: end.getTime(), tasks, doneColumns: doneIds(columns),
      jobs, files: Object.values(nodes).map((n) => ({ path: n.path, kind: n.kind, updatedAt: n.updatedAt, size: n.size })),
      events: today, unreadNotifications: unread, focusMinutesToday: f.todayMinutes, focusStreakDays: f.streakDays,
    });
  }, [now, jobs, nodes, unread, log, tasks, columns, today, epoch]);

  const act = (a: DeskAction) => {
    if (a.kind === "open") bus.emit("app:open", { appId: a.appId, args: a.args });
    else bus.emit("aios-chat:ask", { prompt: a.prompt });
  };

  return (
    <div className="h-full overflow-y-auto p-4" data-desk>
     <div className="desk-cols">
      <div className="min-w-0">
      <div className="mb-1 text-[20px] font-semibold">{brief.greeting}.</div>
      <div className="mb-3 text-[13px] text-[var(--muted)]">{brief.headline}</div>

      <div className="mb-3 flex flex-wrap gap-1.5">
        <button className="os-btn" data-variant="primary" onClick={() => bus.emit("aios-chat:ask", { prompt: "Plan the rest of my day from this brief. Most important first, realistic about time, and say what you would skip.", context: { label: "the Desk brief", text: briefText(brief) } })}>
          <Icon name="sparkles" size={13} /> Plan my day
        </button>
        <button className="os-btn" onClick={() => setEpoch((e) => e + 1)} aria-label="Refresh the brief"><Icon name="refresh" size={13} /></button>
      </div>

      <div className="space-y-1.5">
        {brief.items.map((i) => (
          <div key={i.id} className="os-card flex items-start gap-2 !p-2.5" style={{ borderLeft: `3px solid ${TONE[i.urgency]}` }} data-desk-item={i.id}>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[12.5px] font-medium">{i.title}</div>
              <div className="text-[11.5px] text-[var(--muted)]">{i.detail}</div>
            </div>
            {i.action && <button className="os-btn shrink-0 !py-1 text-[11px]" onClick={() => act(i.action!)}>{i.actionLabel ?? "Open"}</button>}
          </div>
        ))}
      </div>

      {brief.items.length === 0 && (
        <div className="os-card !p-4 text-[12.5px] text-[var(--os-muted)]">
          A clear desk. Add a task or an event and it shows up here when it matters.
        </div>
      )}
      </div>

      <div className="min-w-0">
      <Agenda today={today} now={now} />

      <PinnedPanels />

      <TimelineSearch />

      <details className="mt-4 text-[11px] text-[var(--muted)]">
        <summary className="cursor-pointer">What I cannot see</summary>
        <ul className="mt-1 list-disc pl-4">{brief.blindSpots.map((s) => <li key={s}>{s}</li>)}</ul>
      </details>
      <p className="mt-3 text-[10.5px] text-[var(--muted)]">
        Claude Opus 5.5 here. I read what is on this device and nothing else; every line above comes from a real record, and where I cannot see, I say so.
      </p>
      </div>
     </div>
    </div>
  );
}

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** Today as the Calendar app has it, and the two things people add most. */
function Agenda({ today, now }: { today: ReturnType<typeof eventsToday>; now: number }) {
  return (
    <div data-desk-agenda>
      <div className="mb-1 flex items-baseline gap-2">
        <span className="os-label">{new Date(now).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })}</span>
      </div>
      <div className="os-card !p-1.5">
        {today.map((e) => (
          <button key={`${e.id}:${e.start}`} className={`desk-event ${e.end <= now ? "opacity-50" : ""}`} onClick={() => bus.emit("app:open", { appId: "calendar" })}>
            <span className="w-16 shrink-0 tabular-nums text-[11px] text-[var(--os-muted)]">{e.allDay ? "All day" : clock(e.start)}</span>
            <span className="min-w-0 flex-1 truncate">{e.title || "Untitled event"}</span>
            {!e.allDay && e.start <= now && e.end > now && <span className="os-chip !py-0 text-[10px]">now</span>}
          </button>
        ))}
        {today.length === 0 && <div className="px-2 py-2 text-[12px] text-[var(--os-muted)]">Nothing in the Calendar today.</div>}
        <div className="flex gap-1.5 p-1">
          <button className="os-btn !py-1 text-[11px]" onClick={() => bus.emit("app:open", { appId: "calendar" })}><Icon name="calendar" size={12} /> Calendar</button>
          <button className="os-btn !py-1 text-[11px]" onClick={() => bus.emit("app:open", { appId: "tasks" })}><Icon name="tasks" size={12} /> Tasks</button>
        </div>
      </div>
    </div>
  );
}
