/* ────────────────────────────────────────────────────────────────────────────
   A full backup: what is in it, and reading one back.

   Fixing the bottom band on an iPhone means removing the installed app and
   adding it again, and an installed iOS web app keeps its own storage, so the
   backup is how everything in it comes across. CATALOGUE therefore names every
   saved store of the app; one that must stay behind is in backup-secrets.ts
   with the reason, and a test reads the source tree for any store in neither.

   A backup file is untrusted input: it is checked here before anything is
   written. Keys and tokens never go in, are taken out again on the way back,
   and the ones already in this browser stay.

   PURE.
   ──────────────────────────────────────────────────────────────────────────── */

import { MAX_DRAWINGS } from "./paint-doc";
import { missionsFromDraft } from "./atlas-missions";
import { keepSecrets, newSweep, sweepValue, type Sweep } from "./backup-secrets";

type Obj = Record<string, unknown>;

/* ── what is saved, and what a person calls it ───────────────────────────── */

export interface StoreEntry {
  key: string;
  part: string;
  /** The list or record in the state that is counted (a path), and its unit. */
  count?: [field: string, one: string, many: string];
  /** Fields that must be lists of objects, or records: a wrong one is left out on restore. */
  lists?: string[];
  maps?: string[];
  /** Fields that must be lists of strings. */
  texts?: string[];
  /** Exact places that hold a secret. "*" is any list item or field. */
  secrets?: string[];
  /** Saved as it is, not in the { state, version } wrapper the stores use. */
  raw?: true;
}

/** In the order they are shown. */
export const PARTS: ReadonlyArray<{ id: string; label: string }> = [
  { id: "files", label: "Notes and files" },
  { id: "chats", label: "Chats" },
  { id: "tasks", label: "Tasks" },
  { id: "calendar", label: "Calendar, alarms and timers" },
  { id: "memories", label: "Memories" },
  { id: "studio", label: "Apps you built" },
  { id: "widgets", label: "Widgets you built" },
  { id: "frames", label: "Claude Drive and other framed apps" },
  { id: "settings", label: "Settings" },
  { id: "look", label: "Themes, scenes and pinned panels" },
  { id: "windows", label: "Open windows" },
  { id: "browser", label: "Bookmarks and browsing history" },
  { id: "research", label: "Atlas and Signals" },
  { id: "agents", label: "Automations, agent plans, runs and triggers" },
  { id: "servers", label: "Tool servers (MCP)" },
  { id: "paint", label: "Paint pictures in progress" },
  { id: "making", label: "3D assets, beats and media decks" },
  { id: "games", label: "Games and scores" },
  { id: "pets", label: "Pets" },
  { id: "focus", label: "Focus sessions" },
  { id: "suggest", label: "Suggestions and activity" },
  { id: "small", label: "Small app settings and histories" },
];

const ATLAS_DRAFT = "webaios.atlas.v1", ATLAS_MISSIONS = "webaios.atlas.missions.v1", FORGE = "webaios.forge.scene.v1";

export const CATALOGUE: readonly StoreEntry[] = [
  { key: "webaios.vfs.v1", part: "files", count: ["nodes", "note or file", "notes and files"], maps: ["nodes"] },
  { key: "webaios.chat.v1", part: "chats", count: ["threads", "chat", "chats"], lists: ["threads", "personas"] },
  { key: "webaios.aioschat.v1", part: "chats", count: ["msgs", "assistant message", "assistant messages"], lists: ["msgs"] },
  { key: "webaios.tasks.v1", part: "tasks", count: ["tasks", "task", "tasks"], lists: ["tasks", "columns"] },
  { key: "webaios.calendar.v1", part: "calendar", count: ["events", "event", "events"], lists: ["events", "alarms", "timers"] },
  { key: "webaios.vault.v1", part: "memories", count: ["memories", "memory", "memories"], lists: ["memories"] },
  { key: "webaios.studio.v1", part: "studio", count: ["apps", "app", "apps"], lists: ["apps"], maps: ["versions"] },
  { key: "webaios.studio-project.v1", part: "studio", maps: ["project"] },
  { key: "webaios.customwidgets.v1", part: "widgets", count: ["widgets", "widget", "widgets"], lists: ["widgets"] },
  { key: "webaios.settings.v1", part: "settings", lists: ["desktopItems", "widgets"], maps: ["ai", "customVars", "keybinds", "customize", "petPos"], texts: ["dockApps", "topBarItems", "startupApps"], secrets: ["ai.keys"] },
  { key: "webaios.updates.v1", part: "settings", count: ["versions", "system update", "system updates"], lists: ["versions"] },
  { key: "webaios.aispend.v1", part: "settings" },
  { key: "webaios.customthemes.v1", part: "look", count: ["themes", "theme", "themes"], lists: ["themes"] },
  { key: "webaios.scenes.v1", part: "look", count: ["scenes", "scene", "scenes"], lists: ["scenes"] },
  { key: "webaios.deskpins.v1", part: "look", count: ["pins", "pinned panel", "pinned panels"], lists: ["pins"] },
  { key: "webaios.wm.v1", part: "windows", count: ["windows", "window", "windows"], lists: ["windows"] },
  { key: "webaios.browser.v1", part: "browser", count: ["bookmarks", "bookmark", "bookmarks"], lists: ["bookmarks", "history"], maps: ["hostModes"] },
  { key: ATLAS_MISSIONS, part: "research", count: ["missions", "mission", "missions"], lists: ["missions"] },
  // What the version with a single draft saved.
  { key: ATLAS_DRAFT, part: "research", count: ["sources", "source", "sources"], lists: ["sources", "claims"] },
  { key: "webaios.intel.v1", part: "research", count: ["signals", "signal", "signals"], lists: ["signals", "feeds", "watches"] },
  { key: "webaios.deepwork.v1", part: "agents", count: ["plans", "plan", "plans"], lists: ["plans"] },
  { key: "webaios.harness.v1", part: "agents", count: ["runs", "run", "runs"], lists: ["runs", "dods", "tasks"] },
  { key: "webaios.triggers.v1", part: "agents", count: ["triggers", "automation or trigger", "automations and triggers"], lists: ["triggers", "attempts"] },
  { key: "webaios.swarmhistory.v1", part: "agents", count: ["past", "swarm result", "swarm results"], lists: ["past"] },
  { key: "webaios.mcp.v1", part: "servers", count: ["servers", "server", "servers"], lists: ["servers"], secrets: ["servers.*.token", "servers.*.headers"] },
  { key: "webaios.assets.v1", part: "making", count: ["assets", "asset", "assets"], lists: ["assets"] },
  { key: FORGE, part: "making", count: ["scene.entities", "3D object", "3D objects"], maps: ["scene"] },
  { key: "webaios.beats.v1", part: "making", count: ["saved", "beat", "beats"], lists: ["saved"], maps: ["now"] },
  { key: "webaios.mediadeck.v1", part: "making", count: ["decks", "deck", "decks"], lists: ["decks", "tracks"] },
  { key: "webaios.arcade.v1", part: "games", maps: ["best", "tables"] },
  { key: "webaios.chess.v1", part: "games" },
  { key: "webaios.solitaire.v1", part: "games", maps: ["table"] },
  { key: "webaios.sudoku.v1", part: "games" },
  { key: "webaios.words.v1", part: "games", maps: ["round", "daily"] },
  { key: "webaios.eggs.v1", part: "games", texts: ["found"] },
  { key: "webaios.petlife.v1", part: "pets", maps: ["lives"] },
  { key: "webaios.custompets.v1", part: "pets", count: ["pets", "pet", "pets"], lists: ["pets"] },
  { key: "webaios.focus.v1", part: "focus", count: ["log", "session", "sessions"], lists: ["log"] },
  { key: "webaios.foryou.v1", part: "suggest", maps: ["feedback"], texts: ["done"] },
  { key: "webaios.activity.v1", part: "suggest", count: ["log", "entry", "entries"], lists: ["log"] },
  { key: "webaios.weather.v1", part: "small", lists: ["places"] },
  { key: "webaios.loop.v1", part: "small" },
  { key: "webaios.console.v1", part: "small" },
  { key: "webaios.find.recent.v1", part: "small", texts: ["items"] },
  { key: "webaios.calc.history.v1", part: "small", lists: ["items"] },
  { key: "webaios.terminal.history.v1", part: "small", texts: ["items"] },
  { key: "webaios.media.resume.v1", part: "small", raw: true },
];
const ENTRIES = new Map(CATALOGUE.map((e) => [e.key, e]));
/** The database that holds what framed apps save. */
export const FRAMES_DB = "webaios-frames";
export const FRAMES_CAP = 50 * 1024 * 1024;
/** The database of Paint's pictures in progress (apps/_paintStore.ts). */
export const PAINT_DB = "webaios-paint", PAINT_STORE = "drawings";
export const PAINT_CAP = 40 * 1024 * 1024;
const VFS = "webaios.vfs.v1", SETTINGS = "webaios.settings.v1";

export type BackupRead =
  | { ok: true; settings: string | null; vfs: string | null; files: number; at: number | null }
  | { ok: false; error: string };

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** The most a backup may be: the documents of framed apps and the pictures up to their caps, and
 *  ~5 MB of local storage written out. Anything bigger is not one of ours. */
export const MAX_BACKUP_BYTES = FRAMES_CAP + PAINT_CAP + 14 * 1024 * 1024;

/** The first format: the settings profile and the files. */
export function readBackup(text: string): BackupRead {
  if (text.length > MAX_BACKUP_BYTES) return { ok: false, error: "That file is too big to be a Web-AIOS backup." };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: "That file is not a Web-AIOS backup (it is not JSON)." };
  }
  if (!isObj(parsed) || parsed.__webaios_backup !== 1) {
    return { ok: false, error: "That file is not a Web-AIOS backup. Use the file from Download full backup." };
  }
  const settings = isObj(parsed.settings) ? JSON.stringify(parsed.settings) : null;
  const nodes = isObj(parsed.vfs) && isObj(parsed.vfs.nodes) ? parsed.vfs.nodes : null;
  const files = nodes ? Object.values(nodes).filter((n) => isObj(n) && "content" in n).length : 0;
  if (!settings && !nodes) return { ok: false, error: "The backup has no settings and no files in it." };
  return {
    ok: true,
    settings,
    vfs: nodes ? JSON.stringify({ __webaios_vfs: 1, nodes }) : null,
    files,
    at: typeof parsed.at === "number" && Number.isFinite(parsed.at) ? parsed.at : null,
  };
}

/* ── the documents of framed apps ────────────────────────────────────────── */

/** One saved value of a framed app: its place, [app, area, name], and the value with bytes as text. */
export interface FrameRow { k: [string, string, string]; v: unknown }

const BIN = "$bin", DATE = "$date";
function toBase64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}
const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Text files are read for keys like any other text; other bytes are left as they are. */
function sweepBytes(b: Uint8Array, type: string, sweep: Sweep): Uint8Array {
  if (!/^text\/|json|xml|javascript/.test(type) || b.length > 5_000_000) return b;
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(b); } catch { return b; }
  const clean = sweepValue({ content: text }, sweep).content;
  return clean === text ? b : new TextEncoder().encode(clean);
}

/** Swept and turned into plain JSON. Throws on something JSON cannot carry. */
export async function packValue(v: unknown, sweep: Sweep, type = ""): Promise<unknown> {
  if (v === null || typeof v === "string" || typeof v === "boolean" || typeof v === "number") return v;
  if (v instanceof Date) return { [DATE]: v.getTime() };
  if (v instanceof Blob) return { [BIN]: toBase64(sweepBytes(new Uint8Array(await v.arrayBuffer()), v.type, sweep)), as: "blob", type: v.type };
  if (v instanceof ArrayBuffer) return { [BIN]: toBase64(sweepBytes(new Uint8Array(v), type, sweep)), as: "buffer" };
  if (v instanceof Uint8Array) return { [BIN]: toBase64(sweepBytes(v, type, sweep)), as: "bytes" };
  if (Array.isArray(v)) { const out: unknown[] = []; for (const x of v) out.push(await packValue(x, sweep)); return out; }
  if (typeof v !== "object" || (Object.getPrototypeOf(v) !== Object.prototype && Object.getPrototypeOf(v) !== null)) throw new Error("This value cannot be put in a backup.");
  const out: Obj = {}, o = v as Obj;
  // Claude Drive keeps a file as { buf, btype, mime }.
  const kind = [o.btype, o.mime, o.type].find((t): t is string => typeof t === "string" && t !== "") ?? "";
  for (const [k, x] of Object.entries(o)) if (x !== undefined && k !== "__proto__") out[k] = await packValue(x, sweep, kind);
  return out;
}
export async function packRow(k: [string, string, string], v: unknown, sweep: Sweep): Promise<FrameRow> {
  // Under its own name, so a setting saved as "apiKey" is known for what it is.
  return { k, v: await packValue(sweepValue({ [k[2]]: v }, sweep)[k[2]], sweep) };
}
export function unpackValue(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(unpackValue);
  if (!isObj(v)) return v;
  if (typeof v[DATE] === "number") return new Date(v[DATE]);
  if (typeof v[BIN] === "string") {
    const b = fromBase64(v[BIN]);
    return v.as === "blob" ? new Blob([b], { type: typeof v.type === "string" ? v.type : "" }) : v.as === "bytes" ? b : b.buffer;
  }
  return Object.fromEntries(Object.entries(v).filter(([k]) => k !== "__proto__").map(([k, x]) => [k, unpackValue(x)]));
}
/** About how long a value is once written out. */
export function roughSize(v: unknown): number {
  if (typeof v === "string") return v.length + 2;
  if (v instanceof Blob) return Math.ceil(v.size / 3) * 4 + 60;
  if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) return Math.ceil(v.byteLength / 3) * 4 + 40;
  if (Array.isArray(v)) return v.reduce((a: number, x) => a + roughSize(x) + 1, 2);
  if (typeof v === "object" && v !== null) return Object.entries(v).reduce((a, [k, x]) => a + k.length + 4 + roughSize(x), 2);
  return 8;
}
/** Smallest first, so one long video does not push out a hundred documents. */
export function chooseRows<R extends { size: number }>(rows: readonly R[], cap: number): { keep: R[]; left: R[] } {
  const keep: R[] = [], left: R[] = [];
  let used = 0;
  for (const r of [...rows].sort((a, b) => a.size - b.size)) {
    if (used + r.size > cap) left.push(r); else { keep.push(r); used += r.size; }
  }
  return { keep, left };
}

/* ── Paint's pictures ────────────────────────────────────────────────────── */

/** One picture. In a backup file its png is written as text (packValue). */
export interface DrawingRow { id: string; at: number; rev: string; png: unknown }

export async function packDrawing(d: DrawingRow): Promise<DrawingRow> {
  return { id: d.id, at: d.at, rev: d.rev, png: await packValue(d.png, newSweep()) };
}
/** Pixels only: whatever a file says a picture is, it is read as a PNG or not at all. */
export function unpackDrawing(d: DrawingRow): DrawingRow & { png: Blob } {
  return { ...d, png: new Blob([fromBase64((d.png as Obj)[BIN] as string)], { type: "image/png" }) };
}
function readDrawing(x: unknown): DrawingRow | null {
  if (!isObj(x) || typeof x.id !== "string" || !/^[\w-]{1,80}$/.test(x.id) || !isObj(x.png)) return null;
  const b = x.png[BIN];
  // How every PNG begins, in base64.
  if (typeof b !== "string" || !b.startsWith("iVBORw0KGgo") || /[^A-Za-z0-9+/=]/.test(b)) return null;
  return { id: x.id, at: num(x.at) ? x.at : 0, rev: typeof x.rev === "string" ? x.rev.slice(0, 80) : "", png: { [BIN]: b } };
}

/* ── making one ──────────────────────────────────────────────────────────── */

export interface BackupFile {
  format: "web-aios-backup";
  v: 2;
  at: number;
  app: string;
  stores: Obj;
  frames?: FrameRow[];
  paint?: DrawingRow[];
  /** How many saved values of each framed app were too big to go in. */
  left?: Record<string, number>;
}

/** Remove what is at a path; "*" stands for every item or field. */
function blank(v: unknown, path: string[], sweep: Sweep): unknown {
  const [head, ...rest] = path;
  if (Array.isArray(v)) return head === "*" ? v.map((x) => blank(x, rest, sweep)) : v;
  if (!isObj(v)) return v;
  if (rest.length) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, head === "*" || head === k ? blank(x, rest, sweep) : x]));
  const { [head]: gone, ...left } = v;
  if (isObj(gone) ? Object.values(gone).some(Boolean) : gone) sweep.count++;
  return left;
}
function withoutSecrets(entry: StoreEntry, value: unknown, sweep: Sweep): unknown {
  let out = value;
  for (const p of entry.secrets ?? []) out = blank(out, [...(entry.raw ? [] : ["state"]), ...p.split(".")], sweep);
  return sweepValue(out, sweep);
}

/** Forge 3D has its scene at the top, where the version of 2026-12-29 looks for it, and usually in
 *  a wrapper beside that too. The one at the top is the newest; a backup needs it once. */
const shaped = (e: StoreEntry, v: unknown): unknown => {
  if (e.key !== FORGE || !isObj(v) || (isObj(v.state) && !Array.isArray(v.entities))) return v;
  return { state: { scene: Object.fromEntries(Object.entries(v).filter(([k]) => k !== "state" && k !== "version" && k !== "past")) }, version: 0 };
};

/** Every saved store, with its secrets out. `read` gives the parsed value, or undefined when there is none. */
export function collectStores(read: (key: string) => unknown, sweep: Sweep): Obj {
  const stores: Obj = {};
  for (const e of CATALOGUE) {
    const v = shaped(e, read(e.key));
    if (isObj(v)) stores[e.key] = withoutSecrets(e, v, sweep);
  }
  return stores;
}

/* ── reading one ─────────────────────────────────────────────────────────── */

export interface Opened { at: number | null; stores: Record<string, Obj>; frames: FrameRow[]; paint: DrawingRow[]; left: Record<string, number>; /** Stores in the file that could not be read. */ bad: number }
export type OpenedRead = { ok: true; backup: Opened } | { ok: false; error: string };

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const stateOf = (e: StoreEntry, v: Obj): Obj => (e.raw ? v : (v.state as Obj));

function files(nodes: Obj): Obj {
  const out: Obj = {};
  for (const [path, n] of Object.entries(nodes)) {
    if (!/^\/./.test(path) || !isObj(n) || typeof n.content !== "string") continue;
    const at = num(n.updatedAt) ? n.updatedAt : 0;
    out[path] = {
      ...n, path, name: path.split("/").pop() || path, kind: n.kind === "dir" ? "dir" : "file",
      mime: typeof n.mime === "string" ? n.mime : "text/plain", size: num(n.size) ? n.size : n.content.length,
      createdAt: num(n.createdAt) ? n.createdAt : at, updatedAt: at,
    };
  }
  return out;
}

/** A store's saved value with the fields of the wrong kind left out, or null when it is not one. */
function readStore(e: StoreEntry, saved: unknown): Obj | null {
  const v = shaped(e, saved);
  if (!isObj(v) || (!e.raw && !isObj(v.state))) return null;
  const state: Obj = { ...stateOf(e, v) };
  const list = (f: string, ok: (x: unknown) => boolean) => { const x = state[f]; if (Array.isArray(x)) state[f] = x.filter(ok); else delete state[f]; };
  for (const f of e.lists ?? []) list(f, isObj);
  for (const f of e.texts ?? []) list(f, (x) => typeof x === "string");
  for (const f of e.maps ?? []) if (!isObj(state[f])) delete state[f];
  if (e.key === VFS) { if (!isObj(state.nodes)) return null; return { state: { nodes: files(state.nodes) }, version: 0 }; }
  return e.raw ? state : { state, version: num(v.version) ? v.version : 0 };
}

function readRow(r: unknown): FrameRow | null {
  if (!isObj(r) || !Array.isArray(r.k) || r.k.length !== 3 || !r.k.every((x) => typeof x === "string")) return null;
  const [app, area] = r.k as string[];
  if (!/^[\w.-]{1,80}$/.test(app) || !(area === "ls" ? typeof r.v === "string" : area.startsWith("db:"))) return null;
  return { k: r.k as FrameRow["k"], v: r.v };
}

/** Read a backup of either format. Nothing in it is trusted, and a key in it is not brought in. */
export function openBackup(text: string): OpenedRead {
  let p: unknown = null;
  if (text.length <= MAX_BACKUP_BYTES) { try { p = JSON.parse(text); } catch { /* readBackup says so */ } }
  if (isObj(p) && p.format === "web-aios-backup") {
    if (p.v !== 2) return { ok: false, error: "This backup was made by a newer Web-AIOS. Update this one, then restore." };
    return open(p.at, isObj(p.stores) ? p.stores : {}, Array.isArray(p.frames) ? p.frames : [], Array.isArray(p.paint) ? p.paint : [], isObj(p.left) ? p.left : {});
  }
  const old = readBackup(text);
  if (!old.ok) return old;
  const profile = old.settings ? (JSON.parse(old.settings) as Obj) : null;
  const state = profile && (isObj(profile.settings) ? profile.settings : profile);
  return open(old.at, {
    ...(state ? { [SETTINGS]: { state, version: 1 } } : {}),
    ...(old.vfs ? { [VFS]: { state: { nodes: (JSON.parse(old.vfs) as Obj).nodes }, version: 0 } } : {}),
  }, [], [], {});
}
function open(at: unknown, raw: Obj, rows: unknown[], pictures: unknown[], left: Obj): OpenedRead {
  const sweep = newSweep(), stores: Record<string, Obj> = {};
  let bad = 0;
  for (const [key, v] of Object.entries(raw)) {
    const e = ENTRIES.get(key);
    if (!e) continue;
    const ok = readStore(e, v);
    if (ok) stores[key] = withoutSecrets(e, ok, sweep) as Obj; else bad++;
  }
  const frames = rows.map(readRow).filter((r): r is FrameRow => r !== null);
  const paint = [...new Map(pictures.map(readDrawing).filter((d): d is DrawingRow => d !== null).map((d) => [d.id, d])).values()].slice(0, MAX_DRAWINGS);
  if (!Object.keys(stores).length && !frames.length && !paint.length) return { ok: false, error: "There is nothing in this backup that can be restored." };
  return { ok: true, backup: { at: num(at) ? at : null, stores, frames, paint, bad, left: Object.fromEntries(Object.entries(left).filter(([, n]) => num(n) && n > 0)) as Record<string, number> } };
}

/* ── what it holds, in words ─────────────────────────────────────────────── */

export interface PartInfo { id: string; label: string; counts: string[]; size: number }

function countOf(e: StoreEntry, v: Obj): string | null {
  if (!e.count) return null;
  const [field, one, many] = e.count, x = field.split(".").reduce<unknown>((o, k) => (isObj(o) ? o[k] : undefined), stateOf(e, v));
  const all: unknown[] = Array.isArray(x) ? x : isObj(x) ? Object.values(x) : [];
  const n = e.key === VFS ? all.filter((f) => isObj(f) && f.kind !== "dir").length : all.length;
  return n ? `${n} ${n === 1 ? one : many}` : null;
}
/** The parts of a backup, or of this browser, that hold something. */
export function partsOf(stores: Record<string, unknown>, frames?: { rows: number; size: number }, paint?: { rows: number; size: number }): PartInfo[] {
  const value = (e: StoreEntry) => shaped(e, stores[e.key]);
  return PARTS.flatMap(({ id, label }) => {
    if (id === "frames") return frames?.rows ? [{ id, label, counts: [`${frames.rows} saved item${frames.rows === 1 ? "" : "s"}`], size: frames.size }] : [];
    if (id === "paint") return paint?.rows ? [{ id, label, counts: [`${paint.rows} picture${paint.rows === 1 ? "" : "s"}`], size: paint.size }] : [];
    const mine = CATALOGUE.filter((e) => e.part === id && isObj(value(e)) && (e.raw || isObj((value(e) as Obj).state)));
    if (!mine.length) return [];
    return [{
      id, label, counts: mine.map((e) => countOf(e, value(e) as Obj)).filter((c): c is string => c !== null),
      size: mine.reduce((a, e) => a + JSON.stringify(stores[e.key]).length, 0),
    }];
  });
}
/** "142 notes and files, 31 chats, 12 tasks, made 3 December" */
export function describeParts(parts: readonly PartInfo[], made: string | null): string {
  const counts = parts.flatMap((p) => p.counts.slice(0, 1)).slice(0, 4);
  return [...(counts.length ? counts : [`${parts.length} part${parts.length === 1 ? "" : "s"}`]), ...(made ? [`made ${made}`] : [])].join(", ");
}

/* ── putting it back ─────────────────────────────────────────────────────── */

/** What to write for the chosen parts. `now` gives this browser's parsed value of a key, so its
 *  own keys are kept. */
export function planRestore(backup: Opened, chosen: ReadonlySet<string>, now: (key: string) => unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of CATALOGUE) {
    const v = backup.stores[e.key];
    if (v && chosen.has(e.part)) out[e.key] = JSON.stringify(withOwn(e.key, v, now(e.key)));
  }
  // An older backup has one Atlas draft and no missions. Atlas no longer looks at a draft once it
  // has missions, so it goes in beside the ones here.
  if (ATLAS_DRAFT in out && !(ATLAS_MISSIONS in out)) {
    const mine = now(ATLAS_MISSIONS), have = isObj(mine) && isObj(mine.state) && Array.isArray(mine.state.missions) ? mine.state.missions.filter(isObj) : [];
    const draft = missionsFromDraft(out[ATLAS_DRAFT]);
    if (draft.length) out[ATLAS_MISSIONS] = JSON.stringify({ state: { missions: [...have.filter((m) => !draft.some((d) => d.id === m.id)), ...draft] }, version: 0 });
  }
  return out;
}
function withOwn(key: string, v: Obj, now: unknown): Obj {
  const state = v.state as Obj, mine = isObj(now) && isObj(now.state) ? now.state : {};
  if (key === SETTINGS) {
    const a = isObj(state.ai) ? state.ai : {}, b = isObj(mine.ai) ? mine.ai : {}, keys = isObj(b.keys) ? b.keys : {};
    // A key stays with the address it is used at: a backup may not send it to another server.
    const urls: Obj = { ...(isObj(a.baseUrls) ? a.baseUrls : {}) }, own = isObj(b.baseUrls) ? b.baseUrls : {};
    for (const p of Object.keys(keys)) if (keys[p]) { if (own[p]) urls[p] = own[p]; else delete urls[p]; }
    return { ...v, state: { ...state, ai: { ...a, keys, baseUrls: urls } } };
  }
  if (key === "webaios.mcp.v1" && Array.isArray(state.servers)) {
    const have = (Array.isArray(mine.servers) ? mine.servers : []).filter(isObj);
    return { ...v, state: { ...state, servers: state.servers.filter(isObj).map((s) => {
      const same = have.find((h) => h.id === s.id && h.url === s.url);
      return same ? { ...s, ...(same.token ? { token: same.token } : {}), ...(same.headers ? { headers: same.headers } : {}) } : s;
    }) } };
  }
  // Agents that start by themselves cost money: that is switched on by hand, in each browser.
  // Automations come back switched off one by one as well, with no run left to go on with and none to catch up on.
  if (key === "webaios.triggers.v1") {
    const off = (t: unknown) => (isObj(t) && isObj(t.action) && t.action.kind !== "harness" ? { ...t, enabled: false, waiting: undefined, missedAt: undefined } : t);
    return { ...v, state: { ...state, armed: mine.armed === true, ...(Array.isArray(state.triggers) ? { triggers: state.triggers.map(off) } : {}) } };
  }
  return v;
}
/** A framed app's restored value, with the secrets this browser holds put back into its blanks. */
export function planRow(row: FrameRow, now: unknown): unknown {
  const v = sweepValue({ [row.k[2]]: unpackValue(row.v) }, newSweep())[row.k[2]];
  return now === undefined ? v : keepSecrets(v, now);
}

export interface LocalStore { get(k: string): string | null; set(k: string, v: string): void; remove(k: string): void }
/** Write every value or none: when one does not fit, the ones already written go back. Returns
 *  what was there before. */
export function writeAll(local: LocalStore, next: Record<string, string | null>): Record<string, string | null> {
  const before = Object.fromEntries(Object.keys(next).map((k) => [k, local.get(k)]));
  const grows = (k: string) => (next[k]?.length ?? 0) - (before[k]?.length ?? 0);
  const put = (k: string, v: string | null) => { if (v === null) local.remove(k); else local.set(k, v); };
  // Those that shrink go first, to make room.
  const done: string[] = [];
  try {
    for (const k of Object.keys(next).sort((a, b) => grows(a) - grows(b))) { put(k, next[k]); done.push(k); }
  } catch (e) {
    // In reverse, so storage passes back through sizes that are known to fit.
    for (const k of done.reverse()) put(k, before[k]);
    throw e;
  }
  return before;
}
