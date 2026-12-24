/* Two tabs share one saved file system. Each used to write its whole copy over the other's, so a
 * save in one removed files saved in the other (reproduced on a production build, 2026-12-24).
 * A "tab" here is the real persist middleware, the real batcher and the real merge over one disk. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createStore } from "zustand/vanilla";
import { persist } from "zustand/middleware";
import { createBatcher } from "../.test-build/batched-storage.js";
import { createVfsSync, followFile, mergeShared } from "../.test-build/vfs-merge.js";

const KEY = "webaios.vfs.v1";
let clock = 1000;
const node = (content, updatedAt = ++clock) => ({ content, updatedAt, createdAt: updatedAt });

function computer(initial) {
  const m = new Map(); let full = false; const tabs = [];
  if (initial !== undefined) m.set(KEY, initial);
  const backend = {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => { if (full) throw new Error("QuotaExceededError"); if (m.get(k) !== v) m.set(k, v); },
    removeItem: (k) => m.delete(k),
  };
  function open() {
    const timers = new Set();
    let store;
    const tabsSync = createVfsSync({ read: () => backend.getItem(KEY), nodes: () => store.getState().nodes, apply: (nodes) => saves.quietly(() => store.setState({ nodes })), now: () => ++clock });
    const saves = createBatcher(() => backend, (fn) => { timers.add(fn); return () => timers.delete(fn); }, () => {}, {
      reconcile: () => { const n = tabsSync.save(); return n && { value: { state: n.state, version: 0 }, done: n.done }; },
    });
    store = createStore(persist(() => ({ nodes: {} }), { name: KEY, storage: saves, merge: (s, c) => ({ ...c, nodes: s?.nodes ?? c.nodes }) }));
    tabsSync.load();
    store.subscribe((s, p) => tabsSync.changed(s.nodes, p.nodes));
    const nodes = () => store.getState().nodes;
    const tab = {
      nodes,
      paths: () => Object.keys(nodes()).sort(),
      write: (p, c) => store.setState({ nodes: { ...nodes(), [p]: node(c) } }),
      put: (p, n) => store.setState({ nodes: { ...nodes(), [p]: n } }),
      remove: (p) => { const next = { ...nodes() }; delete next[p]; store.setState({ nodes: next }); },
      rename: (a, b) => { const next = { ...nodes(), [b]: { ...nodes()[a], updatedAt: ++clock } }; delete next[a]; store.setState({ nodes: next }); },
      clear: () => { tabsSync.cleared(); store.setState({ nodes: {} }); },
      /** The batch timer fires. */
      tick: () => { for (const f of [...timers]) { timers.delete(f); f(); } },
      /** The browser delivers a "storage" event. */
      hear: () => { if (tabsSync.pull() === "unsaved") saves.setItem(KEY, { state: { nodes: nodes() }, version: 0 }); },
      flush: () => saves.flush(),
      /** The "storage" event for a removed key. */
      erased: () => tabsSync.erase(),
    };
    tabs.push(tab);
    return tab;
  }
  const disk = () => (m.has(KEY) ? JSON.parse(m.get(KEY)).state : null);
  return { open, disk, files: () => Object.keys(disk()?.nodes ?? {}).sort(), erase: () => m.delete(KEY), setFull: (v) => { full = v; }, raw: () => m.get(KEY) };
}

test("a save in one tab keeps the file another tab saved, event or no event", () => {
  const pc = computer(); const a = pc.open(), b = pc.open();
  a.write("/a", "A"); a.tick();
  b.write("/b", "B"); b.tick();
  assert.deepEqual(pc.files(), ["/a", "/b"]);
  assert.deepEqual(b.paths(), ["/a", "/b"], "and the tab that saved now shows both");
  a.hear();
  assert.deepEqual(a.paths(), ["/a", "/b"]);
});

test("saves that were both still waiting both land", () => {
  const pc = computer(); const a = pc.open(), b = pc.open();
  a.write("/a", "A"); b.write("/b", "B"); a.tick(); b.tick();
  assert.deepEqual(pc.files(), ["/a", "/b"]);
});

test("the newer of two edits to one file wins; an untouched copy never does", () => {
  const pc = computer(); const a = pc.open(); a.write("/f", "1"); a.tick();
  const b = pc.open();
  b.write("/f", "2"); b.tick();
  a.write("/other", "x"); a.tick();
  assert.equal(pc.disk().nodes["/f"].content, "2", "a had the old copy and did not edit it");
  a.write("/f", "older"); b.write("/f", "newer"); b.tick(); a.tick();
  assert.equal(pc.disk().nodes["/f"].content, "newer");
});

test("a change that keeps its time (a star) survives the other tab", () => {
  const pc = computer(); const a = pc.open(); a.write("/f", "1"); a.tick();
  const b = pc.open();
  a.put("/f", { ...a.nodes()["/f"], starred: true }); a.tick();
  b.write("/g", "2"); b.tick();
  assert.equal(pc.disk().nodes["/f"].starred, true);
});

test("deleted and renamed files do not come back from a tab that still holds them", () => {
  const pc = computer(); const a = pc.open(); a.write("/del", "1"); a.write("/old", "2"); a.tick();
  const b = pc.open();
  a.remove("/del"); a.rename("/old", "/new"); a.tick();
  b.write("/b", "3"); b.tick();
  assert.deepEqual(pc.files(), ["/b", "/new"]);
  assert.deepEqual(b.paths(), ["/b", "/new"]);
  a.hear(); a.write("/a", "4"); a.tick();
  assert.deepEqual(pc.files(), ["/a", "/b", "/new"]);
});

test("a deletion newer than the other tab's unsaved edit wins, and an edit newer than the deletion wins", () => {
  const pc = computer(); const a = pc.open(); a.write("/x", "1"); a.write("/y", "1"); a.tick();
  const b = pc.open();
  b.write("/x", "edited before the delete");
  a.remove("/x"); a.remove("/y"); a.tick();
  b.write("/y", "edited after the delete");
  b.tick();
  assert.deepEqual(pc.files(), ["/y"]);
});

test("a deleted file can be created again, and an old copy can be restored over a deletion", () => {
  const pc = computer(); const a = pc.open(); a.write("/f", "1"); a.tick();
  const old = a.nodes()["/f"];
  const b = pc.open();
  a.remove("/f"); a.tick(); b.hear();
  b.put("/f", old); b.tick(); // Rewind or a backup: the old time comes with it.
  a.hear();
  assert.equal(a.nodes()["/f"]?.content, "1");
  assert.equal(pc.disk().gone, undefined, "no tombstone for a file that is back");
});

test("restoring an older version of a file is not undone by the merge", () => {
  const pc = computer(); const a = pc.open(); a.write("/f", "v1"); a.tick();
  const v1 = a.nodes()["/f"];
  a.write("/f", "v2"); a.tick();
  const b = pc.open();
  a.put("/f", v1); a.tick();
  b.write("/g", "x"); b.tick();
  assert.equal(pc.disk().nodes["/f"].content, "v1");
});

test("Clear filesystem wins over the other tab, including what it had not saved yet", () => {
  const pc = computer(); const a = pc.open(); a.write("/f", "1"); a.tick();
  const b = pc.open();
  b.write("/pending", "2");
  a.clear(); a.tick();
  b.tick();
  assert.deepEqual(pc.files(), []);
  assert.deepEqual(b.paths(), []);
  b.write("/after", "3"); b.tick(); a.hear();
  assert.deepEqual(a.paths(), ["/after"], "files made after the clear are kept");
});

test("a file restored after a clear, then deleted, stays deleted", () => {
  const pc = computer(); const a = pc.open(); a.write("/f", "1"); a.tick();
  const old = a.nodes()["/f"];
  a.clear(); a.tick();
  assert.equal(pc.disk().gone, undefined, "a clear is one mark, not one per file");
  a.put("/f", old); a.tick();
  const b = pc.open();
  a.remove("/f"); a.tick(); b.write("/g", "2"); b.tick();
  assert.deepEqual(pc.files(), ["/g"]);
});

test("a factory reset heard late does not bring erased files back into the new file system", () => {
  const pc = computer(); const a = pc.open(); a.write("/secret", "1"); a.tick();
  const b = pc.open();
  pc.erase();
  const fresh = pc.open(); fresh.write("/new", "2"); fresh.tick();
  b.erased(); b.hear();
  assert.deepEqual(b.paths(), ["/new"]);
  b.write("/x", "3"); b.tick();
  assert.deepEqual(pc.files(), ["/new", "/x"]);
});

test("a factory reset (the key removed) empties the other tab, which writes nothing back", () => {
  const pc = computer(); const a = pc.open(); a.write("/secret", "1"); a.tick();
  const b = pc.open();
  b.write("/pending", "2");
  pc.erase();
  b.tick();
  assert.equal(pc.disk(), null);
  assert.deepEqual(b.paths(), []);
  a.hear();
  assert.deepEqual(a.paths(), []);
});

test("data saved by the previous build loads unchanged, and its next tab loses nothing", () => {
  const old = JSON.stringify({ state: { nodes: { "/one": node("1"), "/two": { ...node("2"), starred: true } } }, version: 0 });
  const pc = computer(old); const a = pc.open();
  assert.deepEqual(a.nodes(), JSON.parse(old).state.nodes);
  a.write("/three", "3"); a.tick();
  assert.deepEqual(pc.files(), ["/one", "/three", "/two"]);
  assert.equal(pc.disk().nodes["/two"].starred, true);
});

test("a path that is merely missing on disk (an old tab overwrote it) is not treated as deleted", () => {
  const merged = mergeShared({ "/f": node("1", 5) }, { nodes: { "/f": node("1", 5) }, gone: {}, clearedAt: 0 }, { nodes: {}, gone: {}, clearedAt: 0 });
  assert.equal(merged.nodes["/f"].content, "1");
});

test("a save that fails keeps the files and is not mistaken for agreement", () => {
  const pc = computer(); const a = pc.open(); a.write("/keep", "k"); a.tick();
  const b = pc.open();
  pc.setFull(true);
  b.write("/big", "z"); assert.deepEqual(b.flush(), [KEY]);
  pc.setFull(false);
  a.write("/a", "A"); a.tick(); b.hear();
  assert.deepEqual(b.paths(), ["/a", "/big", "/keep"], "the unsaved file is still there");
  b.tick();
  assert.deepEqual(pc.files(), ["/a", "/big", "/keep"]);
});

test("tabs that agree stop writing (no storage-event ping-pong)", () => {
  const pc = computer(); const a = pc.open(), b = pc.open();
  a.write("/a", "A"); a.tick(); b.write("/b", "B"); b.tick();
  a.hear(); a.tick(); b.hear(); b.tick();
  const settled = pc.raw();
  a.hear(); a.tick(); b.hear(); b.tick();
  assert.equal(pc.raw(), settled);
});

test("an open editor follows a change it did not make, and keeps its own unsaved text", () => {
  assert.deepEqual(followFile("old", "old", "theirs"), { seen: "theirs", draft: "theirs" });
  assert.deepEqual(followFile("old", "mine", "theirs"), { seen: "theirs", draft: "mine" });
  assert.deepEqual(followFile("old", "old", undefined), { seen: "old", draft: "old" }, "deleted: untouched, so it is not written back");
});

test("the app is wired to the merge, and the editors use it", () => {
  const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
  const vfs = read("src/kernel/vfs.ts");
  assert.match(vfs, /reconcileSaves\(KEY,/);
  assert.match(vfs, /addEventListener\("storage"/);
  assert.match(vfs, /tabs\.cleared\(\); set\(\{ nodes: \{\} \}\)/);
  assert.match(vfs, /tabs\.changed\(s\.nodes, prev\.nodes\)/);
  for (const app of ["Notes", "IDE"]) {
    const src = read(`src/apps/${app}.tsx`);
    assert.match(src, /followFile\(seen, draft,/);
    assert.match(src, /draft !== seen && vfs\.read/);
  }
});
