/* ────────────────────────────────────────────────────────────────────────────
   The document an office window has open, and when its edits reach the file.

   Saving is debounced, so between a keystroke and the save there is an edit
   that lives only here. Anything that ends this document's turn on screen
   (another file opening, the window closing, the tab going away) has to write
   that edit first, and it has to land in the file it was made in. Keeping the
   path, the data and "is there an unsaved edit" in one object makes that a
   rule instead of something each caller remembers.

   PURE. The file system and the clock are passed in.
   ──────────────────────────────────────────────────────────────────────────── */

export interface SessionIo<T> {
  read: (path: string) => T;
  write: (path: string, data: T) => void;
  /** A free path for a document saved for the first time. */
  newPath: () => string;
  now: () => number;
}

export interface SessionView<T> {
  path: string | null;
  data: T;
  /** Changes when a different document is shown -- not when this one gets its
   *  first path or a new name, so an editor knows whether to redraw. */
  doc: number;
  savedAt: number | null;
}

export interface Session<T> {
  get: () => SessionView<T>;
  subscribe: (fn: () => void) => () => void;
  dirty: () => boolean;
  edit: (next: T | ((d: T) => T)) => void;
  /** Write the pending edit, if there is one. */
  flush: () => void;
  /** Show the file at a path, after writing what is pending here. */
  open: (path: string) => void;
  /** The same document now lives at another path. */
  moved: (path: string) => void;
}

export function createSession<T>(io: SessionIo<T>, path: string | null, data: T): Session<T> {
  let view: SessionView<T> = { path, data, doc: 1, savedAt: null };
  let dirty = false;
  const subs = new Set<() => void>();
  const set = (patch: Partial<SessionView<T>>) => {
    view = { ...view, ...patch };
    for (const fn of [...subs]) fn();
  };
  const flush = () => {
    if (!dirty) return;
    dirty = false;
    const p = view.path ?? io.newPath();
    io.write(p, view.data);
    set({ path: p, savedAt: io.now() });
  };
  return {
    get: () => view,
    subscribe: (fn) => { subs.add(fn); return () => { subs.delete(fn); }; },
    dirty: () => dirty,
    edit: (next) => {
      dirty = true;
      set({ data: typeof next === "function" ? (next as (d: T) => T)(view.data) : next });
    },
    flush,
    open: (p) => { flush(); set({ path: p, data: io.read(p), doc: view.doc + 1, savedAt: null }); },
    moved: (p) => set({ path: p }),
  };
}
