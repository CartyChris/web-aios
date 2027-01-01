"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { bus } from "@/kernel/bus";
import { useJobs } from "@/kernel/jobs";
import { useSettings } from "@/kernel/settings";
import { useDeskPins } from "@/kernel/deskpins";
import { needsApproval, validateToolCall, type Panel } from "@/lib/aios-agent";
import { MAX_OPERATOR_STEPS } from "@/lib/operator";
import { BEAT_MS, planResume } from "@/lib/aios-resume";
import { remembered } from "@/lib/aios-thread";
import { cn } from "@/lib/cn";
import { CopyButton, Markdown } from "@/apps/_ui";
import { Icon } from "@/shell/icons";
import { PanelView } from "@/shell/PanelView";
import { useLiveAnswer } from "@/shell/aios-live";
import { ModelPicker } from "./model-picker-part";
import {
  NEW_TOPIC, askAgain, canAskAgain, clearCheckpoint, cutOffRun, newTopic, readCheckpoint, runAiosAgent, saveFile, setSpeakReplies, speaksReplies,
  stopAgent, useAiosChat, type ChatMsg,
} from "@/shell/AiosChat";

/* The panel of AIOS Chat and the listeners that take asks from other apps. What it
   shows and runs is in AiosChat.tsx. */

/** What to try first. Each is sent as it is written. */
const STARTERS: Array<{ icon: string; label: string; ask: string }> = [
  { icon: "calendar", label: "What is on for today?", ask: "What is on for today? Look at my calendar and my tasks." },
  { icon: "grid", label: "Tidy my windows", ask: "Look at my open windows and tell me which ones I can close." },
  { icon: "search", label: "Find something I saved", ask: "Help me find something I saved here. Ask me what I remember about it." },
  { icon: "browser", label: "Research a question", ask: "I want to look something up on the web. Ask me what, then read a few good sources and answer with links." },
  { icon: "wand", label: "Build a small app", ask: "Build me a small app. Offer three ideas I can choose from." },
  { icon: "clock", label: "What did I do this week?", ask: "What did I do here in the last 7 days? Show it as a timeline." },
];

type Row = { kind: "msg"; m: ChatMsg } | { kind: "steps"; id: number; steps: ChatMsg[] } | { kind: "topic"; id: number };

/** The transcript with the steps between a question and its answer gathered into one row. A step
 *  that left something to press (a download, a link) stays a row of its own. */
function rowsOf(msgs: ChatMsg[]): Row[] {
  const rows: Row[] = [];
  for (const m of msgs) {
    if (m.role === "tool" && m.text === NEW_TOPIC) { rows.push({ kind: "topic", id: m.id }); continue; }
    if (m.role !== "tool" || m.link || m.download) { rows.push({ kind: "msg", m }); continue; }
    const last = rows.at(-1);
    if (last?.kind === "steps") last.steps.push(m); else rows.push({ kind: "steps", id: m.id, steps: [m] });
  }
  return rows;
}

/** A tool's row pairs: what it did, then what came back. */
function Steps({ steps, live }: { steps: ChatMsg[]; live: boolean }) {
  const [open, setOpen] = useState<boolean | null>(null);
  const shown = open ?? live;
  const calls = Math.max(1, Math.ceil(steps.length / 2));
  return (
    <div className="aios-steps" data-aios-steps>
      <button type="button" className="aios-steps-head" aria-expanded={shown} onClick={() => setOpen(!shown)}>
        <Icon name="chevronRight" size={10} style={{ transform: shown ? "rotate(90deg)" : undefined }} />
        {live ? "Working" : `${calls} step${calls === 1 ? "" : "s"}`}
        {!shown && <span className="truncate opacity-80">{steps[0].text.split("\n")[0]}</span>}
      </button>
      {shown && <div className="aios-steps-body">{steps.map((m) => <div key={m.id}>{m.text}</div>)}</div>}
    </div>
  );
}

const SETTINGS_ERROR = /\bkey\b|budget|provider|model|401|402|403|404|429|quota|credit|reach|fetch/i;

function Message({ m, tail }: { m: ChatMsg; tail: ReactNode }) {
  return (
    <div className={cn("aios-msg", `aios-msg-${m.role}`)}>
      {m.role === "assistant" ? <Markdown text={m.text} className="!text-[12.5px]" /> : m.text}
      {m.link && (
        <a href={m.link.href} className="os-btn mt-1.5 flex w-fit items-center gap-1 !py-0.5 text-[11px]">
          <Icon name="external" size={11} /> {m.link.label}
        </a>
      )}
      {m.panel && <PanelView panel={m.panel} />}
      {m.download && (
        <button className="os-btn mt-1.5 flex items-center gap-1 !py-0.5 text-[11px]" onClick={() => m.download && saveFile(m.download)}>
          <Icon name="download" size={11} /> Download {m.download.name}
        </button>
      )}
      {m.role === "assistant" && (
        <div className="aios-msg-acts">
          <CopyButton text={m.text} className="!px-1.5 !py-0.5" />
          {m.panel && <PinToDesk panel={m.panel} caption={m.text} />}
          {tail}
        </div>
      )}
      {m.role === "error" && (
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {SETTINGS_ERROR.test(m.text) && <button className="os-btn !py-0.5 text-[11px]" onClick={() => bus.emit("app:open", { appId: "settings", args: { tab: "providers" } })}>AI settings</button>}
          {tail}
        </div>
      )}
    </div>
  );
}

/** The panel and the listeners that take asks from other apps. Mount it exactly once: a
 *  second copy would run every ask twice, and none would drop them (the phone shell had it
 *  only on the home screen, so opening any app hid the reply and lost later asks). */
export function AiosChatPanel() {
  const open = useAiosChat((s) => s.open);

  useEffect(() => {
    const off = bus.on("aios-chat:open", () => useAiosChat.getState().set({ open: true }));
    const offClose = bus.on("aios-chat:close", () => useAiosChat.getState().set({ open: false }));
    // Right-click "Ask about this window" (shell/useGlobalContextMenu.ts).
    const offAsk = bus.on("aios-chat:ask", (p) => {
      const { prompt, context } = (p ?? {}) as { prompt?: string; context?: { label: string; text: string } };
      if (prompt) void runAiosAgent(prompt, context);
    });
    return () => { off(); offClose(); offAsk(); };
  }, []);

  // A checkpoint that survived a reload is a run that was cut off: offer it, once no other tab has it.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined, gone = false;
    const look = async () => {
      const cp = await cutOffRun();
      if (gone || useAiosChat.getState().busy) return;
      if (cp) useAiosChat.getState().set({ resumable: cp, open: true });
      else if (readCheckpoint()) timer = setTimeout(() => void look(), BEAT_MS);
    };
    void look();
    return () => { gone = true; clearTimeout(timer); };
  }, []);

  return open ? <ChatWindow /> : null;
}

function ChatWindow() {
  const busy = useAiosChat((s) => s.busy);
  const msgs = useAiosChat((s) => s.msgs);
  const thread = useAiosChat((s) => s.thread);
  const jobId = useAiosChat((s) => s.jobId);
  const live = useLiveAnswer((s) => s.text);
  const job = useJobs((s) => (jobId ? s.jobs.find((j) => j.id === jobId) : undefined));
  const model = useSettings((s) => s.ai.model);
  const [draft, setDraft] = useState("");
  /** How far back the arrow keys went through what was asked before; -1 is the draft itself. */
  const [back, setBack] = useState(-1);
  const wide = useAiosChat((s) => s.wide);
  const [picking, setPicking] = useState(false);
  const [away, setAway] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const rows = useMemo(() => rowsOf(msgs), [msgs]);
  const asked = useMemo(() => [...new Set(msgs.filter((m) => m.role === "user").map((m) => m.text.split("\n(with the contents of ")[0]).reverse())], [msgs]);

  const resumable = useAiosChat((s) => s.resumable);
  // Both read it again: another tab may have taken the run up since it was offered.
  const resume = async () => {
    useAiosChat.getState().set({ resumable: null });
    const cp = await cutOffRun();
    if (!cp) return;
    // From storage, so the pending call is checked like one from the model.
    const call = cp.pending && validateToolCall(cp.pending.tool, cp.pending.args);
    const pending = cp.pending && call?.kind === "tool" ? { ...cp.pending, args: call.args } : null;
    const plan = planResume({ ...cp, pending }, needsApproval, MAX_OPERATOR_STEPS);
    if (plan) void runAiosAgent(cp.prompt, undefined, plan);
    else clearCheckpoint();
  };
  const discard = async () => { useAiosChat.getState().set({ resumable: null }); if (await cutOffRun()) clearCheckpoint(); };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented) useAiosChat.getState().set({ open: false }); };
    window.addEventListener("keydown", onKey);
    // Not on a touch screen: the keyboard would cover the conversation that was just opened.
    if (window.matchMedia("(pointer: fine)").matches) boxRef.current?.focus({ preventScroll: true });
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Follow the newest words, unless the person scrolled up to read.
  const inline = job && (job.status === "blocked" || job.status === "timeout") ? (job.actions ?? []).filter((a) => a.id !== "open") : [];
  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && !away) el.scrollTop = el.scrollHeight;
  }, [msgs, live, inline.length, resumable, away]);

  // The box grows with what is typed, up to a third of the panel.
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight + 2, 180)}px`;
  }, [draft]);

  const submit = (text = draft) => {
    const p = text.trim();
    if (!p || busy) return;
    setDraft(""); setBack(-1); setAway(false);
    void runAiosAgent(p);
  };
  const recall = (to: number) => { setBack(to); setDraft(to < 0 ? "" : asked[to] ?? ""); };

  const known = remembered(thread);
  const lastId = msgs.at(-1)?.id;
  const again = !busy && canAskAgain() ? <button className="os-btn !px-1.5 !py-0.5 text-[11px]" onClick={askAgain}>Try again</button> : null;

  return (
    <div
      role="dialog"
      aria-label="AIOS Chat"
      data-human-only
      data-wide={wide || undefined}
      className="aios-chat glass fixed z-[9850] flex select-text flex-col"
    >
      <div className="flex items-center gap-1.5 border-b border-[var(--border)] px-3 py-2">
        <Icon name="agents" size={14} style={{ color: "var(--accent-ink)" }} />
        <span className="font-semibold">AIOS Chat</span>
        <button className="aios-chat-model" onClick={() => setPicking(true)} title={`${model}. Click to change`} aria-label={`Model: ${model}. Change`}>{model}</button>
        <div className="flex-1" />
        {known > 0 && !busy && (
          <button className="os-btn !px-1.5 !py-0.5 text-[11px]" onClick={newTopic} title={`It remembers your last ${known === 1 ? "message" : `${known} messages`}. Start over without them`}>New chat</button>
        )}
        {msgs.length > 0 && !busy && (
          <button className="os-btn !px-1.5 !py-0.5 text-[11px]" onClick={() => useAiosChat.getState().set({ msgs: [], thread: [], jobId: null })} title="Remove this transcript">Clear</button>
        )}
        <button
          className="aios-chat-tool hidden sm:grid" aria-pressed={wide} aria-label={wide ? "Make AIOS Chat smaller" : "Make AIOS Chat larger"}
          onClick={() => useAiosChat.getState().set({ wide: !wide })}
        >
          <Icon name={wide ? "minimize" : "maximize"} size={12} />
        </button>
        <button className="aios-chat-tool grid" onClick={() => useAiosChat.getState().set({ open: false })} aria-label="Close AIOS Chat">
          <Icon name="close" size={12} />
        </button>
      </div>
      {picking && <ModelPicker onClose={() => setPicking(false)} />}

      <div
        ref={listRef}
        className="flex min-h-24 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain px-3 py-2.5"
        aria-live="polite"
        aria-busy={busy}
        onScroll={(e) => { const el = e.currentTarget; setAway(el.scrollHeight - el.scrollTop - el.clientHeight > 48); }}
      >
        {msgs.length === 0 && !resumable && (
          <div>
            <div className="text-[12.5px] leading-relaxed text-[var(--os-muted)]">
              Ask for anything in here: open apps, arrange windows, write files, build an app, plan your week, look
              things up. Anything that changes something asks you first, and you can go on from any answer.
            </div>
            <div className="mt-3 grid grid-cols-2 gap-1.5">
              {STARTERS.map((s) => (
                <button key={s.label} className="aios-starter" onClick={() => submit(s.ask)} disabled={busy}>
                  <Icon name={s.icon} size={14} style={{ color: "var(--accent-ink)" }} /> <span>{s.label}</span>
                </button>
              ))}
            </div>
          </div>
        )}
        {rows.map((r, i) =>
          r.kind === "topic" ? <div key={r.id} className="aios-topic"><span>{NEW_TOPIC}</span></div>
          : r.kind === "steps" ? <Steps key={r.id} steps={r.steps} live={busy && i === rows.length - 1} />
          : <Message key={r.m.id} m={r.m} tail={r.m.id === lastId ? again : null} />)}
        {live && <div className="aios-msg aios-msg-assistant" data-aios-live><Markdown text={live} className="!text-[12.5px]" /></div>}
        {resumable && !busy && (
          <div className="rounded-md border border-[var(--accent)]/50 bg-[var(--accent)]/10 px-2 py-1.5 text-[11.5px]" data-aios-resume>
            <div className="mb-1">A run was cut off at step {resumable.step}: &ldquo;{resumable.prompt.slice(0, 80)}&rdquo;{resumable.pending && needsApproval(resumable.pending.tool) ? ` It was about to ${resumable.pending.what.toLowerCase()}; that will be asked again.` : ""}</div>
            <div className="flex gap-1.5">
              <button className="os-btn !py-0.5 text-[11px]" data-variant="primary" onClick={() => void resume()}>Resume from step {resumable.step}</button>
              <button className="os-btn !py-0.5 text-[11px]" onClick={() => void discard()}>Discard</button>
            </div>
          </div>
        )}
        {inline.length > 0 && job && (
          <div className="rounded-md border border-[var(--warn)]/50 bg-[var(--warn)]/10 px-2.5 py-2 text-[12px]">
            <div className="mb-2 flex items-start gap-1.5 [overflow-wrap:anywhere] whitespace-pre-wrap"><Icon name="warning" size={12} className="mt-0.5 shrink-0" /> {job.detail}</div>
            <div className="flex gap-1.5">
              {inline.map((a) => (
                <button key={a.id} className="os-btn !py-1 text-[11.5px]" data-variant={a.id === "approve" ? "primary" : undefined} onClick={() => a.run()}>
                  {a.label}
                </button>
              ))}
            </div>
          </div>
        )}
        {busy && job?.status === "running" && !live && (
          <div className="flex items-center gap-2 text-[11.5px] text-[var(--os-muted)]"><span className="aios-dots" aria-hidden><i /><i /><i /></span>{job.detail ?? "Working"}</div>
        )}
      </div>
      {away && <button className="aios-latest os-btn !py-1 text-[11px]" onClick={() => setAway(false)}>Newest</button>}

      <div className="flex items-end gap-1.5 border-t border-[var(--border)] p-2">
        <textarea
          ref={boxRef}
          className="os-input min-h-9 flex-1 resize-none text-[12.5px]"
          rows={1}
          value={draft}
          placeholder={known ? "Go on, or ask something new..." : "Open Notes and tile my windows..."}
          aria-label="Message AIOS Chat"
          onChange={(e) => { setDraft(e.target.value); setBack(-1); }}
          onKeyDown={(e) => {
            // While an input method is composing, Enter and the arrows belong to it.
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); }
            else if (e.key === "ArrowUp" && (!draft || back >= 0) && back < asked.length - 1) { e.preventDefault(); recall(back + 1); }
            else if (e.key === "ArrowDown" && back >= 0) { e.preventDefault(); recall(back - 1); }
          }}
        />
        <VoiceButtons onText={(t) => setDraft((d) => (d ? `${d} ${t}` : t))} />
        {busy ? (
          <button className="os-btn aios-send" onClick={stopAgent} aria-label="Stop the agent">
            <Icon name="stop" size={13} />
          </button>
        ) : (
          <button className="os-btn aios-send" data-variant="primary" onClick={() => submit()} disabled={!draft.trim()} aria-label="Send to AIOS Chat">
            <Icon name="play" size={13} />
          </button>
        )}
      </div>
    </div>
  );
}

/* ── pin to Desk ──────────────────────────────────────────────────────────── */

function PinToDesk({ panel, caption }: { panel: Panel; caption: string }) {
  const pinned = useDeskPins((s) => s.pins.some((p) => JSON.stringify(p.panel) === JSON.stringify(panel)));
  return (
    <button
      className="os-btn flex items-center gap-1 !px-1.5 !py-0.5 text-[11px]"
      disabled={pinned}
      aria-pressed={pinned}
      onClick={() => { useDeskPins.getState().pin(panel, caption); bus.emit("notify", { title: "Pinned to the Desk", kind: "success" }); }}
    >
      <Icon name="pin" size={10} /> {pinned ? "On the Desk" : "Pin to Desk"}
    </button>
  );
}

/* ── voice ────────────────────────────────────────────────────────────────── */

type Recognizer = { lang: string; interimResults: boolean; onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null; onend: (() => void) | null; onerror: (() => void) | null; start(): void; stop(): void };
const recognizerCtor = (): (new () => Recognizer) | undefined => {
  const w = globalThis as unknown as { SpeechRecognition?: new () => Recognizer; webkitSpeechRecognition?: new () => Recognizer };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};

/** Push-to-talk into the draft (the browser's own speech recognition), and an
 *  optional read-aloud of final answers. Both hide where the browser has no support. */
function VoiceButtons({ onText }: { onText: (t: string) => void }) {
  const [listening, setListening] = useState(false);
  const [speak, setSpeak] = useState(speaksReplies);
  const Ctor = recognizerCtor();
  const listen = () => {
    if (!Ctor) return;
    const r = new Ctor();
    r.lang = navigator.language || "en-US";
    r.interimResults = false;
    r.onresult = (e) => { const t = Array.from(e.results).map((x) => x[0]?.transcript ?? "").join(" ").trim(); if (t) onText(t); };
    r.onend = () => setListening(false);
    r.onerror = () => setListening(false);
    setListening(true);
    r.start();
  };
  return (
    <>
      {Ctor && (
        <button className={cn("os-btn aios-send", listening && "!border-[var(--danger)]")} onClick={listen} disabled={listening} aria-label={listening ? "Listening" : "Speak your message"} aria-pressed={listening}>
          <Icon name="mic" size={12} />
        </button>
      )}
      {typeof speechSynthesis !== "undefined" && (
        <button className={cn("os-btn aios-send", speak && "!border-[var(--accent)]")} onClick={() => { setSpeakReplies(!speak); setSpeak(!speak); }} aria-label={speak ? "Stop reading answers aloud" : "Read answers aloud"} aria-pressed={speak}>
          <Icon name="speaker" size={12} />
        </button>
      )}
    </>
  );
}
