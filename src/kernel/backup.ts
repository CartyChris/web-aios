"use client";

/** Making a full backup and putting one back. The rules are in lib/backup.ts and
 *  lib/backup-secrets.ts; this reads and writes the browser's storage for them. */

import {
  CATALOGUE, FRAMES_CAP, FRAMES_DB, PAINT_CAP, PAINT_DB, PAINT_STORE, PARTS, chooseRows, collectStores, openBackup, packDrawing, packRow, partsOf, planRestore, planRow,
  roughSize, unpackDrawing, writeAll, type BackupFile, type DrawingRow, type FrameRow, type LocalStore, type Opened, type OpenedRead, type PartInfo,
} from "@/lib/backup";
import { newSweep } from "@/lib/backup-secrets";
import { bytes, download } from "@/lib/format";
import { useVFS } from "./vfs";
import { useSettings } from "./settings";
import { useWM } from "./wm";
import { bus } from "./bus";
import { takeSnapshot } from "./rewind";
import { dropPendingSaves, flushStorage } from "./storage";
import { eraseEverywhere } from "./wipe";

type Key = [string, string, string];

function saved(key: string): unknown {
  try { return JSON.parse(localStorage.getItem(key) ?? "null") ?? undefined; } catch { return undefined; }
}
/** What is on screen, which is more than what is stored when storage is full. */
function current(key: string): unknown {
  if (key === "webaios.vfs.v1") return { state: { nodes: useVFS.getState().nodes }, version: 0 };
  if (key === "webaios.settings.v1") return { state: JSON.parse(JSON.stringify(useSettings.getState())) as unknown, version: 1 };
  return saved(key);
}

/* ── the databases of framed apps and of Paint ───────────────────────────── */

const settled = <T,>(r: IDBRequest<T>) => new Promise<T>((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error ?? new Error("The browser would not read its storage.")); });
const finished = (t: IDBTransaction) => new Promise<void>((res, rej) => { t.oncomplete = () => res(); t.onerror = t.onabort = () => rej(t.error ?? new Error("The browser would not save that.")); });
const openFrames = () => ready(indexedDB.open(FRAMES_DB, 1), (db) => db.createObjectStore("rows"));
// Made the way apps/_paintStore.ts makes it: whichever comes first creates it.
const openPaint = () => ready(indexedDB.open(PAINT_DB, 1), (db) => db.createObjectStore(PAINT_STORE, { keyPath: "id" }));
async function ready(r: IDBOpenDBRequest, make: (db: IDBDatabase) => void): Promise<IDBDatabase> {
  r.onupgradeneeded = () => make(r.result);
  const db = await settled(r);
  db.onversionchange = () => db.close();
  return db;
}
/** Every saved value's place and size, one at a time: the files themselves can be large. */
function listRows(db: IDBDatabase): Promise<Array<{ k: Key; size: number }>> {
  return new Promise((res, rej) => {
    const out: Array<{ k: Key; size: number }> = [];
    const r = db.transaction("rows").objectStore("rows").openCursor();
    r.onerror = () => rej(r.error);
    r.onsuccess = () => {
      const c = r.result;
      if (!c) { res(out); return; }
      if (Array.isArray(c.key) && c.key.length === 3) out.push({ k: c.key as Key, size: roughSize(c.value) + c.key.join("").length + 20 });
      c.continue();
    };
  });
}
const drawingsIn = (db: IDBDatabase) => settled(db.transaction(PAINT_STORE).objectStore(PAINT_STORE).getAll() as IDBRequest<DrawingRow[]>);
const drawer = (app: string) => IDBKeyRange.bound([app], [app, []]);

/** What each part holds in this browser. */
export async function measureParts(): Promise<PartInfo[]> {
  const stores = Object.fromEntries(CATALOGUE.map((e) => [e.key, current(e.key)]));
  let frames = { rows: 0, size: 0 };
  try {
    const db = await openFrames();
    try { const rows = await listRows(db); frames = { rows: rows.length, size: rows.reduce((a, r) => a + r.size, 0) }; } finally { db.close(); }
  } catch { /* no database here: a private window */ }
  let paint = { rows: 0, size: 0 };
  try {
    const db = await openPaint();
    try { const all = await drawingsIn(db); paint = { rows: all.length, size: roughSize(all) }; } finally { db.close(); }
  } catch { /* the same */ }
  return partsOf(stores, frames, paint);
}

/* ── making one ──────────────────────────────────────────────────────────── */

/** Build the file, download it and say what is and is not in it. */
export async function downloadBackup(): Promise<void> {
  try {
    flushStorage();
    const known = [
      ...Object.values(useSettings.getState().ai.keys),
      (saved("webaios.bridge.v1") as { state?: { token?: unknown } } | undefined)?.state?.token,
      ...((saved("webaios.mcp.v1") as { state?: { servers?: Array<{ token?: unknown }> } } | undefined)?.state?.servers ?? []).map((s) => s?.token),
    ].filter((k): k is string => typeof k === "string");
    const sweep = newSweep(known), stores = collectStores(current, sweep);
    const file: BackupFile = { format: "web-aios-backup", v: 2, at: Date.now(), app: "Web-AIOS", stores };
    let framesMissing = false;
    const left: Record<string, number> = {}, frames: FrameRow[] = [];
    try {
      const db = await openFrames();
      try {
        const chosen = chooseRows(await listRows(db), FRAMES_CAP);
        const leave = (k: Key) => { left[k[0]] = (left[k[0]] ?? 0) + 1; };
        chosen.left.forEach((r) => leave(r.k));
        let used = 0;
        for (const { k } of chosen.keep) {
          const v: unknown = await settled(db.transaction("rows").objectStore("rows").get(k));
          if (v === undefined) continue; // deleted meanwhile
          const row = await packRow(k, v, sweep).catch(() => null);
          const size = row ? JSON.stringify(row).length : Infinity;
          if (!row || used + size > FRAMES_CAP) { leave(k); continue; }
          used += size; frames.push(row);
        }
      } finally { db.close(); }
    } catch { framesMissing = true; }
    if (frames.length) file.frames = frames;
    let paintLeft = 0, paintMissing = false;
    try {
      const db = await openPaint();
      try {
        // The latest first: with twenty large ones, the old are what can be spared.
        const all = (await drawingsIn(db)).sort((a, b) => b.at - a.at), paint: DrawingRow[] = [];
        let used = 0;
        for (const d of all) {
          const size = roughSize(d);
          if (used + size > PAINT_CAP) { paintLeft++; continue; }
          used += size; paint.push(await packDrawing(d));
        }
        if (paint.length) file.paint = paint;
      } finally { db.close(); }
    } catch { paintMissing = true; }
    const out = Object.values(left).reduce((a, n) => a + n, 0);
    if (out) file.left = left;
    const text = JSON.stringify(file);
    download(`web-aios-backup-${new Date().toISOString().slice(0, 10)}.json`, text, "application/json");
    const body = [
      `${bytes(new Blob([text]).size)}. Keep it somewhere safe: it holds your notes and chats.`,
      out ? `${out} saved item${out === 1 ? "" : "s"} of framed apps did not fit in the ${bytes(FRAMES_CAP)} limit and ${out === 1 ? "is" : "are"} not in it. Save large files from Claude Drive yourself.` : "",
      paintLeft ? `${paintLeft} older Paint picture${paintLeft === 1 ? "" : "s"} did not fit in the ${bytes(PAINT_CAP)} limit and ${paintLeft === 1 ? "is" : "are"} not in it.` : "",
      paintMissing ? "The pictures in progress in Paint could not be read and are not in it." : "",
      framesMissing ? "The files of Claude Drive and other framed apps could not be read and are not in it." : "",
      sweep.count ? `${sweep.count} value${sweep.count === 1 ? "" : "s"} that looked like keys or passwords ${sweep.count === 1 ? "was" : "were"} left out.` : "",
    ].filter(Boolean).join(" ");
    bus.emit("notify", { title: "Backup downloaded", body, kind: out || framesMissing || paintLeft || paintMissing ? "warn" : "success" });
  } catch (e) {
    bus.emit("notify", { title: "No backup was made", body: e instanceof Error ? e.message : "The browser would not build the file.", kind: "error" });
  }
}

/* ── putting one back ────────────────────────────────────────────────────── */

export async function readBackupFile(f: File): Promise<OpenedRead> {
  try { return openBackup(await f.text()); } catch { return { ok: false, error: "That file could not be read." }; }
}
export function backupParts(b: Opened): PartInfo[] {
  return partsOf(b.stores, { rows: b.frames.length, size: b.frames.reduce((a, r) => a + roughSize(r.v), 0) }, { rows: b.paint.length, size: roughSize(b.paint) });
}

// Assigned as a property: a tab that has announced an erase or a restore drops every
// localStorage.setItem, its own included (lib/wipe-guard.ts), and this write must pass.
const local: LocalStore = {
  get: (k) => localStorage.getItem(k),
  set: (k, v) => { localStorage[k] = v; },
  remove: (k) => localStorage.removeItem(k),
};

interface Rows { apps: string[]; put: Array<[Key, unknown]> }
/** One transaction: all of it, or none. */
async function writeRows(db: IDBDatabase, { apps, put }: Rows): Promise<void> {
  const t = db.transaction("rows", "readwrite"), s = t.objectStore("rows"), done = finished(t);
  for (const a of apps) s.delete(drawer(a));
  for (const [k, v] of put) s.put(v, k);
  await done;
}
async function rowsOf(db: IDBDatabase, apps: string[]): Promise<Array<[Key, unknown]>> {
  const out: Array<[Key, unknown]> = [];
  for (const a of apps) {
    const s = db.transaction("rows").objectStore("rows");
    const [keys, vals] = await Promise.all([settled(s.getAllKeys(drawer(a))), settled(s.getAll(drawer(a)))]);
    keys.forEach((k, i) => out.push([k as Key, vals[i]]));
  }
  return out;
}

async function writeDrawings(db: IDBDatabase, all: readonly DrawingRow[]): Promise<void> {
  const t = db.transaction(PAINT_STORE, "readwrite"), s = t.objectStore(PAINT_STORE), done = finished(t);
  s.clear();
  for (const d of all) s.put(d);
  await done;
}

interface Dbs { frames: IDBDatabase | null; paint: IDBDatabase | null }
/** What to put in the databases. `undo`: what the framed apps had, for when the pictures then do not fit. */
interface Contents { frames: Rows | null; paint: DrawingRow[] | null; undo: Rows | null }
async function writeData(db: Dbs, { frames, paint, undo }: Contents): Promise<void> {
  if (db.frames && frames) await writeRows(db.frames, frames);
  if (!db.paint || !paint) return;
  try { await writeDrawings(db.paint, paint); }
  catch (e) { if (db.frames && undo) await writeRows(db.frames, undo); throw e; }
}

/** Everything or nothing, with every open tab held off: they reload when it is done. */
async function replace(db: Dbs, stores: Record<string, string | null>, rows: Contents): Promise<Record<string, string | null>> {
  let before: Record<string, string | null> = {};
  await eraseEverywhere(async () => {
    // A framed app holds the database open and would go on saving into it.
    const wm = useWM.getState();
    for (const w of wm.windows) if (w.appId !== "settings") wm.close(w.id);
    await new Promise((r) => setTimeout(r, 50));
    before = writeAll(local, stores);
    try { await writeData(db, rows); } catch (e) { writeAll(local, before); throw e; }
    finally { dropPendingSaves(); }
  });
  return before;
}

/** `reload`: this tab saves nothing any more, so it has to be loaded again. */
export type Restored = { ok: true; undo: () => Promise<boolean> } | { ok: false; error: string; reload: boolean };

const REWOUND = new Set(["files", "settings", "look"]);

export async function restoreBackup(b: Opened, chosen: ReadonlySet<string>): Promise<Restored> {
  const no = (error: string, reload = false): Restored => ({ ok: false, error, reload });
  if (!PARTS.some((p) => chosen.has(p.id))) return no("Choose at least one part.");
  // What is only on screen would be lost with the reload.
  if (flushStorage().length) return no("Storage is full, so your latest changes here are not saved yet. Free some space, then restore. Nothing was changed.");
  const db: Dbs = { frames: null, paint: null }, rows: Contents = { frames: null, paint: null, undo: null }, back: Contents = { frames: null, paint: null, undo: null };
  let stores: Record<string, string>;
  try {
    stores = planRestore(b, chosen, saved);
    if (chosen.has("frames") && b.frames.length) {
      // Opened now: the guard refuses to open a database once the restore has begun.
      db.frames = await openFrames();
      const apps = [...new Set(b.frames.map((r) => r.k[0]))], old = await rowsOf(db.frames, apps);
      const have = new Map(old.map(([k, v]) => [JSON.stringify(k), v]));
      // An app whose larger files are not in the backup keeps the ones it has.
      rows.frames = { apps: apps.filter((a) => !b.left[a]), put: b.frames.map((r) => [r.k, planRow(r, have.get(JSON.stringify(r.k)))]) };
      rows.undo = back.frames = { apps, put: old };
    }
    if (chosen.has("paint") && b.paint.length) {
      db.paint = await openPaint();
      rows.paint = b.paint.map(unpackDrawing);
      back.paint = await drawingsIn(db.paint);
    }
  } catch { db.frames?.close(); db.paint?.close(); return no("The backup could not be read to the end. Nothing was changed."); }
  if ([...REWOUND].some((p) => chosen.has(p))) await takeSnapshot("Before restoring a backup", { force: true, pinned: true }).catch(() => null);
  try {
    const before = await replace(db, stores, rows);
    return { ok: true, undo: async () => { try { await replace(db, before, back); return true; } catch { return false; } } };
  } catch {
    return no("There is not enough space in this browser for the restored data. Everything is as it was. Free some space, or choose fewer parts.", true);
  }
}
