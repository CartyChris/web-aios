/* Two tabs, one saved file system.

   Each tab holds every file in memory and saves all of them at once, so a save used to
   remove whatever another tab had written since this one loaded. Now a save first merges
   what is on disk, path by path, against `base`: the files this tab and the disk last
   agreed on. Whoever changed a path keeps their change; when both did, the newer time wins.

   A deletion (or the old half of a rename) leaves a tombstone, `gone[path]`, and "Clear
   filesystem" leaves `clearedAt`, so deleted files do not come back. A path that is merely
   missing, with neither, is not a deletion. A removed storage key is a factory reset.

   PURE: storage, the store and the clock are passed in; kernel/vfs.ts binds them. */

export interface MergeNode { updatedAt: number }
export type Nodes<N extends MergeNode = MergeNode> = Record<string, N>;
export interface Shared<N extends MergeNode = MergeNode> {
  nodes: Nodes<N>;
  /** path -> when it was deleted or renamed away */
  gone: Record<string, number>;
  clearedAt: number;
}

const MAX_GONE = 2000;
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

function same(a: object | undefined, b: object | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((k) => {
    const x = (a as Record<string, unknown>)[k], y = (b as Record<string, unknown>)[k];
    return x === y || (typeof x === "object" && JSON.stringify(x) === JSON.stringify(y));
  });
}

export function sameNodes(a: Nodes, b: Nodes): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => has(b, k) && same(a[k], b[k]));
}

/** One side has the path and the other does not. Returns the node, or undefined to drop it. */
function oneSided<N extends MergeNode>(node: N, base: N | undefined, path: string, holder: Shared<N>, other: Shared<N>): N | undefined {
  const clearUnseen = other.clearedAt > holder.clearedAt;
  // Written after the last agreed state: it is new, unless it predates a clear its writer had not seen.
  if (!base) return clearUnseen && node.updatedAt <= other.clearedAt ? undefined : node;
  const deletedAt = has(other.gone, path) ? other.gone[path] : clearUnseen ? other.clearedAt : undefined;
  // The other side had it and no longer does. Unchanged here: the deletion stands.
  if (same(node, base)) return deletedAt === undefined ? node : undefined;
  return deletedAt === undefined || node.updatedAt > deletedAt ? node : undefined;
}

export function mergeShared<N extends MergeNode>(base: Nodes<N>, mine: Shared<N>, theirs: Shared<N>): Shared<N> {
  const nodes: Nodes<N> = {};
  for (const path of new Set([...Object.keys(mine.nodes), ...Object.keys(theirs.nodes)])) {
    const b = has(base, path) ? base[path] : undefined;
    const m = has(mine.nodes, path) ? mine.nodes[path] : undefined;
    const t = has(theirs.nodes, path) ? theirs.nodes[path] : undefined;
    let win: N | undefined;
    if (m && t) win = same(m, t) ? m : same(m, b) ? t : same(t, b) ? m : t.updatedAt > m.updatedAt ? t : m;
    else if (m) win = oneSided(m, b, path, mine, theirs);
    else if (t) win = oneSided(t, b, path, theirs, mine);
    if (win) nodes[path] = win;
  }
  const clearedAt = Math.max(mine.clearedAt, theirs.clearedAt);
  const gone: Record<string, number> = {};
  for (const side of [mine.gone, theirs.gone]) {
    for (const [p, at] of Object.entries(side)) if (!has(nodes, p) && at > clearedAt) gone[p] = Math.max(at, gone[p] ?? 0);
  }
  return { nodes, gone: newest(gone), clearedAt };
}

function newest(gone: Record<string, number>): Record<string, number> {
  const all = Object.entries(gone);
  if (all.length <= MAX_GONE) return gone;
  return Object.fromEntries(all.sort((a, b) => b[1] - a[1]).slice(0, MAX_GONE));
}

/** The saved value, or null when it cannot be read as one. */
function parse<N extends MergeNode>(raw: string): Shared<N> | null {
  const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
  try {
    const s = (JSON.parse(raw) as { state?: { nodes?: unknown; gone?: unknown; clearedAt?: unknown } } | null)?.state;
    if (!s) return null;
    const nodes = Object.fromEntries(Object.entries(obj(s.nodes)).filter(([, n]) => n && typeof n === "object")) as Nodes<N>;
    return { nodes, gone: obj(s.gone) as Record<string, number>, clearedAt: Number(s.clearedAt) || 0 };
  } catch {
    return null;
  }
}

export interface VfsIO<N extends MergeNode> {
  /** The raw stored string, or null when the key is not there. */
  read: () => string | null;
  nodes: () => Nodes<N>;
  /** Put merged files into memory. Must not schedule a save by itself. */
  apply: (nodes: Nodes<N>) => void;
  now: () => number;
}

export type Pulled = "same" | "unsaved" | "erased";

export function createVfsSync<N extends MergeNode>(io: VfsIO<N>) {
  let base: Nodes<N> = {};
  /** The stored string `base` came from. */
  let seen: string | null = null;
  let gone: Record<string, number> = {};
  let clearedAt = 0;
  let applying = false;
  let clearing = false;
  const apply = (nodes: Nodes<N>) => {
    applying = true;
    try { io.apply(nodes); } finally { applying = false; }
  };

  /** The key was removed: a factory reset. Nothing held here may be written back. */
  const erase = () => {
    seen = null; base = {}; gone = {}; clearedAt = 0;
    apply({});
  };

  /** Take in what another tab saved. "unsaved": memory now holds something the disk lacks. */
  const pull = (): Pulled => {
    const raw = io.read();
    if (raw === seen) return "same";
    if (raw === null) { erase(); return "erased"; }
    seen = raw;
    const theirs = parse<N>(raw);
    if (!theirs) return "unsaved";
    const merged = mergeShared(base, { nodes: io.nodes(), gone, clearedAt }, theirs);
    base = theirs.nodes;
    gone = merged.gone;
    clearedAt = merged.clearedAt;
    if (!sameNodes(merged.nodes, io.nodes())) apply(merged.nodes);
    return sameNodes(merged.nodes, theirs.nodes) ? "same" : "unsaved";
  };

  return {
    pull,
    erase,
    /** Call once, after the store has loaded what was saved. */
    load() {
      seen = io.read();
      const saved = seen === null ? null : parse<N>(seen);
      base = io.nodes();
      gone = saved?.gone ?? {};
      clearedAt = saved?.clearedAt ?? 0;
    },
    /** Call on every change to the files, so deletions and renames leave tombstones. */
    changed(next: Nodes<N>, prev: Nodes<N>) {
      if (applying || next === prev) return;
      // A clear is recorded once, as clearedAt, not as a tombstone per file.
      if (clearing) { clearing = false; return; }
      const now = io.now();
      for (const p of Object.keys(prev)) if (!has(next, p)) gone[p] = now;
      for (const p of Object.keys(next)) if (!has(prev, p)) delete gone[p];
    },
    /** Call before emptying the file system on purpose. */
    cleared() {
      clearedAt = io.now();
      gone = {};
      clearing = true;
    },
    /** What to write now, after merging the disk. null: the data was erased, write nothing.
     *  Call `done` with the stored string once the write has succeeded. */
    save(): { state: Partial<Shared<N>>; done: (raw: string) => void } | null {
      if (pull() === "erased") return null;
      const nodes = io.nodes();
      gone = newest(gone);
      return {
        state: { nodes, ...(Object.keys(gone).length ? { gone: { ...gone } } : {}), ...(clearedAt ? { clearedAt } : {}) },
        done: (raw) => { seen = raw; base = nodes; },
      };
    },
  };
}

/** An editor's copy of a file that changed underneath it (another tab, an agent). `seen` is the
 *  stored text the editor last knew. An unedited draft follows the file; an edited one is kept,
 *  and a deleted file leaves the draft alone. */
export function followFile(seen: string | undefined, draft: string, stored: string | undefined): { seen: string | undefined; draft: string } {
  if (stored === undefined || stored === seen) return { seen, draft };
  return { seen: stored, draft: draft === seen ? stored : draft };
}
