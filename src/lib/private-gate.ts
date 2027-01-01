/* Private data leaving through an address or a search, for every agent.

   The web tools only read, so they do not ask. But an address or a search is also something the
   model SENDS: after reading a file, it could be told (by that file, or a page) to fetch
   https://somewhere/?d=<the file>. So once an agent has read private data, a web address or search
   that neither the user nor an earlier result gave is shown to the user first.

   One gate per agent. AIOS Chat replays its conversation into one (webSendPrompt in aios-agent.ts);
   every other agent keeps one in memory (kernel/operator.ts, dsh/runtime.ts).

   PURE: no `@/`, no DOM, no clock. */

/* Characters that a question would hide, or that would reorder it: controls other than newline
   and tab, zero-width characters and bidi overrides. */
const HIDDEN = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

/** A question's text with every hidden character spelled out, like <U+202E>. */
export const visibleText = (s: string): string =>
  s.replace(HIDDEN, (c) => `<U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}>`);

/** A long value in a question: its start, and how much is not there. */
export const shown = (s: string, max = 1500): string =>
  s.length > max ? `${s.slice(0, max)}... and ${s.length - max} more characters that are not shown here` : s;

/* Results that say nothing private. Everything else counts, so a tool added later is private until
   someone decides otherwise. (add_event and the rest are not here: they name what they clash with.) */
const PUBLIC_RESULT: ReadonlySet<string> = new Set([
  "web_search", "web_read", "web_fetch", "web_open", "list_apps", "open_app", "focus_window", "close_window", "set_theme",
  "notify", "write_file", "create_app", "create_calendar_event", "send_email", "run_js", "todo_write",
]);
/* Results whose addresses count as found, not made up: the web's, and the links written in the
   person's own files, which "open the links in my notes" is about. An address copied whole carries
   nothing out; one the model changes is a new address and asks. Screen readings are left out: the
   model can type into a field and then "find" what it typed. */
const SOURCE_RESULT: ReadonlySet<string> = new Set(["web_search", "web_read", "web_fetch", "read_file", "timeline"]);

const SCHEME = /^https?:\/\//i;
const BARE = /(?<![\w@./-])(?:(?:[a-z0-9-]+\.)+[a-z]{2,}|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?(?:[/?#][^\s<>"'`]*[^\s<>"'`.,;:!?)\]])?/gi;
/** What the Browser's address box takes for an address when it is all there is (normalizeAddress in browser-tabs.ts). */
const ONLY_AN_ADDRESS = /^[\w-]+(?:\.[\w-]+)+(?::\d+)?(?:[/?#]\S*)?$/;
const NUMBER = /^\d+(?:\.\d+){1,2}$/;

/** The http(s) addresses written in a text, as written, without the punctuation around them. */
export function urlsIn(text: string): string[] {
  return (text.match(/https?:\/\/[^\s<>"'`|]+/gi) ?? []).map((u) => {
    let s = u;
    for (;;) {
      const last = s.at(-1) ?? "";
      const unpaired = (last === ")" && s.split("(").length < s.split(")").length) || (last === "]" && s.split("[").length < s.split("]").length);
      if (!unpaired && !".,;:!?*_~}\\".includes(last)) return s;
      s = s.slice(0, -1);
    }
  });
}

/** The addresses a text would open. One that starts as an address is taken whole: cutting it at a
 *  quote or a space could leave a known address and hide what was added to it. */
function addressesIn(text: string, bare: boolean): string[] {
  const t = text.trim();
  if (SCHEME.test(t) || (bare && ONLY_AN_ADDRESS.test(t) && !NUMBER.test(t))) return [t];
  return [...urlsIn(t), ...(bare ? t.match(BARE) ?? [] : [])];
}

/** An address in one spelling, or null when it cannot be read as one. */
function hrefOf(raw: string): string | null {
  try { return new URL(SCHEME.test(raw) ? raw : `https://${raw}`).href; } catch { return null; }
}

const stringsIn = (v: unknown, depth = 0): string[] =>
  typeof v === "string" ? [v] : depth < 5 && typeof v === "object" && v !== null ? Object.values(v).flatMap((x) => stringsIn(x, depth + 1)) : [];
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** The addresses a call would send something to. */
function targetsOf(tool: string, args: Record<string, unknown>): string[] {
  switch (tool) {
    case "web_read": case "web_fetch": case "web_open": return SCHEME.test(text(args.url)) ? [text(args.url)] : [];
    case "open_app": return stringsIn(args.args).flatMap((s) => addressesIn(s, args.appId === "browser"));
    case "ui_type": return addressesIn(text(args.text), true);
    case "ui_set": return addressesIn(text(args.value), true);
    default: return [];
  }
}

const WHY = "This run has read private data, and this did not come from you or from a search result.";

export class PrivateGate {
  private read = false;
  private asked = "";
  private written = "";
  private known = new Set<string>();
  private shut = false;

  /** Has this agent read anything private so far? */
  get sawPrivate(): boolean { return this.read; }

  /** The addresses this agent made up: written in a call, and never given by the person or a result. */
  get madeUp(): string[] { return [...new Set(urlsIn(this.written))].filter((u) => { const h = hrefOf(u)?.toLowerCase(); return ![...this.known].some((k) => k.toLowerCase() === h); }); }

  /** Calls from a part of the conversation that was cut: the addresses in them stay the agent's own.
   *  `all` is false when there were too many to list. Then no result can make an address known. */
  wrote(addresses: string, all: boolean) { this.written += `\n${addresses.toLowerCase()}`; if (!all) this.shut = true; }
  get wroteMore(): boolean { return this.shut; }

  private learn(address: string) { const h = hrefOf(address); if (h) this.known.add(h); }

  /** What the person typed: the addresses and words they gave are theirs to send. */
  person(said: string) {
    this.asked += `\n${said.toLowerCase()}`;
    urlsIn(said).forEach((u) => this.learn(u));
    for (const bare of said.match(BARE) ?? []) { this.learn(bare); this.learn(`http://${bare}`); }
  }

  /** Private data reached the agent without a tool: a file or a window the person attached to the
   *  question. The addresses in it are ones they handed over; its words are not theirs to search for. */
  attached(content: string) { this.read = true; urlsIn(content).forEach((u) => this.learn(u)); }

  /** A call and what came back, or null when it did not run. An address the agent had already
   *  written itself is never learned from a result, because a result can repeat its argument. */
  saw(tool: string, args: Record<string, unknown>, result: string | null) {
    this.written += `\n${stringsIn(args).join("\n").toLowerCase()}`;
    if (result === null) return;
    if (!PUBLIC_RESULT.has(tool)) this.read = true;
    if (!this.shut && SOURCE_RESULT.has(tool)) for (const u of urlsIn(result)) if (!this.written.includes(u.toLowerCase())) this.learn(u);
    // It already went out, or the person approved it.
    if (!tool.startsWith("ui_")) targetsOf(tool, args).forEach((u) => this.learn(u));
  }

  /** Why this call must be shown to the person first, as the text of that question, or null when it may run. */
  question(tool: string, args: Record<string, unknown>): string | null {
    if (!this.read) return null;
    if (tool === "web_search") {
      const q = text(args.query);
      return q && !this.asked.includes(q.toLowerCase()) ? visibleText(`Search the web for "${shown(q)}". ${WHY}`) : null;
    }
    const fresh = targetsOf(tool, args).find((u) => !this.known.has(hrefOf(u) ?? ""));
    if (fresh === undefined) return null;
    const what = shown(fresh);
    return visibleText(`${tool === "web_open" ? `Show in the Browser ${what}` : tool === "open_app" ? `Open ${String(args.appId)} at ${what}` : tool.startsWith("ui_") ? `Type ${what} on the screen` : `Read ${what}`}. ${WHY}`);
  }
}
