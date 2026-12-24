/* "Erase all local data" has to reach the other open tabs, or one of them writes the old
   state (API keys included) straight back: every store here is last writer wins.

   The erasing tab marks "erasing", waits for the others to hear it, clears, then marks
   "done". A tab whose mark is no longer the one it started with writes nothing more, to
   localStorage or IndexedDB, and reloads once the clearing is done. The check is made at
   each write, so a tab that missed the event (frozen, back/forward cache) is stopped too.

   PURE: the browser objects are passed in; kernel/wipe.ts binds them. */

/** Not under "webaios.", so the erase itself leaves it in place. */
export const WIPE_KEY = "webaios-wipe";
/** For a storage event to reach the other tabs before anything is removed. */
const HEARD_MS = 300;
/** The eraser was closed halfway: a tab that heard "erasing" reloads anyway. */
const GIVE_UP_MS = 5000;

export interface WipeEnv {
  /** Storage.prototype: every localStorage write goes through its setItem. */
  storage: { setItem(k: string, v: string): void };
  local: { getItem(k: string): string | null };
  /** IDBFactory.prototype. */
  idb?: { open(name: string, version?: number): unknown };
  reload: () => void;
  later: (fn: () => void, ms: number) => void;
}

export function createWipeGuard({ storage, local, idb, reload, later }: WipeEnv) {
  const mark = () => local.getItem(WIPE_KEY);
  const atStart = mark();
  const stale = () => mark() !== atStart;
  const write = storage.setItem;
  storage.setItem = function (this: unknown, k: string, v: string) { if (!stale()) write.call(this as WipeEnv["storage"], k, v); };
  if (idb) {
    const open = idb.open;
    idb.open = function (this: unknown, name: string, version?: number) {
      if (stale()) throw new Error("This browser's data was erased.");
      // Passed on as given: an explicit undefined version is a TypeError in IndexedDB.
      return open.apply(this as NonNullable<WipeEnv["idb"]>, (version === undefined ? [name] : [name, version]) as [string, number?]);
    };
  }
  let giving = false;
  return {
    /** Call on a storage event for WIPE_KEY, and when a page comes back to life. */
    check() {
      if (!stale()) return;
      if (mark()?.startsWith("done")) reload();
      else if (!giving) { giving = true; later(reload, GIVE_UP_MS); }
    },
    /** The erasing side; `id` must differ from earlier erases. This tab stops writing too,
     *  so reload it afterwards. */
    async erase(id: string, clear: () => Promise<void>) {
      const say = (word: string) => write.call(local as unknown as WipeEnv["storage"], WIPE_KEY, `${word} ${id}`);
      say("erasing");
      await new Promise<void>((done) => later(done, HEARD_MS));
      try { await clear(); } finally { say("done"); }
    },
  };
}
