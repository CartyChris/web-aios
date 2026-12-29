/* What never goes into a backup.

   Two halves. NEVER lists the saved stores that stay behind, each with the reason. The sweep
   goes through everything that does go in and takes out what could sign someone in: values
   under a name that means a secret, and values shaped like a key wherever they turn up. The
   catalogue in backup.ts removes the places known to hold keys first; this catches the rest,
   such as a key a framed app keeps in its own settings or one pasted into a note.

   Ordinary text has to survive: a note called "Keyboard" or a number called maxTokens is not
   a secret. A file is only ever changed where the key itself stands.

   PURE. */

import { scrubSecrets } from "./operator";

/** Saved stores that are in no backup, and why. tests/backup-v2.test.mjs fails for a store in neither list. */
export const NEVER: Record<string, string> = {
  "webaios.bridge.v1": "it holds the pairing token of one computer",
  "webaios.operatorlink.v1": "letting agents on a computer use this desktop is turned on by hand, in each browser",
  "webaios.aioschat.run.v1": "it is the checkpoint of a running agent",
  "webaios.bridgesync.v1": "it records what this browser and one computer last agreed on",
  "webaios.gguf.v1": "settings that suit a model on one device can be too much for another",
  "webaios.modelcatalog.v1": "model lists are fetched again",
  "webaios.loop.run.v1": "it is the checkpoint of an Agent Loop run, which only the browser that ran it can carry on",
  "webaios.loop.beat.v1": "it says which open tab is running the Agent Loop",
  "webaios.mediajobs.v1": "it lists paid videos still being made, which only the key that ordered them can fetch",
  "webaios.browsertabs.v1": "open browser tabs belong to the windows they are in, on this device",
  "webaios.calendar.seen": "it records when this browser last rang what was due",
  "webaios.fitnotice.v1": "it only remembers a notice this device has shown",
};
/** The same for databases. */
export const NEVER_DATABASES: Record<string, string> = {
  "webaios-rewind": "Rewind snapshots are copies of what the backup already holds, and they contain the keys",
  "webaios-repos": "projects opened from GitHub can be fetched again, and what was changed in one is downloaded as a patch",
};

export interface Sweep {
  /** The real keys in use, so a copy of one is found whatever it looks like. */
  known: string[];
  /** How many values were taken out or changed. */
  count: number;
}
export const newSweep = (known: string[] = []): Sweep => ({ known: known.filter((k) => k.length >= 12), count: 0 });

const GONE = "(secret)";
const BEARER = /\b(Bearer\s+)(?=[A-Za-z0-9._~+/=-]*\d)[A-Za-z0-9._~+/=-]{16,}/gi;
/** A line of an .env file or a shell. */
const ENV = /^(\s*(?:export\s+|set\s+)?(?:[A-Z0-9_]*_)?(?:API_?KEY|SECRET(?:_KEY)?|ACCESS_KEY|PRIVATE_KEY|TOKEN|PASSWORD|PASSWD)\s*=\s*["']?)(?!\d+\b)([A-Za-z0-9_.+/=~!@%^&*-]{6,})/gm;
/** apiKey: "…" in code or JSON, only where the value is one unbroken run with letters and digits. */
const ASSIGNED = /((?:(?:api|access|secret|private|auth|client|service)[_-]?key|token|secret|password|passwd|passphrase|authorization|cookie)\\?["']?\s*[:=]\s*\\?["'])(?=[\w.+/=~-]*\d)(?=[\w.+/=~-]*[A-Za-z])[\w.+/=~-]{16,}(?=\\?["'])/gi;
const IN_URL = /([?&](?:api[_-]?key|access[_-]?token|auth[_-]?token|token|secret|client[_-]?secret|password)=)(?!DEMO_KEY)[A-Za-z0-9_.%~+/-]{8,}/gi;
const URL_LOGIN = /\b(https?:\/\/)[^\s/@:"'<>]+:[^\s/@"'<>$]+@/gi;

export function sweepText(text: string, sweep: Sweep): string {
  // A picture or a sound: nothing to read, and a run of letters in it can look like anything.
  if (text.length < 8 || text.startsWith("data:")) return text;
  const out = scrubSecrets(text, sweep.known)
    .replace(BEARER, `$1${GONE}`)
    .replace(ENV, `$1${GONE}`)
    .replace(ASSIGNED, `$1${GONE}`)
    .replace(IN_URL, `$1${GONE}`)
    .replace(URL_LOGIN, "$1");
  if (out !== text) sweep.count++;
  return out;
}

/* ── names ───────────────────────────────────────────────────────────────── */

/** "all": whatever is in there goes. "opaque": text that could be a key goes. */
export type Verdict = "all" | "opaque" | null;
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

const HARD = /^(secrets?|passwords?|passwd|pwd|passphrases?|passcode|authorization|cookies?|credentials?|bearer|jwt|tokens?)$/;
const JOINED = /(api|access|secret|private|auth|client|encryption|signing|service|bearer|session|refresh|pairing|bridge|openai|anthropic|claude|gemini|google|groq|xai|grok|openrouter|mistral|deepseek|together|cohere|perplexity|fireworks|huggingface|steel|tavily|brave|elevenlabs|deepgram|replicate|stability|fal|azure|aws|github|gitlab|notion|linear|slack|stripe|vercel|supabase|typesafe)(key|token|secret)s?$/;
const LOGIN = ["user", "username", "login", "email", "url", "host"];
const SERVER = ["base", "baseUrl", "apiBase", "endpoint", "model"];
/** One unbroken run of key characters, with a digit and a letter. */
const opaque = (v: string, min: number) => v.length >= min && /^[\w.~+/=:-]+$/.test(v) && /\d/.test(v) && /[A-Za-z]/.test(v);
const text = (v: unknown) => typeof v === "string" && v !== "";

export function nameVerdict(name: string, value: unknown, siblings: Obj): Verdict {
  // A path or a title used as a key of a record, not the name of a field.
  if (name.length > 48 || /[/.\s]/.test(name)) return null;
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const last = words.at(-1) ?? "", joined = words.join("");
  const nested = typeof value === "object" && value !== null;
  if (HARD.test(last) || /password|passphrase/.test(joined) || JOINED.test(joined)) return nested && /(token|key)s?$/.test(last) ? "opaque" : "all";
  if (last === "pass") return LOGIN.some((s) => text(siblings[s])) ? "all" : null;
  if (last === "keys" && isObj(value)) return "opaque";
  if (typeof value !== "string" || !/^(keys?|auth)$/.test(last)) return null;
  if (words.length === 1 && SERVER.some((s) => text(siblings[s]))) return "all";
  return opaque(value, 20) ? "all" : null;
}

/** Fields that hold a document or a program: read as text, never taken apart and rebuilt. */
const DOCUMENT = /^(content|html|text|code|sent|answer|brief)$/;

function walk(v: unknown, verdict: Verdict, name: string, sweep: Sweep, depth: number): unknown {
  if (typeof v === "string") {
    if (v && (verdict === "all" || (verdict === "opaque" && opaque(v, 8)))) { sweep.count++; return ""; }
    // Framed apps save their settings as JSON inside a string.
    if (depth < 200 && /^\s*[[{]/.test(v) && !DOCUMENT.test(name)) {
      let inner: unknown;
      try { inner = JSON.parse(v); } catch { return sweepText(v, sweep); }
      const before = sweep.count, clean = walk(inner, null, "", sweep, depth + 50);
      return sweep.count > before ? JSON.stringify(clean) : v;
    }
    return sweepText(v, sweep);
  }
  if (typeof v === "number") {
    if (verdict !== "all" || !/pass|secret|pwd/i.test(name)) return v;
    sweep.count++;
    return 0;
  }
  if (Array.isArray(v)) return v.map((x) => walk(x, verdict, name, sweep, depth + 1));
  // Bytes, files and dates are not taken apart.
  if (!isObj(v) || (Object.getPrototypeOf(v) !== Object.prototype && Object.getPrototypeOf(v) !== null)) return v;
  const out: Obj = {};
  for (const [k, x] of Object.entries(v)) {
    if (k === "__proto__") continue;
    out[k] = walk(x, verdict ?? nameVerdict(k, x, v), k, sweep, depth + 1);
  }
  return out;
}

/** A copy of plain data with every secret blanked. */
export const sweepValue = <T>(v: T, sweep: Sweep): T => walk(v, null, "", sweep, 0) as T;

/* ── keys that are already here stay ─────────────────────────────────────── */

function origins(v: unknown, into: Set<string>): Set<string> {
  if (typeof v === "string") { const m = /^\s*(https?:\/\/[^/?#\s]+)/i.exec(v); if (m) into.add(m[1].toLowerCase()); }
  else if (typeof v === "object" && v !== null) Object.values(v).forEach((x) => origins(x, into));
  return into;
}
function fill(next: unknown, now: unknown, verdict: Verdict): unknown {
  if (verdict && next === "" && typeof now === "string") return now;
  if (Array.isArray(next) && Array.isArray(now)) {
    return next.map((x) => { const same = isObj(x) && typeof x.id === "string" ? now.find((y) => isObj(y) && y.id === x.id) : undefined; return same ? fill(x, same, verdict) : x; });
  }
  if (!isObj(next) || !isObj(now)) return next;
  return Object.fromEntries(Object.entries(next).map(([k, x]) => [k, Object.hasOwn(now, k) ? fill(x, now[k], verdict ?? nameVerdict(k, now[k], now)) : x]));
}
/** Put this browser's own secrets back into the blanks of a restored value. Not when the restored
 *  value names a server this one does not: a backup must not be able to send a key elsewhere. */
export function keepSecrets(next: unknown, now: unknown): unknown {
  if (typeof next === "string" && typeof now === "string") {
    if (!/^\s*[[{]/.test(next)) return next;
    try { const a: unknown = JSON.parse(next), b = keepSecrets(a, JSON.parse(now)); return b === a ? next : JSON.stringify(b); } catch { return next; }
  }
  const known = origins(now, new Set());
  if ([...origins(next, new Set())].some((o) => !known.has(o))) return next;
  return fill(next, now, null);
}
