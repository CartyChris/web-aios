"use client";

/** Operator: lets an agent use the desktop the way a person does.
 *
 *  One executor for every agent: AIOS Chat, DeepSeek Harness, a browser's own agent (WebMCP)
 *  and anything that speaks MCP through the bridge (Claude Code, Codex). The rules are in
 *  lib/operator.ts and the DOM half in lib/operator-dom.ts; this file owns permission, the
 *  visible cursor with its Stop button, and the harness's account of what each action did.
 *
 *  Loaded on first use, never with the shell. */

import { create } from "zustand";
import { useWM, snapGeometry, type SnapZone } from "./wm";
import { useJobs } from "./jobs";
import { useSettings } from "./settings";
import { useBridge } from "./bridge";
import { bus } from "./bus";
import { motionOn } from "@/shell/motion";
import { operatorCore, FRAME_KEY, type OperatorCore, type CoreTarget, type CoreResult, type CoreKey } from "@/lib/operator-dom";
import {
  ASK_EVERY_TIME, MAX_OPERATOR_STEPS, createLoopGuard, describeChange, describeOperatorCall, isRiskyLabel, isSecretLabel, keyRisk, parseKeys, scrubSecrets, SECRET_SOURCE,
} from "@/lib/operator";
import { layoutCommand } from "@/lib/operator-window";
import { PrivateGate, shown, visibleText } from "@/lib/private-gate";

/** Asks the person. `session` offers "Allow all", for agents outside the page. */
export type Approver = (what: string) => Promise<"approve" | "deny" | "timeout">;
export interface OperatorCaller { /** Stable for one run or one connection. */ id: string; name: string; approve?: Approver; /** Every side effect asks, even after "Allow all this session". */ askEach?: boolean }

interface Grant { name: string; all: boolean; at: number; guard: ReturnType<typeof createLoopGuard>; actions: number; /** What it has read, and the addresses it was given. */ gate: PrivateGate }
const grants = new Map<string, Grant>();
const stopped = new Set<string>();
const IDLE = 15 * 60_000;

export const useOperator = create<{ who: string | null; doing: string; actions: number }>()(() => ({ who: null, doing: "", actions: 0 }));

/** The refusal an agent gets after Stop. */
export class OperatorStopped extends Error { constructor() { super("The user pressed Stop. Do not use the screen again unless they ask."); } }

/* ── Asking ──────────────────────────────────────────────────────────────── */

function askPerson(who: string, what: string, offerAll: boolean): Promise<"approve" | "deny" | "timeout" | "all"> {
  return new Promise((resolve) => {
    const jobs = useJobs.getState();
    const settle = (d: "approve" | "deny" | "timeout" | "all") => {
      clearTimeout(timer);
      // "done" clears itself; a timeout stays so the person sees what they missed.
      useJobs.getState().update(id, { actions: undefined });
      useJobs.getState().finish(id, d === "timeout" ? "timeout" : "done", d === "timeout" ? `Nobody answered within 60 s: ${what}` : `${d === "deny" ? "Denied" : "Allowed"}: ${what}`);
      resolve(d);
    };
    const timer = setTimeout(() => settle("timeout"), 60_000);
    const id = jobs.start({
      title: who, kind: "agent", status: "blocked", detail: what,
      actions: [
        { id: "approve", label: "Allow", run: () => settle("approve") },
        ...(offerAll ? [{ id: "all", label: "Allow all this session", run: () => settle("all") }] : []),
        { id: "deny", label: "Deny", run: () => settle("deny") },
      ],
    });
    bus.emit("notify", { title: `${who} needs your OK`, body: what, kind: "warn", jobId: id });
  });
}

async function allowed(caller: OperatorCaller, question: string, offerAll = false): Promise<{ ok: true; all: boolean } | { ok: false; text: string }> {
  const what = visibleText(question);
  const d = caller.approve ? await caller.approve(what) : await askPerson(caller.name, what, offerAll);
  if (d === "approve" || d === "all") return { ok: true, all: d === "all" };
  return { ok: false, text: d === "timeout" ? "Nobody answered within 60 seconds, so nothing was done. Ask the user whether they are there." : "The user said no. Do not try the same thing another way; ask them what they want instead." };
}

/** Something with a side effect that is not a click: write a file, install an app. `each`: ask even
 *  after "Allow all this session", which is about the desktop, not about sending what was read. */
export async function allowSideEffect(caller: OperatorCaller, what: string, each = caller.askEach === true): Promise<string | null> {
  if (stopped.has(caller.id)) return new OperatorStopped().message;
  const g = grants.get(caller.id);
  if (g?.all && !each) return null;
  const a = await allowed(caller, what, !each);
  if (!a.ok) return a.text;
  // Stop pressed while the question was up.
  if (stopped.has(caller.id)) return new OperatorStopped().message;
  if (a.all) grantFor(caller).all = true;
  return null;
}

function grantFor(caller: OperatorCaller): Grant {
  let g = grants.get(caller.id);
  if (!g) grants.set(caller.id, (g = { name: caller.name, all: false, at: Date.now(), guard: createLoopGuard(), actions: 0, gate: new PrivateGate() }));
  g.at = Date.now();
  return g;
}

/** The private-data gate of an agent that has a grant. It is forgotten with the grant. */
export const gateFor = (caller: OperatorCaller): PrivateGate => grantFor(caller).gate;

/* ── The cursor, and Stop ────────────────────────────────────────────────── */

let layer: { cursor: HTMLElement; bar: HTMLElement; text: HTMLElement } | null = null;
let hideTimer = 0;

function onEscape(e: KeyboardEvent) {
  // Only a real key press: the Operator's own Escape must not stop the Operator.
  if (e.isTrusted && e.key === "Escape") { e.stopPropagation(); stopOperator(); }
}

function showLayer(who: string, doing: string) {
  if (!layer) {
    const bar = document.createElement("div");
    bar.setAttribute("data-operator-ui", "");
    bar.setAttribute("role", "status");
    bar.className = "glass";
    bar.style.cssText = "position:fixed;left:50%;top:calc(var(--os-top, 40px) + 8px);transform:translateX(-50%);z-index:9995;display:flex;align-items:center;gap:10px;max-width:calc(100vw - 24px);padding:6px 6px 6px 14px;border-radius:99px;background:var(--panel-solid);border-color:var(--accent);font-size:12px;box-shadow:0 10px 30px -10px rgba(0,0,0,.6)";
    const text = document.createElement("span");
    text.style.cssText = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
    const stop = document.createElement("button");
    stop.className = "os-btn"; stop.textContent = "Stop"; stop.title = "Stop the agent (Esc)";
    stop.style.cssText = "border-radius:99px;padding:4px 14px;border-color:var(--danger)";
    stop.onclick = (e) => { if (e.isTrusted) stopOperator(); };
    bar.append(text, stop);
    const cursor = document.createElement("div");
    cursor.setAttribute("data-operator-ui", ""); cursor.setAttribute("aria-hidden", "true");
    cursor.style.cssText = `position:fixed;left:0;top:0;z-index:9996;pointer-events:none;transform:translate(${innerWidth / 2}px,${innerHeight / 2}px);transition:transform 160ms cubic-bezier(.2,.8,.2,1);filter:drop-shadow(0 2px 4px rgba(0,0,0,.5))`;
    cursor.innerHTML = '<svg width="22" height="22" viewBox="0 0 22 22"><path d="M3 2l15 8-6.4 1.9L8.5 18z" fill="var(--accent)" stroke="var(--bg)" stroke-width="1.5" stroke-linejoin="round"/></svg>';
    document.body.append(bar, cursor);
    window.addEventListener("keydown", onEscape, true);
    layer = { cursor, bar, text };
  }
  layer.text.textContent = `${who}: ${doing}`;
  clearTimeout(hideTimer);
  hideTimer = window.setTimeout(hideLayer, 20_000);
}
function hideLayer() {
  clearTimeout(hideTimer);
  window.removeEventListener("keydown", onEscape, true);
  layer?.bar.remove(); layer?.cursor.remove(); layer = null;
  useOperator.setState({ who: null, doing: "" });
}
async function pointAt(x: number, y: number) {
  if (!layer) return;
  layer.cursor.style.transform = `translate(${x}px, ${y}px)`;
  if (!motionOn()) return;
  await new Promise((r) => setTimeout(r, 170));
  layer?.cursor.firstElementChild?.animate([{ transform: "scale(1)" }, { transform: "scale(.78)" }, { transform: "scale(1)" }], { duration: 180 });
}

/** Stop every agent that is using the screen. They are told, and told not to come back. */
export function stopOperator() {
  for (const id of grants.keys()) { stopped.add(id); setTimeout(() => stopped.delete(id), 60_000); }
  grants.clear();
  hideLayer();
  bus.emit("operator:stopped");
  bus.emit("notify", { title: "Agents stopped", body: "Nothing is using your screen any more.", kind: "info" });
}
/** A run is over: take the cursor away and forget its permission. */
export function endOperator(id: string) {
  const had = grants.delete(id);
  stopped.delete(id);
  if (had && !grants.size) hideLayer();
}

/* ── Reading the page, and the frames inside it ──────────────────────────── */

let core: OperatorCore | null = null;
const getCore = () => (core ??= operatorCore(window as Window & typeof globalThis, SECRET_SOURCE));

let frameSeq = 0;
function askFrame<T>(frame: HTMLIFrameElement, op: string, args: unknown[] = [], ms = 1500): Promise<T> {
  return new Promise((resolve, reject) => {
    const id = `f${++frameSeq}`;
    const off = () => { clearTimeout(t); window.removeEventListener("message", on); };
    const on = (e: MessageEvent) => {
      const m = e.data as { k?: string; id?: string; v?: T; err?: string } | null;
      if (e.source !== frame.contentWindow || m?.k !== FRAME_KEY || m.id !== id) return;
      off(); if (m.err) reject(new Error(m.err)); else resolve(m.v as T);
    };
    const t = setTimeout(() => { off(); reject(new Error("no answer")); }, ms);
    window.addEventListener("message", on);
    frame.contentWindow?.postMessage({ k: FRAME_KEY, id, op, args }, "*");
  });
}

/** Fill in the contents of every frame in a snapshot that can answer. */
async function withFrames(lines: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const l of lines) {
    out.push(l);
    const m = /^\[(e\d+)\] frame /.exec(l);
    if (!m) continue;
    const el = getCore().element(m[1]);
    if (!(el instanceof HTMLIFrameElement)) continue;
    try {
      // A proxied page answers for itself, and a big page takes a moment to describe.
      const inner = await askFrame<string[]>(el, "snapshot", [{}], el.getAttribute("data-browser-frame") === "web" ? 4000 : 500);
      out.push(...inner.map((x) => "  " + x.replace(/^\[(e\d+)\]/, `[${m[1]}.$1]`)));
    } catch {
      out.push(el.getAttribute("data-browser-frame") === "frame"
        ? '  (a site shown as a frame can only be used by the person; to operate it, open it again with web_open and mode "web")'
        : "  (this frame cannot be read or operated: it belongs to another site or was not made here)");
    }
  }
  return out;
}

const frameEl = (id: string) => document.querySelector(`[data-window-id="${CSS.escape(id)}"]`);
const OVERLAYS = "[role=menu],[role=dialog],[role=alertdialog],.fixed.inset-0";
/** Open menus, dialogs, the launcher, the palette: whatever sits above the windows. */
function overlays(): Element[] {
  const all = [...document.querySelectorAll(OVERLAYS)].filter((e) => !e.closest("[data-window-id],[data-operator-ui],[data-human-only],[aria-hidden=true]") && !e.matches("canvas,.pointer-events-none") && e.checkVisibility());
  return all.filter((e) => !all.some((p) => p !== e && p.contains(e)));
}

async function read(scope = ""): Promise<{ lines: string[]; title: string }> {
  const c = getCore(), wm = useWM.getState();
  const wanted = scope && scope !== "desktop" && scope !== "all" ? scope : "";
  const win = wm.windows.find((w) => w.id === (wanted || wm.focused)) ?? (wanted ? wm.windows.find((w) => w.appId === wanted) : undefined);
  if (wanted && !win) throw new Error(`No window ${wanted}. Open: ${wm.windows.map((w) => `${w.id} (${w.appId})`).join(", ") || "none"}.`);
  const list = wm.windows.filter((w) => w.pinned || w.workspace === wm.activeWorkspace).map((w) => `${w.id} "${w.title}" (${w.appId}${w.state === "minimized" ? ", minimized" : ""}${w.id === wm.focused ? ", focused" : ""})`);
  if (scope === "all") return { title: "The whole screen", lines: await withFrames(c.snapshot()) };
  if (scope === "desktop") return { title: `The desktop. Workspace ${wm.activeWorkspace} of ${wm.workspaces}. Windows: ${list.join("; ") || "none"}`, lines: c.snapshot({ skip: "[data-window-id]" }) };
  const lines: string[] = [];
  for (const o of overlays()) lines.push("(on top of everything)", ...c.snapshot({ root: o }), "(end)");
  const el = win && win.state !== "minimized" ? frameEl(win.id) : null;
  // The phone shell draws one app and no frames.
  lines.push(...await withFrames(c.snapshot({ root: el ?? document.querySelector(".app-surface") ?? document.body })));
  return { title: win ? `Window ${win.id} "${win.title}" (${win.appId})` : "The screen", lines };
}

const CHARS = 9000;
function show(title: string, lines: string[], find?: string): string {
  let body = lines;
  if (find) {
    const f = find.toLowerCase();
    body = lines.filter((l) => l.toLowerCase().includes(f));
    if (!body.length) return `${title}\nNothing on screen contains "${find}".`;
  }
  const text = body.join("\n");
  return `${title}\n${text.length > CHARS ? `${text.slice(0, CHARS)}\n(cut here: ${text.length - CHARS} more characters. Use find, or scope, to see the rest.)` : text || "(empty)"}`;
}

/* ── Doing ───────────────────────────────────────────────────────────────── */

const s = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : "");
const n = (v: unknown) => { const x = typeof v === "string" && v.trim() ? Number(v) : v; return typeof x === "number" && Number.isFinite(x) ? x : undefined; };
const yes = (v: unknown) => v === true || v === "true";

/** Where a ref lives: in this page, or inside a frame that can answer for itself. */
function locate(ref: string): { frame: HTMLIFrameElement | null; ref: string } | null {
  const [a, b] = ref.replace(/[[\]]/g, "").split(".");
  if (!b) return { frame: null, ref: a };
  const el = getCore().element(a);
  return el instanceof HTMLIFrameElement ? { frame: el, ref: b } : null;
}

async function targetOf(ref: string): Promise<CoreTarget | null> {
  const at = locate(ref);
  if (!at) return null;
  if (!at.frame) return getCore().target(at.ref);
  const t = await askFrame<CoreTarget | null>(at.frame, "target", [at.ref]).catch(() => null);
  const r = at.frame.getBoundingClientRect();
  return t && { ...t, x: t.x + r.left, y: t.y + r.top, windowId: at.frame.closest("[data-window-id]")?.getAttribute("data-window-id") ?? null };
}

/** Where keys and scrolling go when no ref says: whatever is on top, as they would for a person. */
function onTop(): { top?: Element; root: Element } {
  const fw = useWM.getState().focused, top = overlays().at(-1);
  return { top, root: top || (fw && frameEl(fw)) || document.querySelector(".app-surface") || document.body };
}
/** The frame that gets keys sent without a ref: that is where a person's typing would go. */
function keyFrame(): HTMLIFrameElement | null {
  const { top, root } = onTop(), a = document.activeElement;
  if (a instanceof HTMLIFrameElement && root.contains(a)) return a;
  const f = top ? null : root.querySelector(".app-surface iframe");
  return f instanceof HTMLIFrameElement ? f : null;
}
const isTextField = (el: Element | null) => !!el && ((el instanceof HTMLInputElement && /^(text|search|email|url|tel|number)$/.test(el.type)) || el instanceof HTMLTextAreaElement || (el as HTMLElement).isContentEditable);

async function act(name: string, args: Record<string, unknown>): Promise<CoreResult> {
  const c = getCore(), ref = s(args.ref), at = ref ? locate(ref) : { frame: null, ref: "" };
  if (!at) return { ok: false, reason: "That frame is gone. Take a new ui_snapshot." };
  const num = { x: n(args.x), y: n(args.y), dx: n(args.dx), dy: n(args.dy) };
  const call = (op: "click" | "type" | "set" | "drag", ...a: unknown[]): CoreResult | Promise<CoreResult> =>
    at.frame ? askFrame<CoreResult>(at.frame, op, a, 6000) : (c[op] as (...x: unknown[]) => CoreResult | Promise<CoreResult>)(...a);
  switch (name) {
    case "ui_click": return call("click", at.ref, { button: s(args.button), count: n(args.count), x: num.x, y: num.y });
    case "ui_type": return call("type", at.ref, s(args.text), { append: yes(args.append), submit: yes(args.submit) });
    case "ui_set": return call("set", at.ref, s(args.value));
    case "ui_drag": {
      const to = s(args.to) ? locate(s(args.to)) : null;
      if (to && to.frame !== at.frame) return { ok: false, reason: "Cannot drag between a framed app and the desktop." };
      return call("drag", at.ref, { to: to?.ref, ...num });
    }
    case "ui_scroll": return at.frame ? askFrame<CoreResult>(at.frame, "scroll", [s(args.direction), at.ref]) : c.scroll(s(args.direction), at.ref || undefined, onTop().root);
    case "ui_key": {
      const k = parseKeys(s(args.keys));
      if (!k.ok) return k;
      const opts = { hold: n(args.hold) };
      const inner = at.frame ?? (ref ? null : keyFrame());
      if (inner) return askFrame<CoreResult>(inner, "keys", [k.presses as CoreKey[], { ...opts, ref: at.ref || undefined }], 30_000);
      return c.keys(k.presses, { ...opts, ref: at.ref || undefined, root: onTop().root });
    }
    case "ui_window": return windowAction(args);
  }
  return { ok: false, reason: `Unknown tool ${name}.` };
}

function windowAction(args: Record<string, unknown>): CoreResult {
  const wm = useWM.getState(), id = s(args.windowId) || wm.focused || "", win = wm.windows.find((w) => w.id === id);
  const cmd = layoutCommand(args, !!win, wm.workspaces);
  if (!cmd.ok) return cmd;
  switch (cmd.do) {
    case "move": wm.move(id, cmd.x, cmd.y); break;
    case "resize": wm.resize(id, cmd.w, cmd.h, win!.x, win!.y); break;
    case "snap": if (!snapGeometry(cmd.zone as SnapZone)) return { ok: false, reason: "Unknown zone." }; wm.snap(id, cmd.zone as SnapZone); break;
    case "maximize": if (win!.state !== "maximized") wm.toggleMaximize(id); break;
    case "minimize": wm.minimize(id); break;
    case "restore": if (win!.state === "maximized") wm.toggleMaximize(id); else wm.restore(id); break;
    case "focus": wm.restore(id); break;
    case "workspace": wm.sendToWorkspace(id, cmd.number); break;
    case "switch_workspace": wm.setWorkspace(cmd.number); break;
    case "tile": wm.tileAll(); break;
    case "cascade": wm.cascadeAll(); break;
    case "minimize_all": wm.minimizeAll(); break;
  }
  return { ok: true };
}

/** The focused window's canvases only: an animated wallpaper is not a change. */
const canvases = () => { const id = useWM.getState().focused, el = (id && frameEl(id)) || document.querySelector(".app-surface"); return el ? getCore().pixels(el) : ""; };

/** Every secret this page knows by value, so none can reach an agent by any route. */
export const forAgent = (text: string) =>
  scrubSecrets(text, [...Object.values(useSettings.getState().ai.keys), useBridge.getState().token].filter((x): x is string => typeof x === "string"));

/** The way in for every agent: what comes back has had anything secret cut out of it. */
export async function runOperatorTool(name: string, args: Record<string, unknown>, caller: OperatorCaller): Promise<string> {
  return forAgent(await operate(name, args, caller));
}

/** The one question at the start: may this agent use the screen? Null means yes. */
export async function ensureGrant(caller: OperatorCaller): Promise<string | null> {
  if (stopped.has(caller.id)) throw new OperatorStopped();
  const known = grants.get(caller.id);
  if (known && Date.now() - known.at > IDLE) grants.delete(caller.id);
  if (grants.has(caller.id)) return null;
  const a = await allowed(caller, "Use this desktop: see the screen, click, type and press keys. Deleting, sending, and anything that reaches your computer still ask.", true);
  if (!a.ok) return a.text;
  grantFor(caller).all = a.all;
  return null;
}

/** Run one ui_ tool for an agent. Always answers with text; never throws, except for Stop. */
async function operate(name: string, args: Record<string, unknown>, caller: OperatorCaller): Promise<string> {
  if (stopped.has(caller.id)) throw new OperatorStopped();
  const no = await ensureGrant(caller);
  if (no) return no;
  const g = grantFor(caller);
  if (++g.actions > MAX_OPERATOR_STEPS * 25) return "That is a lot of actions for one session. Stop and tell the user where things stand.";

  try {
    if (name === "ui_snapshot") {
      showLayer(caller.name, "Reading the screen");
      const r = await read(s(args.scope));
      return show(r.title, r.lines, s(args.find) || undefined);
    }
    if (name === "ui_wait") {
      const text = s(args.text).toLowerCase(), gone = yes(args.gone), until = performance.now() + Math.min(30_000, Math.max(0, n(args.ms) ?? 5000));
      showLayer(caller.name, describeOperatorCall(name, args));
      for (;;) {
        if (stopped.has(caller.id)) throw new OperatorStopped();
        const has = (await read()).lines.some((l) => l.toLowerCase().includes(text));
        if (has !== gone) return gone ? "It is gone." : "It is on screen.";
        if (performance.now() > until) return gone ? "It is still there." : "It did not appear in time.";
        await new Promise((r) => setTimeout(r, 200));
      }
    }

    const ref = s(args.ref);
    const t = ref ? await targetOf(ref) : null;
    if (ref && !t) return "That control is no longer on screen. Take a new ui_snapshot.";
    if (t?.secret && name !== "ui_click") return "That field holds a secret. Only the person may fill it in; ask them to.";
    const wm = useWM.getState();
    const win = wm.windows.find((w) => w.id === (t?.windowId ?? wm.focused));
    const label = t?.label ?? "";

    // The question a person would want asked, before the thing happens.
    const at = ref ? locate(ref) : null, frame = ref ? at?.frame ?? null : name === "ui_key" ? keyFrame() : null;
    const submits = name === "ui_type" && (args.submit === true || args.submit === "true");
    // A frame's own word for what is a text field is not taken: its keys ask more often instead.
    const keyed = name !== "ui_key" ? null : keyRisk(s(args.keys), label || (frame ? s(await askFrame<string>(frame, "focusedLabel").catch(() => "")) : getCore().focusedLabel()), !frame && isTextField(at ? getCore().element(at.ref) : document.activeElement));
    const pressing = name === "ui_click" || name === "ui_set" || submits ? label : "";
    const outside = win && name !== "ui_window" && name !== "ui_scroll" && ASK_EVERY_TIME.has(win.appId);
    // A control on a web page belongs to a stranger's page, not to the person's own apps: "Allow all this
    // session" covers the desktop, but buying, sending, posting, deleting and signing in on a page still ask.
    const inPage = frame?.getAttribute("data-browser-frame") === "web";
    if ((!g.all || inPage) && (outside || keyed || isRiskyLabel(pressing))) {
      const where = inPage ? ` on the web page "${(frame?.title ?? "").slice(0, 60)}"` : win ? ` in ${win.title}` : "";
      const value = name === "ui_type" ? s(args.text) : name === "ui_set" ? s(args.value) : "";
      const what = outside
        ? `${describeOperatorCall(name, args, label)} in ${win.title}, which reaches your real computer${value ? `: ${shown(value)}` : ""}`
        : keyed ? `${keyed.ask}${keyed.unseen ? "" : where}`
          : `${submits ? "Type and submit in" : name === "ui_set" ? "Set" : "Press"} "${pressing}"${name === "ui_set" ? ` to "${shown(value)}"` : ""}${where}`;
      const a = await allowed(caller, what);
      if (!a.ok) return a.text;
      if (stopped.has(caller.id)) throw new OperatorStopped();
    }

    const doing = describeOperatorCall(name, args, t?.secret || isSecretLabel(label) ? "a private field" : label);
    showLayer(caller.name, doing);
    useOperator.setState((x) => ({ who: caller.name, doing, actions: x.actions + 1 }));

    // A control in a window behind others is brought forward first, as a person would.
    if (t?.windowId && t.windowId !== useWM.getState().focused) { useWM.getState().restore(t.windowId); await getCore().settle(300); }
    const before = await read(), notes = wm.notifications[0]?.id, wins = new Map(useWM.getState().windows.map((w) => [w.id, w])), px = canvases();
    if (t) await pointAt(t.x + (n(args.x) ?? t.w / 2), t.y + (n(args.y) ?? t.h / 2));
    if (stopped.has(caller.id)) throw new OperatorStopped();

    const done = await act(name, args);
    if (!done.ok) { g.guard.note(JSON.stringify([name, args]), false); return `Not done: ${done.reason}`; }
    await new Promise((r) => setTimeout(r, 40));
    await getCore().settle();

    // What happened, measured here. The agent's own opinion is not consulted.
    const now = useWM.getState(), facts: string[] = [];
    for (const w of now.windows) {
      const b = wins.get(w.id);
      if (!b) facts.push(`Window opened: ${w.id} "${w.title}" (${w.appId}).`);
      else if (b.state !== w.state || b.workspace !== w.workspace || b.x !== w.x || b.y !== w.y || b.w !== w.w || b.h !== w.h) facts.push(`Window ${w.id} is now ${w.state}, ${Math.round(w.w)}x${Math.round(w.h)} at ${Math.round(w.x)},${Math.round(w.y)}, workspace ${w.workspace}.`);
    }
    for (const [id, w] of wins) if (!now.windows.some((x) => x.id === id)) facts.push(`Window closed: ${id} "${w.title}".`);
    for (const x of now.notifications) { if (x.id === notes) break; facts.push(`Notification: ${x.title}${x.body ? `. ${x.body}` : ""}`); if (facts.length > 12) break; }
    const after = await read();
    // A different window is a different screen: show it whole instead of comparing the two.
    if (before.title !== after.title) facts.push(show(`Now showing: ${after.title}`, after.lines));
    else { const d = describeChange(before.lines, after.lines); if (d) facts.push(`Changed on screen:\n${d}`); }
    if (!facts.length && canvases() !== px) facts.push("The picture on a canvas changed.");
    const warn = g.guard.note(JSON.stringify([name, args]), facts.length > 0);
    if (!facts.length) facts.push(done.note ? "" : "Done, but nothing visible changed.");
    return [done.note, ...facts, warn].filter(Boolean).join("\n");
  } catch (e) {
    if (e instanceof OperatorStopped) throw e;
    return `Not done: ${e instanceof Error ? e.message : String(e)}`;
  }
}

