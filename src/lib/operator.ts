/* Operator: the rules of "an agent may use this desktop the way a person does".

   The tools any agent gets, what they need a person's OK for, how a key chord is read, and
   how the harness says what an action changed. The agent never reports its own success: every
   action is answered with the difference the harness measured on screen.

   PURE: no `@/`, no DOM, no clock. The DOM half is lib/operator-dom.ts; kernel/operator.ts
   joins the two. */

export interface OperatorTool {
  name: string;
  desc: string;
  /** JSON Schema properties; `required` lists the ones that must be there. */
  props: Record<string, { type: "string" | "number" | "boolean"; description?: string }>;
  required: string[];
}

const REF = { type: "string", description: "A ref from ui_snapshot, like e12 (or e40.e3 inside a framed app)." } as const;

export const OPERATOR_TOOLS: OperatorTool[] = [
  {
    name: "ui_snapshot",
    desc: "Read the screen as text. Every control has a ref like [e12] that the other ui_ tools take. Default scope: the focused window and any open menu or dialog. scope can be a window id, \"desktop\" (top bar, dock, icons, windows) or \"all\". find keeps only lines containing that text.",
    props: { scope: { type: "string" }, find: { type: "string" } }, required: [],
  },
  {
    name: "ui_click",
    desc: "Click a control. button: left (default) or right for its context menu. count 2 double-clicks. x and y are optional pixels from the control's top-left corner, for canvases and sliders.",
    props: { ref: REF, button: { type: "string" }, count: { type: "number" }, x: { type: "number" }, y: { type: "number" } }, required: ["ref"],
  },
  {
    name: "ui_type",
    desc: "Type into a text field, replacing what is there (append: true adds to the end). submit: true presses Enter afterwards.",
    props: { ref: REF, text: { type: "string" }, append: { type: "boolean" }, submit: { type: "boolean" } }, required: ["ref", "text"],
  },
  {
    name: "ui_set",
    desc: "Set a dropdown (option text or value), checkbox (true/false), slider, number, date or colour field.",
    props: { ref: REF, value: { type: "string" } }, required: ["ref", "value"],
  },
  {
    name: "ui_key",
    desc: "Press keys in the focused window: \"Enter\", \"ArrowLeft*3\", \"cmd+k\", or several separated by spaces (\"ArrowUp ArrowUp Space\"). ref focuses a control first. hold keeps the last key down for that many milliseconds.",
    props: { keys: { type: "string" }, ref: REF, hold: { type: "number" } }, required: ["keys"],
  },
  {
    name: "ui_drag",
    desc: "Drag from a control to another control (to), or by dx, dy pixels. x and y start the drag that far from the top-left corner of ref, which is how to draw on a canvas.",
    props: { ref: REF, to: REF, dx: { type: "number" }, dy: { type: "number" }, x: { type: "number" }, y: { type: "number" } }, required: ["ref"],
  },
  {
    name: "ui_scroll",
    desc: "Scroll the focused window, or the area around ref. direction: up, down, left, right, top, bottom.",
    props: { direction: { type: "string" }, ref: REF }, required: ["direction"],
  },
  {
    name: "ui_wait",
    desc: "Wait until text appears on screen (or, with gone: true, disappears), up to ms milliseconds (default 5000, at most 30000).",
    props: { text: { type: "string" }, ms: { type: "number" }, gone: { type: "boolean" } }, required: ["text"],
  },
  {
    name: "ui_window",
    desc: "Manage windows. action: move (x, y), resize (w, h), snap (zone: left, right, top, bottom, tl, tr, bl, br, max, center), maximize, minimize, restore, focus, workspace (number: send the window there), switch_workspace (number), tile, cascade, minimize_all. windowId defaults to the focused window.",
    props: { action: { type: "string" }, windowId: { type: "string" }, x: { type: "number" }, y: { type: "number" }, w: { type: "number" }, h: { type: "number" }, zone: { type: "string" }, number: { type: "number" } }, required: ["action"],
  },
];

export const OPERATOR_NAMES: ReadonlySet<string> = new Set(OPERATOR_TOOLS.map((t) => t.name));
export const isOperatorTool = (name: string) => OPERATOR_NAMES.has(name);

/** Steps a run may take once it starts using the screen: one look and one act per control. */
export const MAX_OPERATOR_STEPS = 40;

/* ── What still needs a person ───────────────────────────────────────────── */

/** Apps that reach outside this browser tab. Every action in them is asked about, because a
 *  web page the agent has just read could be steering it, and these lead to a real shell. */
export const ASK_EVERY_TIME: ReadonlySet<string> = new Set(["console", "bridge"]);

const RISKY = /\b(delete|erase|remove|clear|reset|forget|wipe|discard|uninstall|revoke|overwrite|empty|send|publish|post|deploy|pay|buy|purchase|subscribe|import|restore|disconnect|approve|allow|grant|arm|sign (in|out|up)|log ?out)\b/i;
const SECRET = /\b(api[\s_-]?keys?|access[\s_-]?tokens?|pairing[\s_-]?token|token|secret|password|passphrase|passcode|credential|private[\s_-]?key|seed phrase)\b/i;

/** As source text, for the DOM half and the copy of it sent into frames. */
export const SECRET_SOURCE = SECRET.source;

/** Would a careful person want to be asked before this control is pressed? */
export const isRiskyLabel = (label: string): boolean => RISKY.test(label);
/** Fields whose value an agent may neither read nor write. "Max tokens" is a number, not a secret. */
export const isSecretLabel = (label: string): boolean => SECRET.test(label.replace(/max(imum)?[\s_-]*tokens?|tokens?[\s_-]*(limit|count|budget|per)/gi, ""));

/** Things shaped like a credential, wherever they turn up: a page, a file, a revealed field. */
const KEY_SHAPES = /\b(?:(?=[\w.-]*\d)(?:(?:sk|pk|rk|gsk|xai|hf|ghp|gho|ghs|ghu|github_pat|glpat|xox[abprs])[-_]|AIza|AKIA|ya29\.)[A-Za-z0-9_.-]{15,}[A-Za-z0-9_-]|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,})/g;
/** Last gate on everything an agent is told: known secrets by value, others by shape. Hiding
 *  masked fields is not enough, because a person can press Show with an agent watching. */
export function scrubSecrets(text: string, known: readonly string[] = []): string {
  let out = text;
  for (const k of [...known].filter((x) => x.trim().length >= 6).sort((a, b) => b.length - a.length)) out = out.split(k).join("(secret)");
  return out.replace(KEY_SHAPES, "(secret)");
}

/* ── Keys ────────────────────────────────────────────────────────────────── */

export interface KeyPress { key: string; code: string; ctrl: boolean; meta: boolean; alt: boolean; shift: boolean; times: number }

const NAMED: Record<string, [string, string]> = {
  enter: ["Enter", "Enter"], return: ["Enter", "Enter"], esc: ["Escape", "Escape"], escape: ["Escape", "Escape"], tab: ["Tab", "Tab"],
  space: [" ", "Space"], backspace: ["Backspace", "Backspace"], delete: ["Delete", "Delete"], home: ["Home", "Home"], end: ["End", "End"],
  pageup: ["PageUp", "PageUp"], pagedown: ["PageDown", "PageDown"],
  up: ["ArrowUp", "ArrowUp"], down: ["ArrowDown", "ArrowDown"], left: ["ArrowLeft", "ArrowLeft"], right: ["ArrowRight", "ArrowRight"],
  arrowup: ["ArrowUp", "ArrowUp"], arrowdown: ["ArrowDown", "ArrowDown"], arrowleft: ["ArrowLeft", "ArrowLeft"], arrowright: ["ArrowRight", "ArrowRight"],
};
const PUNCT: Record<string, string> = { ",": "Comma", ".": "Period", "/": "Slash", ";": "Semicolon", "'": "Quote", "[": "BracketLeft", "]": "BracketRight", "\\": "Backslash", "`": "Backquote", "-": "Minus", "=": "Equal" };

export function parseKeys(spec: string): { ok: true; presses: KeyPress[] } | { ok: false; reason: string } {
  const out: KeyPress[] = [];
  for (const raw of spec.trim().split(/\s+/).filter(Boolean)) {
    const m = /^(.+?)(?:\*(\d+))?$/.exec(raw);
    if (!m) return { ok: false, reason: `Cannot read "${raw}".` };
    const times = m[2] ? Number(m[2]) : 1;
    if (times < 1 || times > 200) return { ok: false, reason: "A key can repeat 1 to 200 times." };
    const parts = m[1] === "+" ? ["+"] : m[1].split("+").filter(Boolean);
    const last = parts.pop();
    if (!last) return { ok: false, reason: `Cannot read "${raw}".` };
    const p: KeyPress = { key: "", code: "", ctrl: false, meta: false, alt: false, shift: false, times };
    for (const mod of parts) {
      const k = mod.toLowerCase();
      if (k === "ctrl" || k === "control") p.ctrl = true;
      else if (k === "cmd" || k === "meta" || k === "command" || k === "mod") p.meta = true;
      else if (k === "alt" || k === "option") p.alt = true;
      else if (k === "shift") p.shift = true;
      else return { ok: false, reason: `"${mod}" is not a modifier (ctrl, cmd, alt, shift).` };
    }
    const named = NAMED[last.toLowerCase()];
    if (named) [p.key, p.code] = named;
    else if (/^f([1-9]|1[0-2])$/i.test(last)) p.key = p.code = last.toUpperCase();
    else if ([...last].length === 1) {
      p.key = p.shift ? last.toUpperCase() : last;
      p.code = /[a-z]/i.test(last) ? `Key${last.toUpperCase()}` : /\d/.test(last) ? `Digit${last}` : PUNCT[last] ?? "";
    } else return { ok: false, reason: `Unknown key "${last}".` };
    out.push(p);
  }
  return out.length ? { ok: true, presses: out } : { ok: false, reason: "No keys given." };
}

/** What to ask before these keys, or null. Enter and Space press what has the focus. After another
 *  key, that may be a button nobody has seen yet (Tab moves the focus, a first Enter opens a dialog),
 *  so its label cannot be judged beforehand: only plain typing into a text field leaves it alone. */
export function keyRisk(keys: string, focusedLabel: string, focusedIsText: boolean): { unseen: boolean; ask: string } | null {
  const k = parseKeys(keys);
  if (!k.ok) return null;
  const presses = (p: KeyPress) => p.key === "Enter" || p.key === " ";
  const types = (p: KeyPress) => focusedIsText && [...p.key].length === 1 && !p.ctrl && !p.meta && !p.alt;
  if (!k.presses.some(presses)) return null;
  const at = k.presses.findIndex((p) => !types(p));
  // At the first key that is not typing: does it, a repeat of it or a later one press something?
  if (at >= 0 && k.presses.slice(at).some((p, i) => presses(p) && (p.times > 1 || i > 0))) return { unseen: true, ask: `Press ${keys.trim()}: this may press a button that is not on screen yet` };
  return isRiskyLabel(focusedLabel) ? { unseen: false, ask: `Press "${focusedLabel}"` } : null;
}

/* ── Saying what changed ─────────────────────────────────────────────────── */

const bare = (line: string) => line.replace(/^\s*\[[\w.]+\]\s*/, "");

/** The harness's own account of an action, from the screen before and after. Refs are left
 *  out of the comparison: a re-created button with the same words has not changed. */
export function describeChange(before: string[], after: string[], max = 24): string {
  const count = (xs: string[]) => { const m = new Map<string, number>(); for (const x of xs) m.set(bare(x), (m.get(bare(x)) ?? 0) + 1); return m; };
  const had = count(before), has = count(after);
  const added: string[] = [], removed: string[] = [];
  for (const l of after) { const k = bare(l), n = had.get(k) ?? 0; if (n > 0) had.set(k, n - 1); else added.push(l.trim()); }
  for (const l of before) { const k = bare(l), n = has.get(k) ?? 0; if (n > 0) has.set(k, n - 1); else removed.push(bare(l).trim()); }
  if (!added.length && !removed.length) return "";
  const list = (xs: string[], sign: string, cap: number) => [...xs.slice(0, cap).map((x) => `${sign} ${x}`), ...(xs.length > cap ? [`${sign} (${xs.length - cap} more)`] : [])];
  return [...list(added, "+", max), ...list(removed, "-", Math.ceil(max / 3))].join("\n");
}

/** Notices an agent that has stopped getting anywhere: the same action, no change, again. */
export function createLoopGuard(limit = 3) {
  let last = "", same = 0;
  return {
    /** Returns a warning once the same call has changed nothing `limit` times running. */
    note(call: string, changed: boolean): string | null {
      if (changed) { last = ""; same = 0; return null; }
      same = call === last ? same + 1 : 1;
      last = call;
      return same >= limit ? `The same action has changed nothing ${same} times. Stop repeating it: take a ui_snapshot, try another control, or tell the user what is blocking you.` : null;
    },
  };
}

/** One JSON Schema per tool, for agents that speak MCP. */
export const operatorSchema = (t: OperatorTool) => ({ type: "object", properties: t.props, required: t.required });

/** What a call does, in words for the person watching. */
export function describeOperatorCall(tool: string, args: Record<string, unknown>, label = ""): string {
  const what = label ? `"${label.slice(0, 60)}"` : String(args.ref ?? "");
  switch (tool) {
    case "ui_snapshot": return "Reading the screen";
    case "ui_click": return `Clicking ${what}`;
    case "ui_type": return `Typing into ${what}`;
    case "ui_set": return `Setting ${what}`;
    case "ui_key": return `Pressing ${String(args.keys ?? "")}`;
    case "ui_drag": return `Dragging ${what}`;
    case "ui_scroll": return `Scrolling ${String(args.direction ?? "")}`;
    case "ui_wait": return `Waiting for "${String(args.text ?? "").slice(0, 40)}"`;
    case "ui_window": return `Window: ${String(args.action ?? "").replace(/_/g, " ")}`;
    default: return tool;
  }
}
