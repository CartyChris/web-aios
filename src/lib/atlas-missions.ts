/* Atlas missions: a list of investigations, each with its question, sources, claims and brief.

   Atlas used to keep one draft, copied into each window and saved whole, so two windows or two tabs
   wrote over each other. Now a window names the mission it shows and changes only that one's fields.

   What comes out of storage is untrusted and is read field by field. A mission is never dropped to
   make room: at the limit the person is asked to delete one.

   PURE: ids and times are passed in. */

export interface Source {
  id: string;
  url: string;
  title: string;
  text: string;
  host: string;
  fetchedAt: number;
  trust: "high" | "medium" | "low" | "unknown";
  /** Characters fetched, which can be more than are stored in `text`. */
  bytes: number;
  error?: string;
}

export interface Claim {
  id: string;
  text: string;
  sourceIds: string[];
  confidence: "corroborated" | "single-source" | "uncorroborated" | "contested";
}

export interface Mission {
  id: string;
  /** What the person called it. Empty: it goes by its question. */
  name: string;
  question: string;
  sources: Source[];
  claims: Claim[];
  brief: string;
  createdAt: number;
  updatedAt: number;
}

export const MAX_MISSIONS = 40;
export const MAX_SOURCES = 100;
const MAX_CLAIMS = 200;
const MAX_QUESTION = 4000;
const MAX_BRIEF = 60_000;
export const STORED_SOURCE_CHARS = 20_000;
/** Source text kept over all missions. Past it, the least recently changed missions keep the start of each source. */
export const STORED_TEXT_TOTAL = 1_500_000;
export const TRIMMED_SOURCE_CHARS = 1000;
/** The one draft of earlier versions. The same id in every tab, so that two tabs bring in one mission. */
export const FIRST_MISSION = "mission_first";

/* ── reading ─────────────────────────────────────────────────────────────── */

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");
const time = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isRecord) : []);
const oneOf = <T extends string>(v: unknown, all: readonly T[], or: T): T => (all.includes(v as T) ? (v as T) : or);

/** One past the highest number any source has or had: a claim or the brief may still name one that was removed,
 *  and a new source must not take over its citations. */
export function nextSourceId(m: Pick<Mission, "sources" | "claims" | "brief">): string {
  const used = [...m.sources.map((s) => s.id), ...m.claims.flatMap((c) => c.sourceIds), ...(m.brief.match(/\bS\d{1,6}\b/g) ?? [])];
  return `S${Math.max(0, ...used.map((id) => Number(/^S(\d{1,6})$/.exec(id)?.[1] ?? 0))) + 1}`;
}

function readMission(raw: Record<string, unknown>, id: string): Mission {
  const claims: Claim[] = [], claimIds = new Set<string>();
  for (const c of list(raw.claims).slice(0, MAX_CLAIMS)) {
    const cid = str(c.id, 60), text = str(c.text, 2000);
    if (!cid || !text || claimIds.has(cid)) continue;
    claimIds.add(cid);
    claims.push({
      id: cid, text,
      sourceIds: [...new Set((Array.isArray(c.sourceIds) ? c.sourceIds : []).filter((x): x is string => typeof x === "string"))].slice(0, MAX_SOURCES),
      confidence: oneOf(c.confidence, ["corroborated", "single-source", "uncorroborated", "contested"], "uncorroborated"),
    });
  }
  const brief = str(raw.brief, MAX_BRIEF), sources: Source[] = [], ids = new Set(list(raw.sources).map((s) => s.id));
  const seen = new Set<string>();
  for (const s of list(raw.sources).slice(0, MAX_SOURCES)) {
    const url = str(s.url, 4000);
    if (!url) continue;
    let sid = str(s.id, 60);
    // Earlier versions could give two sources one id. The second gets its own.
    if (!sid || seen.has(sid)) sid = nextSourceId({ sources: [...ids, ...seen].map((x) => ({ id: String(x) }) as Source), claims, brief });
    seen.add(sid);
    const text = str(s.text, 5_000_000);
    sources.push({
      id: sid, url, text, title: str(s.title, 500) || url, host: str(s.host, 300), fetchedAt: time(s.fetchedAt),
      trust: oneOf(s.trust, ["high", "medium", "low", "unknown"], "unknown"), bytes: Math.max(text.length, time(s.bytes)),
      ...(typeof s.error === "string" && s.error ? { error: s.error.slice(0, 500) } : {}),
    });
  }
  return { id, name: str(raw.name, 200), question: str(raw.question, MAX_QUESTION), sources, claims, brief, createdAt: time(raw.createdAt), updatedAt: time(raw.updatedAt) };
}

/** The saved `missions` field, whatever is in it. */
export function readMissions(raw: unknown): Mission[] {
  const out: Mission[] = [], ids = new Set<string>();
  for (const m of list(raw)) {
    const id = str(m.id, 60);
    if (!id || ids.has(id) || out.length >= MAX_MISSIONS) continue;
    ids.add(id);
    out.push(readMission(m, id));
  }
  return out;
}

/** The draft an earlier version left under its own key, as the first mission. */
export function missionsFromDraft(stored: string | null): Mission[] {
  let state: unknown;
  try { state = (JSON.parse(stored ?? "null") as { state?: unknown } | null)?.state; } catch { return []; }
  if (!isRecord(state)) return [];
  const at = time(state.savedAt), m = readMission({ ...state, name: "", createdAt: at, updatedAt: at }, FIRST_MISSION);
  return isBlank(m) ? [] : [m];
}

/** What goes to storage. A mission with nothing long in it stays the same object. */
export function storedMissions(missions: Mission[]): Mission[] {
  let left = STORED_TEXT_TOTAL;
  const out = new Map<string, Mission>();
  for (const m of [...missions].sort((a, b) => b.updatedAt - a.updatedAt)) {
    const full = m.sources.reduce((n, s) => n + Math.min(s.text.length, STORED_SOURCE_CHARS), 0);
    const max = full <= left ? STORED_SOURCE_CHARS : TRIMMED_SOURCE_CHARS;
    left -= Math.min(left, full <= left ? full : 0);
    out.set(m.id, m.sources.some((s) => s.text.length > max) ? { ...m, sources: m.sources.map((s) => (s.text.length > max ? { ...s, text: s.text.slice(0, max) } : s)) } : m);
  }
  return missions.map((m) => out.get(m.id) ?? m);
}

/* ── the list ────────────────────────────────────────────────────────────── */

export const blankMission = (id: string, now: number): Mission => ({ id, name: "", question: "", sources: [], claims: [], brief: "", createdAt: now, updatedAt: now });
export const isBlank = (m: Mission): boolean => !m.name && !m.question.trim() && !m.sources.length && !m.claims.length && !m.brief;

export function missionTitle(m: Pick<Mission, "name" | "question">): string {
  const t = (m.name.trim() || m.question).replace(/\s+/g, " ").trim();
  return t.length > 80 ? `${t.slice(0, 79).trimEnd()}…` : t || "Untitled mission";
}

export type MissionFields = Partial<Omit<Mission, "id" | "createdAt" | "updatedAt">>;

/** Change one mission and leave every other the same object. A mission that is gone stays gone: a fetch or a
 *  model reply that lands after a delete must not bring it back. */
export function editMission(all: Mission[], id: string, now: number, change: (m: Mission) => MissionFields): Mission[] {
  return all.map((m) => (m.id === id ? { ...m, ...change(m), updatedAt: now } : m));
}

/** Make sure `id` is in the list, for the first change to a new one. The same list when it is, or when full. */
export function ensureMission(all: Mission[], id: string, now: number): Mission[] {
  return all.length >= MAX_MISSIONS || all.some((m) => m.id === id) ? all : [blankMission(id, now), ...all];
}

/** Put a mission back where it was, or in as a copy. If its id was taken meanwhile it goes in under `freeId`. */
export function insertMission(all: Mission[], m: Mission, at: number, freeId: string): { missions: Mission[]; id: string } | null {
  if (all.length >= MAX_MISSIONS) return null;
  const id = all.some((x) => x.id === m.id) ? freeId : m.id;
  return { missions: [...all.slice(0, Math.max(0, at)), { ...m, id }, ...all.slice(Math.max(0, at))], id };
}

export function copyOf(m: Mission, id: string, now: number): Mission {
  return { ...m, id, name: `Copy of ${missionTitle(m)}`.slice(0, 200), createdAt: now, updatedAt: now };
}

/** What a new window opens on: the mission changed last that no other window shows. */
export function missionToOpen(all: Mission[], shown: string[]): string | null {
  return [...all].sort((a, b) => b.updatedAt - a.updatedAt).find((m) => !shown.includes(m.id))?.id ?? null;
}

/* ── claims ──────────────────────────────────────────────────────────────── */

/** Cheap contradiction test: same subject words, one negated. Deliberately
 *  conservative — a false "contested" flag is worse than a missed one, because
 *  it sends the reader chasing a disagreement that is not there. */
function contradicts(a: string, b: string): boolean {
  const neg = /\b(not|no|never|cannot|isn't|doesn't|didn't|won't|false|declined|decreased|fell)\b/i;
  if (neg.test(a) === neg.test(b)) return false;
  const words = (s: string) => new Set(s.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((w) => w.length > 4));
  const wa = words(a), wb = words(b);
  if (wa.size < 3 || wb.size < 3) return false;
  return [...wa].filter((w) => wb.has(w)).length / Math.min(wa.size, wb.size) > 0.6;
}

/** Claims from a model's array. Confidence counts different sources: one named twice is still one. */
export function claimsFrom(parsed: Array<{ text?: unknown; sources?: unknown }>, usable: string[], makeId: () => string): Claim[] {
  const out = parsed.filter(isRecord).slice(0, MAX_CLAIMS).map((c): Claim => {
    const sourceIds = [...new Set((Array.isArray(c.sources) ? c.sources : []).filter((x): x is string => typeof x === "string" && usable.includes(x)))];
    return { id: makeId(), text: String(c.text ?? "").trim(), sourceIds, confidence: sourceIds.length >= 2 ? "corroborated" : sourceIds.length === 1 ? "single-source" : "uncorroborated" };
  }).filter((c) => c.text);
  // A claim that another claim directly negates is marked contested rather
  // than left looking as solid as an unchallenged one.
  return out.map((c) => (out.some((o) => o.id !== c.id && contradicts(c.text, o.text)) ? { ...c, confidence: "contested" } : c));
}

/* ── the note ────────────────────────────────────────────────────────────── */

const flat = (s: string) => s.replace(/\s+/g, " ").trim();
const linkText = (s: string) => flat(s).replace(/[[\]\\]/g, "\\$&");
const linkUrl = (u: string) => (/^https?:\/\//i.test(u) ? u.replace(/\(/g, "%28").replace(/\)/g, "%29").replace(/</g, "%3C").replace(/>/g, "%3E").replace(/\s/g, "%20") : "");

/** The mission as a note to keep: the brief, the claims, and sources numbered in the order they are first cited. */
export function missionNote(m: Mission, now: number): string {
  const order: string[] = [];
  const cite = (id: string): string => {
    if (!m.sources.some((s) => s.id === id)) return "[source removed]";
    if (!order.includes(id)) order.push(id);
    return `[${order.indexOf(id) + 1}]`;
  };
  // [S1], (S2) and [S1, S3], which is how models write them.
  const brief = m.brief.trim().replace(/[[(]\s*(S\d{1,6}(?:\s*[,;]\s*S\d{1,6})*)\s*[\])]/g, (_all, ids: string) => ids.split(/[,;]/).map((x) => cite(x.trim())).join(""));
  const claims = m.claims.map((c) => `- ${flat(c.text)} ${c.sourceIds.length ? c.sourceIds.map(cite).join("") : "(no source)"} _${c.confidence}_`);
  const row = (s: Source): string => {
    const url = linkUrl(s.url), when = s.fetchedAt ? `, read ${new Date(s.fetchedAt).toISOString().slice(0, 10)}` : "";
    return `${url ? `[${linkText(s.title)}](${url})` : linkText(s.title)} (${flat(s.host) || "unknown site"}${when})${s.error ? " _(could not be read)_" : ""}`;
  };
  const cited = order.map((id) => m.sources.find((s) => s.id === id)!), rest = m.sources.filter((s) => !order.includes(s.id));
  const title = missionTitle(m), question = flat(m.question);
  return [
    `# ${title}`, "",
    ...(question && question !== title ? [`Question: ${question}`, ""] : []),
    ...(brief ? [brief, ""] : []),
    ...(claims.length ? ["## Claims", "", ...claims, ""] : []),
    ...(cited.length ? ["## Sources", "", ...cited.map((s, i) => `${i + 1}. ${row(s)}`), ""] : []),
    ...(rest.length ? ["## Read but not cited", "", ...rest.map((s) => `- ${row(s)}`), ""] : []),
    `Exported from Atlas on ${new Date(now).toISOString().slice(0, 10)}.`, "",
  ].join("\n");
}
