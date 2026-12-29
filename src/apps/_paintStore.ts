"use client";

/** Paint's pictures in progress, in IndexedDB: a full canvas is too big for localStorage. The
 *  rules are in lib/paint-doc.ts. kernel/backup.ts reads and writes the same database. */
import { bus } from "@/kernel/bus";
import { useWM } from "@/kernel/wm";
// Guards every write on the page against an erase in another tab.
import "@/kernel/wipe";
import { uid } from "@/lib/format";
import { pickDrawing, surplus, type DrawingMeta } from "@/lib/paint-doc";

interface Drawing extends DrawingMeta { /** Changes with every save. */ rev: string; png: Blob }

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore, done: (v: T) => void) => void): Promise<T> {
  const db = await new Promise<IDBDatabase>((res, rej) => {
    const r = indexedDB.open("webaios-paint", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("drawings", { keyPath: "id" });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  try {
    return await new Promise<T>((res, rej) => {
      const t = db.transaction("drawings", mode);
      let out: T;
      t.oncomplete = () => res(out);
      t.onerror = t.onabort = () => rej(t.error);
      fn(t.objectStore("drawings"), (v) => { out = v; });
    });
  } finally { db.close(); }
}

export const listDrawings = () => run<DrawingMeta[]>("readonly", (s, done) => { const q = s.getAll() as IDBRequest<Drawing[]>; q.onsuccess = () => done(q.result.map(({ id, at }) => ({ id, at }))); });
const load = (id: string) => run<Drawing | undefined>("readonly", (s, done) => { const q = s.get(id) as IDBRequest<Drawing | undefined>; q.onsuccess = () => done(q.result); });

const openIds = () => new Set(useWM.getState().windows.map((w) => w.args?.drawing).filter((x): x is string => typeof x === "string"));

/** Write over `was`, the version this window knows. If another tab has saved over that one since,
 *  this goes in beside it as a picture of its own. */
const store = (d: Drawing, was: string | null) => run<string>("readwrite", (s, done) => {
  const held = s.get(d.id) as IDBRequest<Drawing | undefined>;
  held.onsuccess = () => {
    const id = held.result && held.result.rev !== was ? uid("drawing") : d.id;
    s.put({ ...d, id });
    done(id);
    const all = s.getAll() as IDBRequest<Drawing[]>;
    all.onsuccess = () => { for (const old of surplus(all.result, new Set([...openIds(), id]))) s.delete(old); };
  };
});

const DELAY = 500;
export interface Keeper {
  /** Bring back the window's picture. null: start blank, or someone is already drawing. */
  begin: () => Promise<ImageBitmap | null>;
  changed: () => void;
  flush: () => Promise<void>;
  /** Go on with another picture, or a new one. What is on the canvas is saved first. */
  turnTo: (id: string | null) => Promise<ImageBitmap | null>;
  stop: () => void;
}

export function keepPicture(canvas: HTMLCanvasElement, winId: string): Keeper {
  let id = uid("drawing"), rev: string | null = null, dirty = false, touched = false, warned = false;
  let timer: ReturnType<typeof setTimeout> | undefined, last: Promise<void> = Promise.resolve();
  const claim = (next: string) => { id = next; useWM.getState().setArgs(winId, { drawing: next }); };

  const flush = (): Promise<void> => {
    clearTimeout(timer);
    if (!dirty) return last;
    dirty = false;
    // Taken now: by the time an earlier save is through, the canvas may show something else.
    const png = new Promise<Blob | null>((res) => canvas.toBlob(res, "image/png"));
    last = last.then(async () => {
      try {
        const blob = await png;
        if (!blob) return;
        const next = uid("rev"), at = await store({ id, at: Date.now(), rev: next, png: blob }, rev);
        rev = next;
        if (at !== id || useWM.getState().windows.find((w) => w.id === winId)?.args?.drawing !== at) claim(at);
      } catch {
        if (!warned) bus.emit("notify", { title: "Picture not kept", body: "This browser would not save the picture in progress. Download it before you close Paint.", kind: "warn" });
        warned = true;
      }
    });
    return last;
  };
  const changed = () => { dirty = touched = true; clearTimeout(timer); timer = setTimeout(() => void flush(), DELAY); };
  const take = async (from: string) => {
    const d = await load(from);
    if (!d) return null;
    const img = await createImageBitmap(d.png);
    return { img, rev: d.rev };
  };
  const onHide = () => { if (document.visibilityState === "hidden") void flush(); };
  document.addEventListener("visibilitychange", onHide);
  window.addEventListener("pagehide", flush);

  return {
    changed, flush,
    begin: async () => {
      const wins = useWM.getState().windows, own = wins.find((w) => w.id === winId)?.args?.drawing;
      const pick = pickDrawing(await listDrawings(), typeof own === "string" ? own : undefined, wins.filter((w) => w.appId === "paint" && w.id !== winId).length);
      const got = pick && !touched ? await take(pick) : null;
      // Someone began to draw while it was loading: theirs is a new picture.
      if (!got || !pick || touched) return null;
      claim(pick); rev = got.rev;
      return got.img;
    },
    turnTo: async (to) => {
      await flush();
      const got = to ? await take(to) : null;
      if (to && !got) return null;
      claim(to ?? uid("drawing")); rev = got?.rev ?? null; touched = true;
      return got?.img ?? null;
    },
    stop: () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", flush);
      void flush();
    },
  };
}
