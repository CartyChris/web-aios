/* "Erase all local data" in one tab: no other open tab may write the old state back. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createBatcher } from "../.test-build/batched-storage.js";
import { createWipeGuard, WIPE_KEY } from "../.test-build/wipe-guard.js";

/** One browser's disk, and tabs on it that each have their own Storage prototype. */
function browser() {
  const disk = new Map();
  const tab = () => {
    const timers = [];
    const storage = { setItem: (k, v) => { disk.set(k, v); } };
    const local = { getItem: (k) => disk.get(k) ?? null, setItem: (k, v) => storage.setItem.call(local, k, v), removeItem: (k) => disk.delete(k) };
    const opened = [];
    const idb = { open: (...args) => { opened.push(args); return "db"; } };
    const t = { reloads: 0, local, idb, opened, timers };
    t.guard = createWipeGuard({ storage, local, idb, reload: () => { t.reloads++; }, later: (fn, ms) => timers.push({ fn, ms }) });
    t.saves = createBatcher(() => local, () => () => {}, () => {});
    t.run = () => { for (const x of timers.splice(0)) x.fn(); };
    return t;
  };
  return { disk, tab };
}
const wipe = (t) => async () => { for (const k of ["webaios.settings.v1", "webaios.vfs.v1", "webaios.chat.v1"]) t.local.removeItem(k); };

test("a tab left open writes nothing back after another tab erased, and reloads", async () => {
  const { disk, tab } = browser();
  disk.set("webaios.settings.v1", '{"key":"FAKE-KEY-123"}');
  const a = tab(), b = tab();
  b.saves.setItem("webaios.vfs.v1", { nodes: { "/secret.txt": 1 } }); // still waiting to be written
  const erasing = a.guard.erase("1", wipe(a));
  b.guard.check(); // the storage event for "erasing"
  assert.equal(b.reloads, 0, "not before the clearing is done: it would load what is still there");
  b.local.setItem("webaios.chat.v1", "old chat");
  a.run(); // the pause that lets other tabs hear
  await erasing;
  b.guard.check(); // "done"
  b.saves.flush(); // pagehide on the way out
  b.local.setItem("webaios.settings.v1", '{"key":"FAKE-KEY-123"}');
  a.local.setItem("webaios.chat.v1", "the eraser's own late save");
  assert.deepEqual([...disk.keys()], [WIPE_KEY]);
  assert.equal(b.reloads, 1);
  assert.throws(() => b.idb.open("webaios-rewind", 1), /erased/, "no snapshot recreates the database");
});

test("a tab that missed the event is still stopped, and a second erase reaches newer tabs", async () => {
  const { disk, tab } = browser();
  const a = tab(), frozen = tab();
  let p = a.guard.erase("1", wipe(a)); a.run(); await p;
  frozen.local.setItem("webaios.settings.v1", "old");
  assert.equal(disk.has("webaios.settings.v1"), false);
  const c = tab(), d = tab(); // opened after the first erase: they save as usual
  c.local.setItem("webaios.settings.v1", "new");
  assert.equal(disk.get("webaios.settings.v1"), "new");
  c.idb.open("webaios-frames");
  assert.deepEqual(c.opened, [["webaios-frames"]], "no undefined version is passed to IndexedDB");
  p = d.guard.erase("2", wipe(d)); d.run(); await p;
  c.local.setItem("webaios.settings.v1", "new again");
  assert.equal(disk.has("webaios.settings.v1"), false);
});

test("a tab whose eraser was closed halfway reloads in the end", () => {
  const { tab } = browser();
  const a = tab(), b = tab();
  void a.guard.erase("1", wipe(a)); // never run: the eraser is gone
  b.guard.check(); b.guard.check();
  assert.equal(b.timers.length, 1);
  b.run();
  assert.equal(b.reloads, 1);
});

test("the pages that save are guarded, and Settings erases through the guard", () => {
  const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
  assert.match(src("kernel/storage.ts"), /import "\.\/wipe";/);
  assert.match(src("app/vm/FullLinux.tsx"), /import "@\/kernel\/wipe";/);
  assert.match(src("apps/Settings.tsx"), /await eraseEverywhere\(async \(\) => \{/);
});
