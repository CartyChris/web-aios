"use client";

import { bus } from "@/kernel/bus";
import { useVFS } from "@/kernel/vfs";
import { useHarness } from "@/kernel/harness";
import { useTriggers, attemptFrom } from "@/kernel/triggers";
import { useSettings } from "@/kernel/settings";
import { useJobs } from "@/kernel/jobs";
import { registerAiosModule } from "./aios-api";
import { uid } from "./format";
import { costLabel } from "./ai-cost";
import { createDedupeLedger, decideFire, eventMatches, pathMatches, type DedupeLedger } from "./harness/triggers";
import { DEFAULT_LOOP_CONFIG } from "./harness/config";
import type { TriggerKind } from "./harness/types";
import { isAutomation } from "./automations";

/* ────────────────────────────────────────────────────────────────────────────
   The trigger layer's runtime.

   `lib/harness/triggers.ts` decides whether something should fire. This starts
   the timers, subscribes to the bus, and turns a decision into a run — and it
   is the only file in the pair that can be wrong in a way no unit test sees.

   Three deliberate refusals:

   - It is disarmed until someone arms it. A page that begins spending on model
     calls because it was left open in a background tab is not something you
     can leave open in a background tab.
   - One run at a time. A trigger layer whose handler fires while the last run
     is still going will happily start six, and the budget stop only notices
     after each has already paid for its first call.
   - Every decision is recorded, including the declines. That is the whole
     reason Layer 1 is hard to debug: silence.
   ──────────────────────────────────────────────────────────────────────────── */

const POLL_MS = 20_000;
/** Ceiling on runs started by triggers in one page session. A runaway loop
 *  costs money in a way a runaway render does not. */
const MAX_AUTORUNS = 25;

let ledger: DedupeLedger = createDedupeLedger();
let stopFns: Array<() => void> = [];
let pollTimer: ReturnType<typeof setInterval> | null = null;
let running = false;
let autoruns = 0;

function dedupeMs(): number {
  return DEFAULT_LOOP_CONFIG.dedupeMs;
}

/** Evaluate every trigger of one kind against one signal, or with `only` the
 *  one trigger someone pressed Test on. */
async function dispatch(kind: TriggerKind, signal: string, payload: unknown, only?: string) {
  const store = useTriggers.getState();

  const now = Date.now();
  for (const spec of store.triggers) {
    if (spec.kind !== kind || (only && spec.id !== only) || isAutomation(spec)) continue;

    const decision = decideFire({
      spec, kind, signal, payload, now, dedupeMs: dedupeMs(), ignoreDue: !!only,
      // Nothing runs while disarmed, so nothing may use up the dedupe window:
      // the same event must still fire if someone arms it a moment later.
      ledger: store.armed ? ledger : createDedupeLedger(),
    });

    // A kind mismatch is filtered above, and a disabled trigger produces one
    // decline per event — which would bury the ledger in noise that says
    // nothing. Everything else is worth writing down, and someone who pressed
    // Test is owed an answer whatever it is.
    if (!only && !decision.fire && (decision.reason === "disabled" || decision.reason === "kind_mismatch")) continue;
    // Disarmed, only what would have run is news.
    if (!only && !store.armed && !decision.fire && decision.reason === "no_match") continue;

    const attempt = attemptFrom(uid("att"), spec.id, now, decision);

    if (!decision.fire) {
      store.recordAttempt(attempt);
      continue;
    }

    if (!store.armed) {
      store.recordAttempt({ ...attempt, fired: false, reason: "disarmed", detail: "It matched, but triggers are disarmed, so nothing ran." });
      continue;
    }
    if (running) {
      store.recordAttempt({ ...attempt, fired: false, reason: "busy", detail: "Another triggered run is still going." });
      continue;
    }
    if (autoruns >= MAX_AUTORUNS) {
      store.recordAttempt({ ...attempt, fired: false, reason: "capped", detail: `This session has already started ${MAX_AUTORUNS} triggered runs.` });
      continue;
    }

    const dod = useHarness.getState().dods.find((d) => d.id === spec.dodId) ?? useHarness.getState().dods[0];
    if (!dod) {
      store.recordAttempt({ ...attempt, fired: false, reason: "invalid", detail: `No definition of done with id ${spec.dodId}.` });
      continue;
    }

    // Counters commit BEFORE the await. A second event arriving while the
    // first run is in flight must see `running` already true.
    running = true;
    autoruns += 1;
    store.markFired(spec.id, now);
    store.recordAttempt(attempt);

    // An automated run is exactly the work a user cannot otherwise see: it
    // started without them. It gets a live job that leads to the Harness.
    const jobId = useJobs.getState().start({ kind: "task", title: `Automation: ${spec.kind}${spec.match ? ` ${spec.match}` : ""}`, detail: decision.objective.slice(0, 120), target: { appId: "harness" } });
    try {
      // Loaded on the first fire, not at boot: the runtime pulls in the whole
      // harness (tools, loop, fixtures, trace, services), about a third of the
      // shell's startup JavaScript, and most sessions never fire a trigger.
      const [{ startRun }, { runPassed }] = await Promise.all([import("./harness-runtime"), import("./harness/passed")]);
      const result = await startRun({
        objective: decision.objective,
        dod,
        trigger: { triggerId: spec.id, kind, payload, dedupeKey: decision.event.dedupeKey },
      });
      // The verdict, not the status: "finished" is the model's own claim.
      const judged = runPassed(result);
      useJobs.getState().finish(jobId, judged.pass ? "done" : "error", `${judged.why} · ${result.totals.steps} steps`);
      store.recordAttempt({
        ...attempt,
        id: uid("att"),
        reason: "completed",
        detail: `${result.status} · ${result.totals.steps} steps · ${costLabel({ costUsd: result.totals.costUsd, priceKnown: !result.totals.priceUnknown })}`,
        runId: result.runId,
      });
    } catch (e) {
      useJobs.getState().finish(jobId, "error", e instanceof Error ? e.message : "The run threw.");
      store.recordAttempt({
        ...attempt,
        id: uid("att"),
        fired: false,
        reason: "threw",
        detail: e instanceof Error ? e.message : "The run threw.",
      });
    } finally {
      running = false;
    }
  }
}

/* Automations are in the same store and hear the same signals. What they do with one is in
   kernel/automation-run.ts, which loads when the first has something to do. */
const runner = () => import("@/kernel/automation-run");
const failed = (e: unknown) => console.error("[automations]", e);

function lookAtAutomations() {
  const { armed, triggers } = useTriggers.getState();
  if (armed && triggers.some((t) => isAutomation(t) && (t.enabled || t.missedAt !== undefined))) void runner().then((m) => m.checkAutomations()).catch(failed);
}
function tellAutomations(kind: "event" | "file", signal: string, payload: unknown) {
  const { armed, triggers } = useTriggers.getState();
  if (!armed) return;
  for (const t of triggers) {
    if (!isAutomation(t) || !t.enabled || t.kind !== kind || !(kind === "file" ? pathMatches : eventMatches)(t.match, signal)) continue;
    void runner().then((m) => (kind === "file" ? m.fileChanged(t.id, signal) : m.eventHappened(t.id, signal, payload))).catch(failed);
  }
}

/** Start listening. Idempotent: calling it twice does not double-subscribe,
 *  which in a React StrictMode double-mount would otherwise fire everything
 *  twice and make the dedupe ledger look like the bug. */
export function startTriggerRuntime(): () => void {
  stopTriggerRuntime();

  stopFns.push(
    bus.on("*", (payload) => {
      const wrapped = payload as { event?: string; payload?: unknown } | undefined;
      const name = wrapped?.event;
      // `span` fires on every model call inside a triggered run. Letting a
      // trigger listen for it is a loop that funds itself.
      if (!name || name === "span" || name.startsWith("trigger:")) return;
      void dispatch("event", name, wrapped?.payload);
      tellAutomations("event", name, wrapped?.payload);
    }),
  );

  stopFns.push(
    bus.on("vfs:write", (payload) => {
      const { path, by } = (payload ?? {}) as { path?: string; by?: string };
      if (typeof path !== "string") return;
      void dispatch("file", path, payload);
      // What an automation writes sets off no automation: two could keep each other going for ever.
      if (!by?.startsWith("Automation: ")) tellAutomations("file", path, payload);
    }),
  );

  pollTimer = setInterval(() => {
    void dispatch("schedule", "", {});
    lookAtAutomations();
  }, POLL_MS);
  // What was missed while the app was closed is offered soon after it opens, not 20 seconds later.
  const first = setTimeout(lookAtAutomations, 1500);
  stopFns.push(() => clearTimeout(first));

  return stopTriggerRuntime;
}

export function stopTriggerRuntime() {
  for (const off of stopFns) off();
  stopFns = [];
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

/** Fire one trigger by hand, ignoring its schedule but not its dedupe window —
 *  which is what makes "Test" a real test rather than a different code path. */
export async function fireNow(triggerId: string, payload: unknown = {}) {
  const spec = useTriggers.getState().triggers.find((t) => t.id === triggerId);
  if (!spec) return;
  if (isAutomation(spec)) return (await runner()).runNow(triggerId);
  await dispatch(spec.kind, spec.kind === "file" ? String((payload as { path?: string }).path ?? spec.match) : spec.match, payload, triggerId);
}

export function installTriggers() {
  registerAiosModule("triggers", {
    start: startTriggerRuntime,
    stop: stopTriggerRuntime,
    fireNow,
    list: () => useTriggers.getState().triggers,
    attempts: () => useTriggers.getState().attempts,
    // Exposed so a test can prove the ledger is actually wired in: a dedupe
    // that has never suppressed anything is indistinguishable from one that is
    // not connected.
    suppressed: () => ledger.suppressed(),
    reset: () => {
      ledger = createDedupeLedger();
      autoruns = 0;
      running = false;
    },
    state: () => ({ armed: useTriggers.getState().armed, running, autoruns, maxAutoruns: MAX_AUTORUNS, spentUsd: useSettings.getState().ai.spentUsd }),
  });
}

/** The VFS does not publish writes, so nothing would ever reach a file
 *  trigger. Wrapping the store's write is how the signal gets onto the bus
 *  without every caller having to remember to emit one. */
export function instrumentVfs() {
  const store = useVFS.getState();
  const original = store.write;
  if ((original as { __instrumented?: boolean }).__instrumented) return;

  const wrapped = ((path: string, content: string, meta?: Parameters<typeof original>[2]) => {
    const node = original(path, content, meta);
    // Harness receipts are themselves VFS writes. A file trigger watching
    // /harness would fire on its own trace and never stop.
    if (!path.startsWith("/harness/")) bus.emit("vfs:write", { path, appId: meta?.appId, ...(meta?.provenance && { by: meta.provenance.by }) });
    return node;
  }) as typeof original;
  (wrapped as { __instrumented?: boolean }).__instrumented = true;

  useVFS.setState({ write: wrapped });
}
