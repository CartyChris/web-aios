/* The file system is the biggest saved store, and every note, import, agent step and transcript
 * writes to it. zustand's persist serialises the WHOLE slice on every write, then does a synchronous
 * localStorage write, so with 2.5 MB of files saved, 50 writes blocked a phone-sized profile
 * (CPU 4x slower) for 0.72 to 0.87 s, about 17 ms each (measured 2026-12-22, 3 runs).
 * Settings and windows already save through the batcher (one write once things go quiet); the
 * file system now does too. Two checks: what the batcher does with a burst, and that the three hot
 * stores really use it.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createStore } from "zustand/vanilla";
import { persist, createJSONStorage } from "zustand/middleware";
import { createBatcher } from "../.test-build/batched-storage.js";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

function disk() {
  const m = new Map(); let saves = 0;
  return { backend: { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { saves++; m.set(k, v); }, removeItem: (k) => m.delete(k) }, m, saves: () => saves };
}
const fileStore = (storage) => createStore(persist((set) => ({ nodes: {}, write: (p, c) => set((s) => ({ nodes: { ...s.nodes, [p]: c } })) }), { name: "vfs", storage }));

test("fifty writes through persist and the batcher are one save, holding all fifty", () => {
  const d = disk(); const timers = new Set();
  const store = fileStore(createBatcher(() => d.backend, (fn) => { timers.add(fn); return () => timers.delete(fn); }, () => {}));
  for (let i = 0; i < 50; i++) store.getState().write(`/f${i}`, `x${i}`);
  assert.equal(d.saves(), 0, "nothing is serialised during the burst");
  for (const f of [...timers]) { timers.delete(f); f(); }
  assert.equal(d.saves(), 1);
  assert.equal(Object.keys(JSON.parse(d.m.get("vfs")).state.nodes).length, 50);
});

test("control: the same burst through a plain localStorage storage is fifty saves (what the file system used to do)", () => {
  const d = disk();
  const store = fileStore(createJSONStorage(() => d.backend));
  for (let i = 0; i < 50; i++) store.getState().write(`/f${i}`, `x${i}`);
  assert.equal(d.saves(), 50);
});

for (const [file, key] of [["src/kernel/vfs.ts", "webaios.vfs.v1"], ["src/kernel/settings.ts", "webaios.settings.v1"], ["src/kernel/wm.ts", "webaios.wm.v1"]]) {
  test(`${file} saves through the batched storage`, () => {
    const src = read(file);
    const at = src.indexOf(`name: "${key}"`);
    assert.ok(at > 0, `${key} is persisted in ${file}`);
    const options = src.slice(at, at + 220);
    assert.match(options, /storage: batchedStorage\(\)/);
    assert.doesNotMatch(options, /createJSONStorage/);
  });
}
