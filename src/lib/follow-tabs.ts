/* Two tabs, one saved store.

   Every store saves its whole state, so a tab holding an old copy used to write it back over
   what another tab had saved: an API key added in one was gone after a theme change in the
   other. Now a tab takes in what another one saved when it hears of it, and looks again just
   before each of its own writes.

   Both are a three-way merge against `agreed`, the saved state this tab last read or wrote.
   Whoever changed a field, or a list item, keeps the change. An item that was in `agreed` and
   is now missing on one side was deleted there, so deletions stick without tombstones. When
   both changed the same thing, the tab writing later wins, as it always did.

   Two tabs can also write within the few milliseconds it takes one to hear of the other, and
   the first write is then simply gone (measured: 2 of 90, against a tab saving every 10 ms). So
   a saved value names the last writes it was built on, `past`. A tab whose own last write is not
   among them merges against the one that is, and writes once more. That is the only write that
   ever answers another tab's, and it names what it answers, so tabs cannot echo each other.

   Files have their own rules (vfs-merge.ts), and a tab's windows are its own.

   PURE: storage and ids are passed in; kernel/follow-tabs.ts binds the browser. */
import type { PersistOptions, StorageValue } from "zustand/middleware";

type Key = string | number;
type Fields = Record<string, unknown>;

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
const isFields = (v: unknown): v is Fields => typeof v === "object" && v !== null && !Array.isArray(v);
const at = (o: unknown, k: string) => (isFields(o) && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);

/** A list by what tells its items apart: an id, an address, or the text itself. null: nothing does. */
function byKey(list: unknown): Map<Key, unknown> | null {
  const out = new Map<Key, unknown>();
  if (list === undefined) return out;
  if (!Array.isArray(list)) return null;
  for (const v of list) {
    const k = typeof v === "string" ? v : [at(v, "id"), at(v, "url")].find((x) => typeof x === "string" || typeof x === "number") as Key | undefined;
    if (k === undefined || out.has(k)) return null;
    out.set(k, v);
  }
  return out;
}

/** `held`: list items this tab is still working on. Nothing it has in them is dropped. */
export function mergeTabs(base: unknown, mine: unknown, theirs: unknown, held: (id: Key) => boolean = () => false): unknown {
  if (same(mine, theirs)) return mine;
  if (isFields(mine) && isFields(theirs)) {
    const keys = new Set([...Object.keys(mine), ...Object.keys(theirs)]);
    return Object.fromEntries([...keys].map((k) => [k, mergeTabs(at(base, k), at(mine, k), at(theirs, k), held)]).filter(([, v]) => v !== undefined));
  }
  if (Array.isArray(mine) && Array.isArray(theirs)) {
    const b = byKey(base), m = byKey(mine), t = byKey(theirs);
    if (b && m && t) {
      const kept = new Map<Key, unknown>();
      for (const k of new Set([...m.keys(), ...t.keys()])) {
        const v = mergeTabs(held(k) ? undefined : b.get(k), m.get(k), t.get(k), held);
        if (v !== undefined) kept.set(k, v);
      }
      // Their order, unless this tab changed it. What only the other list has goes after its neighbour there.
      const mineMoved = !same([...m.keys()], [...b.keys()]);
      const order = [...(mineMoved ? m : t).keys()], rest = [...(mineMoved ? t : m).keys()];
      rest.forEach((k, i) => { if (!order.includes(k)) order.splice(i ? order.indexOf(rest[i - 1]) + 1 : 0, 0, k); });
      return order.filter((k) => kept.has(k)).map((k) => kept.get(k));
    }
  }
  return same(mine, base) ? theirs : mine;
}

export interface Followed<S> {
  getState: () => S;
  getInitialState: () => S;
  persist: {
    getOptions: () => Partial<PersistOptions<S, unknown>>;
    setOptions: (o: Partial<PersistOptions<S, unknown>>) => void;
    rehydrate: () => Promise<void> | void;
  };
}
export interface FollowOptions<S> {
  /** Saved fields that are each tab's own, such as which chat is open. */
  own?: Array<keyof S & string>;
  held?: (id: Key) => boolean;
  /** Puts a live tab's saved state into this one, when the store's `merge` does more than that
   *  (it also runs on a reload, where nothing can still be running). */
  load?: (saved: unknown, current: S) => S;
  /** Fields to write next to the saved state, for a version of the app that looks for them there. */
  beside?: (s: S) => object;
}
export interface TabStorage {
  read: (name: string) => string | null;
  /** A name for one write that no other write has. */
  newId: () => string;
  /** For a store whose writes are delayed: look at the value just before each one. */
  beforeWrite?: (name: string, fn: () => { value: unknown; done: (raw: string) => void }) => void;
}

const PAST = 12;
/** A value saved without `past` (by the version before this one, say). */
const UNNAMED = [""];

/** `past` is written last, so it is read without parsing the state in front of it. */
function pastOf(raw: string | null): string[] {
  try {
    const ids: unknown = raw && JSON.parse(raw.slice(raw.lastIndexOf('"past":') + 7, -1));
    return Array.isArray(ids) && ids.length && ids.every((x) => typeof x === "string") ? ids : UNNAMED;
  } catch { return UNNAMED; }
}

function stateOf(raw: string, version: number): unknown {
  try {
    const v = JSON.parse(raw) as StorageValue<unknown> | null;
    // Another version of the app is open in the other tab. Its state is not ours to read.
    return v && (v.version ?? 0) === version && isFields(v.state) ? v.state : undefined;
  } catch { return undefined; }
}

/** Call once, right after the store is made. Returns what to call when another tab may have
 *  saved; that says whether it changed anything here. */
export function follow<S extends object>(store: Followed<S>, { own = [], held, load, beside }: FollowOptions<S>, { read, newId, beforeWrite }: TabStorage): () => boolean {
  const options = store.persist.getOptions() as Required<PersistOptions<S, unknown>>;
  const { name, version } = options, storage = options.storage!, into = load ?? options.merge;
  const saved = (s: S) => options.partialize({ ...s }) as Fields;
  /** The stored text that `agreed` stands for, and the writes that led to it, newest first. */
  let seen = read(name), past = pastOf(seen);
  let agreed = saved(store.getState());
  /** What was agreed at recent writes. */
  const then = new Map([[past[0], agreed]]);
  const agree = (raw: string | null, ids: string[], state: Fields) => {
    [seen, past, agreed] = [raw, ids, state];
    then.set(ids[0], state);
    if (then.size > PAST) then.delete(then.keys().next().value!);
  };
  let incoming: StorageValue<unknown> | null = null;
  /** This tab's last write was lost: another tab saved over it without having seen it. */
  let owed = false;

  const pull = (): boolean => {
    const raw = read(name);
    // Removed is an erase (lib/wipe-guard.ts) and says nothing about this tab's copy.
    if (raw === null || raw === seen) return false;
    const state = stateOf(raw, version);
    if (state === undefined) return false;
    const ids = pastOf(raw);
    const base = (ids.includes(past[0]) ? undefined : ids.map((id) => then.get(id)).find(Boolean)) ?? agreed;
    const theirs = saved(into(state, store.getInitialState())), mine = saved(store.getState());
    const next = mergeTabs(base, mine, theirs, held) as Fields;
    for (const k of own) next[k] = mine[k];
    owed = base !== agreed && !same(next, theirs);
    agree(raw, ids, theirs);
    if (same(next, mine)) return false;
    // rehydrate() puts it in without saving, and leaves everything that is not saved alone.
    incoming = { state: next, version };
    try { void store.persist.rehydrate(); } finally { incoming = null; }
    return true;
  };
  /** What to write now, once the disk has been looked at. */
  const outgoing = () => {
    pull();
    owed = false;
    const state = saved(store.getState()), ids = [newId(), ...past].slice(0, PAST);
    return { value: { ...beside?.(store.getState()), state, version, past: ids } as StorageValue<unknown>, done: (raw: string | null) => agree(raw, ids, state) };
  };
  const save = (k: string, v: StorageValue<unknown>) => {
    if (beforeWrite) return storage.setItem(k, v);
    const { value, done } = outgoing();
    storage.setItem(k, value);
    done(read(name));
  };

  store.persist.setOptions({ merge: into, storage: { getItem: (k) => incoming ?? storage.getItem(k), setItem: save, removeItem: (k) => storage.removeItem(k) } });
  beforeWrite?.(name, outgoing);
  return () => {
    const changed = pull();
    if (owed) save(name, { state: saved(store.getState()), version });
    return changed;
  };
}
