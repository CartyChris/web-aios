/* ────────────────────────────────────────────────────────────────────────────
   What AIOS Chat remembers between messages.

   Every message used to start from nothing: "open the second one" had no first
   one. A conversation now carries its earlier turns, condensed: what the person
   said and what was answered stay, old tool results are cut to their start.

   Two rules keep the private-data gate (lib/private-gate.ts) at least as strict
   as it was. An address the agent wrote itself stays in the carried call even
   when the rest of the argument is cut, so a later result that repeats it is
   still known to be the agent's own. And when whole runs or steps are dropped,
   a turn takes their place that says whether something private was read in
   them, so the next web address is still asked about, and that lists the
   addresses the agent made up in them, so that reading one back from a file
   does not make it the person's.

   PURE.
   ──────────────────────────────────────────────────────────────────────────── */

import { CONTEXT_MARK, EARLIER_TURNS, EARLIER_WRITES, MORE_ADDRESSES, FOLLOW_UP, clip, gateOf, parseAgentReply } from "./aios-agent";
import { urlsIn } from "./private-gate";
import type { ConvoTurn } from "./aios-resume";

/** Limits of what is carried. A checkpoint holds 200 turns, and one run on the screen can add 80. */
export const MAX_CARRIED_TURNS = 60;
export const MAX_CARRIED_CHARS = 40_000;
/** A conversation that was quiet for this long is over: the next message starts a new one. */
export const THREAD_IDLE_MS = 12 * 3_600_000;
const RESULT_CHARS = { newest: 3000, older: 500 };
const ARG_CHARS = 400;
const ATTACHED_CHARS = 2000;
const ADDRESS_CHARS = 5000;

const startsRun = (t: ConvoTurn, i: number) => i === 0 || (t.role === "user" && t.content.startsWith(FOLLOW_UP));

function runsOf(convo: ReadonlyArray<ConvoTurn>): ConvoTurn[][] {
  const runs: ConvoTurn[][] = [];
  convo.forEach((t, i) => { if (startsRun(t, i)) runs.push([t]); else runs.at(-1)?.push(t); });
  return runs;
}

/** What the gate must still know about a part that is dropped, as the end of the turn that stands for it. */
function madeUpIn(part: ReadonlyArray<ConvoTurn>): string {
  const gate = gateOf(part), list: string[] = [];
  let room = ADDRESS_CHARS, all = !gate.wroteMore;
  for (const u of gate.madeUp) { if (u.length + 1 > room) { all = false; continue; } list.push(u); room -= u.length + 1; }
  return list.length || !all ? `\nAddresses you wrote there yourself, which did not come from the user: ${list.join(" ")}${all ? "" : ` ${MORE_ADDRESSES}`}` : "";
}

const standsFor = (t: ConvoTurn | undefined) => t?.role === "user" && (t.content.startsWith(EARLIER_TURNS) || t.content.startsWith(EARLIER_WRITES));

/** The turn in place of a dropped start, or nothing when the gate need not know about it. */
function standIn(dropped: ReadonlyArray<ConvoTurn>, sawPrivate: boolean): ConvoTurn[] {
  const made = madeUpIn(dropped);
  if (!sawPrivate && !made) return [];
  return [
    { role: "user", content: `${sawPrivate ? EARLIER_TURNS : EARLIER_WRITES}The start of this conversation is not shown here any more.${sawPrivate ? " The user's own data was read in it." : ""}${made}` },
    { role: "assistant", content: '{"final":"Understood."}' },
  ];
}

/** A long argument, cut, with every address that was in it. */
function shortArg(v: unknown): unknown {
  if (typeof v === "string") return v.length > ARG_CHARS ? `${v.slice(0, ARG_CHARS)} [cut] ${urlsIn(v).join(" ")}`.trim() : v;
  if (Array.isArray(v)) return v.map(shortArg);
  return typeof v === "object" && v !== null ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shortArg(x)])) : v;
}

function shorten(t: ConvoTurn, newest: boolean): ConvoTurn {
  if (t.role === "assistant") {
    const step = parseAgentReply(t.content);
    return step.kind === "tool" && t.content.length > ARG_CHARS ? { role: "assistant", content: JSON.stringify({ tool: step.tool, args: shortArg(step.args) }) } : t;
  }
  if (t.content.startsWith("Result of ")) return { role: "user", content: clip(t.content, newest ? RESULT_CHARS.newest : RESULT_CHARS.older) };
  const at = t.content.indexOf(CONTEXT_MARK);
  return at < 0 ? t : { role: "user", content: t.content.slice(0, at) + clip(t.content.slice(at), ATTACHED_CHARS) };
}

/** One run without the replies that could not be read and the requests to send them again. */
function withoutRetries(run: ConvoTurn[]): ConvoTurn[] {
  const out: ConvoTurn[] = [];
  for (const t of run) {
    if (t.role === "user" && t.content.startsWith("That reply was not usable:")) { if (out.at(-1)?.role === "assistant") out.pop(); continue; }
    out.push(t);
  }
  return out;
}

/** One run, condensed. A very long one (an hour on the screen) keeps its question and its last steps. */
function condense(raw: ConvoTurn[], newest: boolean): ConvoTurn[] {
  const run = withoutRetries(raw);
  const all = run.map((t) => shorten(t, newest));
  const short = sizeOf(all) > MAX_CARRIED_CHARS ? run.map((t) => shorten(t, false)) : all;
  if (short.length <= MAX_CARRIED_TURNS - 2 && sizeOf(short) <= MAX_CARRIED_CHARS) return short;
  const tail: ConvoTurn[] = [];
  for (let i = short.length - 1, chars = 0; i > 0 && tail.length < 40 && chars < MAX_CARRIED_CHARS / 2; i--) { tail.unshift(short[i]); chars += short[i].content.length; }
  while (tail.length > 1 && tail[0].role !== "assistant") tail.shift();
  return [short[0], { role: "assistant", content: '{"final":"(Steps in between are not shown here any more.)"}' }, { role: "user", content: `${EARLIER_TURNS}Steps in between were cut. The user's own data may have been read in them.${madeUpIn(raw)}` }, ...tail];
}

const sizeOf = (run: ConvoTurn[]) => run.reduce((n, t) => n + t.content.length, 0);

/** What the next message goes on from: the newest runs that fit, condensed. */
export function carry(convo: ReadonlyArray<ConvoTurn>): ConvoTurn[] {
  const runs = runsOf(convo);
  const kept: ConvoTurn[][] = [];
  let chars = 0, turns = 0, i = runs.length;
  while (i > 0) {
    const run = condense(runs[i - 1], i === runs.length);
    if (kept.length && (chars + sizeOf(run) > MAX_CARRIED_CHARS || turns + run.length > MAX_CARRIED_TURNS - 2)) break;
    kept.unshift(run); chars += sizeOf(run); turns += run.length; i--;
  }
  const dropped = runs.slice(0, i).flat();
  return [...(i > 0 ? standIn(dropped, gateOf(dropped).sawPrivate) : []), ...kept.flat()];
}

/** The person's next message, as the turn that the model and the gate read. */
export const nextTurn = (carried: ReadonlyArray<ConvoTurn>, said: string): ConvoTurn => ({ role: "user", content: carried.length ? FOLLOW_UP + said : said });

/** A conversation after a run, however it ended: closed with an answer, so the next message follows one. */
export function closed(convo: ReadonlyArray<ConvoTurn>, ending: string): ConvoTurn[] {
  const last = convo.at(-1);
  if (!last) return [];
  const step = last.role === "assistant" ? parseAgentReply(last.content) : null;
  if (step?.kind === "final") return [...convo];
  return [
    ...convo,
    ...(last.role === "assistant" ? [{ role: "user" as const, content: "That call did not finish." }] : []),
    { role: "assistant", content: JSON.stringify({ final: `(This run ended early: ${ending})` }) },
  ];
}

/** The conversation without its last run, for asking the same thing again. */
export function withoutLastRun(thread: ReadonlyArray<ConvoTurn>): ConvoTurn[] {
  const runs = runsOf(thread), lead = standsFor(runs[0]?.[0]) && runs.length > 1 ? runs[0] : [];
  // What it read goes with it. What it wrote may be in a file by now, and stays the agent's own.
  const first = standIn([...lead, ...(runs.at(-1) ?? [])], gateOf(lead).sawPrivate), rest = runs.slice(lead.length ? 1 : 0, -1).flat();
  // The first message has no mark of its own. Behind another turn it needs one to still be the person's.
  return first.length && rest[0] && !rest[0].content.startsWith(FOLLOW_UP) ? [...first, { role: "user", content: FOLLOW_UP + rest[0].content }, ...rest.slice(1)] : [...first, ...rest];
}

/** How many of the person's messages a thread remembers. */
export const remembered = (thread: ReadonlyArray<ConvoTurn>): number => runsOf(thread).filter((r) => !standsFor(r[0])).length;

/** A saved thread, or nothing: it comes from storage. */
export function parseThread(v: unknown): ConvoTurn[] {
  if (!Array.isArray(v) || v.length > 200) return [];
  const out: ConvoTurn[] = [];
  for (const t of v) {
    const { role, content } = (t ?? {}) as Partial<ConvoTurn>;
    if ((role !== "user" && role !== "assistant") || typeof content !== "string") return [];
    out.push({ role, content: content.slice(0, 60_000) });
  }
  return out[0]?.role === "user" && out.at(-1)?.role === "assistant" ? out : [];
}
