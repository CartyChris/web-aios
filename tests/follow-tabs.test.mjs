/* Two tabs used to erase each other's settings, chats and tasks: every store saves its whole
 * state, so the tab holding the older copy wrote it back (an API key added in one tab was gone
 * after a theme change in the other). A "tab" here is the real persist middleware, the real
 * batcher and the real lib/follow-tabs.ts over one disk. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createStore } from "zustand/vanilla";
import { persist, createJSONStorage } from "zustand/middleware";
import { createBatcher } from "../.test-build/batched-storage.js";
import { follow, mergeTabs } from "../.test-build/follow-tabs.js";

const KEY = "store";
const chat = (id, ...turns) => ({ id, title: id, turns: turns.map((t) => ({ id: t })), updatedAt: 1 });

/** One computer: a disk, and tabs that open on it. */
function computer(defaults, { batched = false, options = {}, persistOptions = {}, followed = true } = {}) {
  const m = new Map(); let writes = 0, ids = 0;
  const backend = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { writes++; m.set(k, v); }, removeItem: (k) => m.delete(k) };
  function open() {
    const timers = new Set(), looks = new Map();
    const batcher = createBatcher(() => backend, (fn) => { timers.add(fn); return () => timers.delete(fn); }, () => {}, { reconcile: (k, v) => looks.get(k)?.(k, v) });
    const store = createStore(persist((set) => ({ ...structuredClone(defaults), set: (p) => set(p) }), { name: KEY, storage: batched ? batcher : createJSONStorage(() => backend), ...persistOptions }));
    const opts = typeof options === "function" ? options() : options;
    const hear = followed ? follow(store, opts, { read: (k) => backend.getItem(k), newId: () => `w${++ids}`, ...(batched ? { beforeWrite: (k, fn) => looks.set(k, fn) } : {}) }) : () => false;
    return {
      store, opts, get: () => store.getState(), set: (p) => store.getState().set(p),
      /** The browser delivers a "storage" event. */
      hear,
      /** The batch timer fires. */
      tick: () => { for (const f of [...timers]) { timers.delete(f); f(); } },
    };
  }
  return { open, m, writes: () => writes, disk: () => JSON.parse(m.get(KEY)).state };
}
const withAi = { themeId: "aurora", accent: null, ai: { model: "m", keys: {} } };
const addKey = (t, k, v) => t.set({ ai: { ...t.get().ai, keys: { ...t.get().ai.keys, [k]: v } } });

for (const batched of [false, true]) {
  const kind = batched ? "batched" : "plain";
  test(`${kind}: an API key added in one tab survives a theme change in another, event or no event`, () => {
    for (const heard of [true, false]) {
      const pc = computer(withAi, { batched }), a = pc.open(), b = pc.open();
      addKey(a, "openai", "sk-fake"); a.tick();
      if (heard) b.hear();
      b.set({ themeId: "paper" }); b.tick();
      assert.deepEqual([pc.disk().ai.keys, pc.disk().themeId], [{ openai: "sk-fake" }, "paper"]);
      assert.deepEqual(b.get().ai.keys, { openai: "sk-fake" }, "and the tab that saved now has the key too");
    }
  });

  test(`${kind}: control, without follow() the key is lost`, () => {
    const pc = computer(withAi, { batched, followed: false }), a = pc.open(), b = pc.open();
    addKey(a, "openai", "sk-fake"); a.tick();
    b.set({ themeId: "paper" }); b.tick();
    assert.deepEqual(pc.disk().ai.keys, {});
  });

  test(`${kind}: hearing another tab never writes, and leaves alone what is not saved`, () => {
    const pc = computer({ ...withAi, connections: {} }, { batched, persistOptions: { partialize: ({ themeId, accent, ai }) => ({ themeId, accent, ai }) } });
    const a = pc.open(), b = pc.open();
    const live = { x: "session" };
    b.set({ connections: live }); b.tick();
    addKey(a, "openai", "sk-fake"); a.tick();
    const before = pc.writes();
    assert.equal(b.hear(), true); b.tick();
    assert.equal(a.hear(), false, "nothing new for the tab that wrote it"); a.tick();
    assert.equal(b.hear(), false); b.tick();
    assert.equal(pc.writes(), before);
    assert.equal(b.get().connections, live);
    assert.equal(typeof b.get().set, "function");
    assert.equal(b.get().ai.keys.openai, "sk-fake");
  });
}

test("a change still waiting to be written is kept when another tab's arrives, and both reach the disk", () => {
  const pc = computer(withAi, { batched: true }), a = pc.open(), b = pc.open();
  addKey(b, "groq", "gsk-fake"); // waiting in b
  addKey(a, "openai", "sk-fake"); a.tick();
  b.hear();
  assert.deepEqual(b.get().ai.keys, { groq: "gsk-fake", openai: "sk-fake" });
  b.tick(); a.hear();
  assert.deepEqual(pc.disk().ai.keys, { groq: "gsk-fake", openai: "sk-fake" });
  assert.deepEqual(a.get().ai.keys, { groq: "gsk-fake", openai: "sk-fake" });
});

test("the same field changed in both: the tab writing later wins; clearing a value counts as a change", () => {
  const pc = computer(withAi, { batched: true }), a = pc.open(), b = pc.open();
  a.set({ themeId: "one", accent: "red" }); b.set({ themeId: "two" }); a.tick(); b.tick(); a.hear();
  assert.deepEqual([pc.disk().themeId, a.get().themeId, pc.disk().accent], ["two", "two", "red"]);
  a.set({ accent: null }); a.tick(); b.hear();
  assert.equal(b.get().accent, null);
});

test("a task added in each tab: both stay; a deleted one stays deleted; order changes come across", () => {
  const pc = computer({ tasks: [] }), a = pc.open(), b = pc.open();
  const add = (t, id) => t.set({ tasks: [...t.get().tasks, { id, title: id, tags: [] }] });
  const ids = (t) => t.get().tasks.map((x) => x.id);
  add(a, "a1"); add(b, "b1"); a.hear();
  assert.deepEqual([ids(a), ids(b), pc.disk().tasks.map((t) => t.id)], [["a1", "b1"], ["a1", "b1"], ["a1", "b1"]]);
  a.set({ tasks: a.get().tasks.filter((t) => t.id !== "a1") });
  add(b, "b2"); a.hear(); add(a, "a2"); b.hear(); // b wrote without hearing of the delete first
  assert.deepEqual([ids(a), ids(b)], [["b1", "b2", "a2"], ["b1", "b2", "a2"]]);
  a.set({ tasks: [...a.get().tasks].reverse() }); b.hear();
  assert.deepEqual(ids(b), ["a2", "b2", "b1"]);
  const untouched = b.get().tasks[2];
  a.set({ tasks: a.get().tasks.map((t) => (t.id === "b2" ? { ...t, title: "new" } : t)) }); b.hear();
  assert.equal(b.get().tasks[2], untouched, "an item nobody changed is the same object, so it is not drawn again");
});

test("chats: one made in each tab, both stay; the open one is each tab's own; a turn in each both stay", () => {
  const pc = computer({ threads: [], activeId: null }, { options: { own: ["activeId"] } });
  const a = pc.open(), b = pc.open();
  a.set({ threads: [chat("A", "a1")], activeId: "A" });
  b.hear();
  assert.equal(b.get().activeId, null, "b does not jump to a's chat");
  b.set({ threads: [chat("B", "b1"), ...b.get().threads], activeId: "B" });
  a.hear();
  assert.deepEqual([a.get().threads.map((t) => t.id), a.get().activeId, b.get().activeId], [["B", "A"], "A", "B"]);
  const say = (t, id, turn) => t.set({ threads: t.get().threads.map((x) => (x.id === id ? { ...x, turns: [...x.turns, { id: turn }] } : x)) });
  say(a, "A", "a2"); say(b, "A", "b2"); a.hear();
  assert.deepEqual(a.get().threads.find((t) => t.id === "A").turns.map((t) => t.id), ["a1", "a2", "b2"]);
});

test("a chat deleted in one tab stays deleted when the other, which still holds it, saves", () => {
  for (const heard of [true, false]) {
    const pc = computer({ threads: [chat("X", "x1"), chat("Y")] }), a = pc.open(), b = pc.open();
    a.set({ threads: a.get().threads.filter((t) => t.id !== "X") });
    if (heard) b.hear();
    b.set({ threads: [chat("N"), ...b.get().threads] }); a.hear();
    for (const t of [a, b]) assert.deepEqual(t.get().threads.map((x) => x.id), ["N", "Y"]);
    assert.deepEqual(pc.disk().threads.map((x) => x.id), ["N", "Y"]);
  }
});

test("the conversation a reply is streaming into is neither dropped nor replaced by an older copy", () => {
  const pc = computer({ threads: [chat("T", "q1"), chat("U")] }, { options: () => { const live = new Set(); return { live, held: (id) => live.has(id) }; } });
  const a = pc.open(), b = pc.open();
  b.opts.live.add("T");
  b.set({ threads: b.get().threads.map((t) => (t.id === "T" ? { ...t, turns: [...t.turns, { id: "q2" }] } : t)) });
  // A copy without the question, written by a tab that had not seen it.
  pc.m.set(KEY, JSON.stringify({ state: { threads: [chat("T", "q1", "other"), chat("U")] }, version: 0 })); b.hear();
  assert.deepEqual(b.get().threads[0].turns.map((t) => t.id).sort(), ["other", "q1", "q2"]);
  a.hear(); a.set({ threads: [] }); b.hear();
  assert.deepEqual(b.get().threads.map((t) => t.id), ["T"], "the other chat goes, this one stays");
  b.set({ threads: b.get().threads.map((t) => ({ ...t, turns: [...t.turns, { id: "reply" }] }) ) }); b.opts.live.clear(); a.hear();
  assert.ok(a.get().threads[0].turns.some((t) => t.id === "reply"));
});

test("an erase, another version's state and damaged text change nothing here", () => {
  const pc = computer(withAi), a = pc.open();
  addKey(a, "openai", "sk-fake");
  const mine = a.get();
  pc.m.delete(KEY); assert.equal(a.hear(), false);
  for (const raw of ["{oops", "null", "[]", '{"state":[1],"version":0}', JSON.stringify({ state: { themeId: "x" }, version: 7 })]) {
    pc.m.set(KEY, raw); assert.equal(a.hear(), false, raw);
  }
  assert.equal(a.get(), mine);
  a.set({ themeId: "paper" });
  assert.deepEqual([pc.disk().themeId, pc.disk().ai.keys.openai], ["paper", "sk-fake"]);
});

test("what another tab saved goes through the store's own checks; `load` replaces them for a live tab", () => {
  const merge = (p, c) => ({ ...c, runs: (p?.runs ?? []).filter((r) => r?.id).map((r) => ({ ...r, status: "stopped" })) });
  const live = computer({ runs: [] }, { persistOptions: { merge }, options: { load: (p, c) => ({ ...c, ...p }) } });
  const checked = computer({ runs: [] }, { persistOptions: { merge } });
  for (const [pc, status] of [[live, "running"], [checked, "stopped"]]) {
    const a = pc.open(), b = pc.open();
    a.set({ runs: [{ id: "r", status: "running" }] }); b.hear();
    assert.equal(b.get().runs[0].status, status);
  }
});

test("a subscriber that saves while another tab's change goes in is saved", () => {
  const pc = computer({ due: 0, log: [] }), a = pc.open(), b = pc.open();
  b.store.subscribe((s) => { if (s.due && !s.log.length) b.set({ log: ["done"] }); });
  a.set({ due: 5 }); b.hear();
  assert.deepEqual(pc.disk(), { due: 5, log: ["done"] });
});

/* Writes cross when one tab saves before it has heard of the other's: what it reads is the old text.
 * `late` runs `fn` with the disk hidden from that tab, then lets its write land last. */
function late(pc, before, fn) {
  const now = pc.m.get(KEY); pc.m.set(KEY, before); fn();
  assert.notEqual(pc.m.get(KEY), now);
}
test("a write that had not seen this tab's last one does not undo it, and is answered once", () => {
  const add = (t, id) => t.set({ tasks: [...t.get().tasks, { id }] }), ids = (l) => l.map((x) => x.id).sort();
  const pc = computer({ tasks: [{ id: "old" }], theme: "a" }), a = pc.open(), b = pc.open();
  add(a, "a1"); b.hear(); add(b, "b1"); a.hear();
  const before = pc.m.get(KEY);
  a.set({ tasks: [...a.get().tasks.filter((t) => t.id !== "old"), { id: "a2" }] });
  late(pc, before, () => { add(b, "b2"); b.set({ theme: "b" }); });
  assert.deepEqual(ids(pc.disk().tasks), ["a1", "b1", "b2", "old"], "a's addition and deletion are gone from the disk");
  const n = pc.writes();
  a.hear(); b.hear(); a.hear(); b.hear();
  assert.equal(pc.writes(), n + 1, "one answer, and no answer to that");
  for (const l of [pc.disk().tasks, a.get().tasks, b.get().tasks]) assert.deepEqual(ids(l), ["a1", "a2", "b1", "b2"]);
  assert.equal(a.get().theme, "b");
});
test("a tab still running the version before this one cannot take a key away", () => {
  const pc = computer(withAi); pc.m.set(KEY, JSON.stringify({ state: withAi, version: 0 }));
  const a = pc.open(); addKey(a, "openai", "sk-fake");
  pc.m.set(KEY, JSON.stringify({ state: { ...withAi, themeId: "paper" }, version: 0 })); a.hear();
  assert.deepEqual([pc.disk().ai.keys.openai, pc.disk().themeId, a.get().themeId], ["sk-fake", "paper", "paper"]);
});
test("only the last twelve writes are named, and nothing breaks past that", () => {
  const pc = computer({ tasks: [], n: 0 }), a = pc.open(), b = pc.open();
  b.set({ tasks: [{ id: "b" }] }); a.hear();
  for (let i = 1; i <= 40; i++) a.set({ n: i });
  assert.equal(JSON.parse(pc.m.get(KEY)).past.length, 12);
  const n = pc.writes(); b.hear();
  assert.deepEqual([b.get().n, b.get().tasks.length, pc.writes()], [40, 1, n]);
});

test("mergeTabs: lists whose items cannot be told apart are one value", () => {
  assert.deepEqual(mergeTabs([1, 2], [1, 2], [2, 1]), [2, 1]);
  assert.deepEqual(mergeTabs([1, 2], [1, 3], [2, 1]), [1, 3]);
  assert.deepEqual(mergeTabs(["a", "a"], ["a", "a", "b"], ["a", "a"]), ["a", "a", "b"]);
  assert.deepEqual(mergeTabs(["chat"], ["chat", "ide"], ["notes", "chat"]), ["notes", "chat", "ide"]);
  assert.deepEqual(mergeTabs(["chat"], ["ide", "chat"], ["chat", "notes"]), ["ide", "chat", "notes"]);
  assert.deepEqual(mergeTabs([{ url: "u", n: 1 }], [{ url: "u", n: 1 }], [{ url: "v" }, { url: "u", n: 2 }]), [{ url: "v" }, { url: "u", n: 2 }]);
});

/* Every saved store either follows the other tabs or is here, with the reason. */
const ALONE = {
  "webaios.vfs.v1": "files merge by path and time (lib/vfs-merge.ts)",
  "webaios.wm.v1": "a tab's windows are its own",
  "webaios.arcade.v1": "game", "webaios.chess.v1": "game", "webaios.solitaire.v1": "game", "webaios.sudoku.v1": "game", "webaios.words.v1": "game", "webaios.eggs.v1": "game", "webaios.petlife.v1": "game",
  "webaios.modelcatalog.v1": "a cache",
  "webaios.loop.v1": "a few switches", "webaios.console.v1": "a folder and a font size",
  "webaios.operatorlink.v1": "whether this tab answers agents", "webaios.bridgesync.v1": "what this tab last synced",
  "webaios.atlas.v1": "the open Atlas window keeps its own copy and saves it whole",
};
test("every saved store follows the other tabs, or says why not", () => {
  const src = new URL("../src/", import.meta.url), found = [];
  for (const f of readdirSync(src, { recursive: true })) {
    if (!/\.tsx?$/.test(f)) continue;
    const text = readFileSync(new URL(f.replaceAll("\\", "/"), src), "utf8");
    for (const s of text.matchAll(/const (\w+) = create<[\s\S]*?\n\s*persist\([\s\S]*?\n\);/g)) {
      const name = /name: "(webaios\.[\w.]+)"/.exec(s[0])?.[1] ?? (s[0].includes("GGUF_STORE_KEY") ? "webaios.gguf.v1" : "");
      assert.ok(name, `${f}: ${s[1]} has a name`);
      found.push(name);
      assert.equal(new RegExp(`\\nfollowTabs\\(${s[1]}[,)]`).test(text), !(name in ALONE), `${name} in ${f}`);
    }
  }
  assert.ok(found.length >= 40, `found ${found.length} stores`);
  for (const name of Object.keys(ALONE)) assert.ok(found.includes(name), `${name} still exists`);
});
