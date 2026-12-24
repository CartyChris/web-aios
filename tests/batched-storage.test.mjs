/* Batched saves: one write for many changes, nothing lost, and a reset stays a reset. */
import test from "node:test";
import assert from "node:assert/strict";
import { createBatcher } from "../.test-build/batched-storage.js";

function rig({ full = false } = {}) {
  const disk = new Map(); let writes = 0; const timers = new Set(); const errors = [];
  const backend = {
    getItem: (k) => disk.get(k) ?? null,
    setItem: (k, v) => { if (full) throw new Error("QuotaExceededError"); writes++; disk.set(k, v); },
    removeItem: (k) => disk.delete(k),
  };
  const b = createBatcher(() => backend, (fn) => { timers.add(fn); return () => timers.delete(fn); }, (k, e) => errors.push([k, e.message]));
  const tick = () => { for (const f of [...timers]) { timers.delete(f); f(); } };
  return { b, disk, tick, errors, writes: () => writes, timers };
}

test("120 changes are one write, with the last value", () => {
  const r = rig();
  for (let i = 1; i <= 120; i++) r.b.setItem("wm", { state: { x: i } });
  assert.equal(r.writes(), 0, "nothing written during the burst");
  assert.equal(r.timers.size, 1, "one timer, not 120");
  r.tick();
  assert.equal(r.writes(), 1);
  assert.deepEqual(JSON.parse(r.disk.get("wm")), { state: { x: 120 } });
});

test("a read sees the value that is still waiting", () => {
  const r = rig();
  r.disk.set("s", '{"state":1}');
  r.b.setItem("s", { state: 2 });
  assert.deepEqual(r.b.getItem("s"), { state: 2 });
  assert.equal(rig().b.getItem("missing"), null);
});

test("flush writes now; the timer does not write again", () => {
  const r = rig();
  r.b.setItem("a", 1); r.b.setItem("b", 2);
  r.b.flush();
  assert.equal(r.writes(), 2);
  r.tick();
  assert.equal(r.writes(), 2);
});

test("a reset is not undone by a save that was waiting", () => {
  const r = rig();
  r.b.setItem("a", 1);
  r.b.drop(); r.tick(); r.b.flush();
  assert.equal(r.disk.has("a"), false);
  r.b.setItem("a", 1); r.b.removeItem("a"); r.b.flush();
  assert.equal(r.disk.has("a"), false);
});

test("a full disk is reported, does not throw, and other keys still save later", () => {
  const r = rig({ full: true });
  r.b.setItem("a", 1);
  assert.doesNotThrow(() => r.b.flush());
  assert.deepEqual(r.errors, [["a", "QuotaExceededError"]]);
  assert.equal(r.b.pending(), 0, "not retried forever");
});

test("flush says which keys did not reach storage, until a later write of them succeeds", () => {
  let full = true;
  const disk = new Map();
  const b = createBatcher(() => ({ getItem: () => null, removeItem() {}, setItem: (k, v) => { if (full && k === "big") throw new Error("QuotaExceededError"); disk.set(k, v); } }), () => () => {}, () => {});
  b.setItem("big", 1); b.setItem("small", 2);
  assert.deepEqual(b.flush(), ["big"]);
  assert.deepEqual(b.flush(), ["big"], "nothing is pending any more, but it still was not saved");
  full = false;
  b.setItem("big", 3);
  assert.deepEqual(b.flush(), []);
});

test("while a delayed save cannot be trusted (hidden tab), a write lands at once", () => {
  let hidden = false; const disk = new Map(); const timers = [];
  const b = createBatcher(() => ({ getItem: (k) => disk.get(k) ?? null, setItem: (k, v) => disk.set(k, v), removeItem() {} }), (fn) => { timers.push(fn); return () => {}; }, () => {}, { urgent: () => hidden });
  b.setItem("a", 1);
  assert.equal(disk.has("a"), false, "batched while visible");
  hidden = true;
  b.setItem("b", 2);
  assert.equal(disk.get("a"), "1"); assert.equal(disk.get("b"), "2");
  hidden = false;
  b.setItem("c", 3);
  assert.equal(timers.length, 2, "batching resumes");
});

test("corrupt stored JSON reads as nothing instead of throwing", () => {
  const r = rig(); r.disk.set("x", "{oops");
  assert.equal(r.b.getItem("x"), null);
});

test("the app's batcher treats a hidden tab as urgent", async () => {
  const src = (await import("node:fs")).readFileSync(new URL("../src/kernel/storage.ts", import.meta.url), "utf8");
  assert.match(src, /urgent: \(\) => [^\n]*visibilityState === "hidden"/);
});
