/* The window manager, files, jobs, scenes and snapshots, run for real (tests/kernel-harness.mjs). */
import test from "node:test";
import assert from "node:assert/strict";
import { canLoadKernel, loadKernel } from "./kernel-harness.mjs";

const opts = { skip: canLoadKernel ? false : "this Node cannot load .ts files" };
const { useWM, snapGeometry } = canLoadKernel ? await loadKernel("wm") : {};
const wm = () => useWM.getState();
const win = (id) => wm().windows.find((w) => w.id === id);
const fresh = () => useWM.setState({ windows: [], workspaces: 4, activeWorkspace: 1, focused: null, topZ: 10 });

test("reset puts the look back and keeps everything under ai: keys, model, addresses, spend", opts, async () => {
  const { useSettings } = await loadKernel("settings");
  const s = () => useSettings.getState();
  s().setAI("keys", { openai: "k-test" });
  s().setAI("spentUsd", 9);
  s().set("radius", 3);
  const ai = s().ai;
  s().reset();
  assert.deepEqual(s().ai, ai);
  assert.notEqual(s().radius, 3);
});

test("removing the only desktop leaves its windows on it", opts, () => {
  fresh();
  wm().setWorkspaceCount(1);
  const id = wm().open("notes");
  wm().setWorkspaceCount(0);
  assert.equal(wm().workspaces, 1);
  assert.equal(win(id).workspace, 1);
});

test("editing a pinned, tagged file keeps the star and the tags", opts, async () => {
  const { useVFS } = await loadKernel("vfs");
  const v = () => useVFS.getState();
  v().write("/notes/a.md", "x", { appId: "notes", tags: ["home"] });
  v().star("/notes/a.md");
  v().write("/notes/a.md", "xy", { appId: "notes" });
  assert.equal(v().read("/notes/a.md").starred, true);
  assert.deepEqual(v().read("/notes/a.md").tags, ["home"]);
  v().write("/notes/a.md", "xyz", { starred: false, tags: [] });
  assert.equal(v().read("/notes/a.md").starred, false, "a write that says so still wins");
});

test("a job's window on another desktop is brought into view; a pinned one does not move you", opts, async () => {
  const { goTo } = await loadKernel("jobs");
  fresh();
  const id = wm().open("chat");
  wm().setWorkspace(3);
  goTo({ appId: "chat", windowId: id });
  assert.equal(wm().activeWorkspace, 1);
  assert.equal(wm().focused, id);
  wm().togglePin(id);
  wm().setWorkspace(3);
  goTo({ appId: "chat", windowId: id });
  assert.equal(wm().activeWorkspace, 3);
});

test("a scene from desktop 6 restores somewhere reachable when there are 4", opts, async () => {
  const { useScenes } = await loadKernel("scenes");
  fresh();
  wm().setWorkspaceCount(6);
  wm().setWorkspace(6);
  wm().open("notes");
  const scene = useScenes.getState().save("s");
  wm().setWorkspaceCount(4);
  useScenes.getState().restore(scene.id, { replace: true });
  assert.equal(wm().workspaces, 6);
  assert.equal(wm().windows[0].workspace, 6);
  assert.equal(wm().activeWorkspace, 6);
  useScenes.getState().restore(scene.id, { replace: true });
  assert.equal(wm().workspaces, 6);
});

test("a maximized window that was minimized comes back maximized, and still knows its old size", opts, () => {
  for (const back of [(id) => wm().restore(id), (id) => wm().focus(id)]) {
    for (const away of [(id) => wm().minimize(id), () => wm().minimizeAll()]) {
      fresh();
      const id = wm().open("notes");
      const { x, y, w, h } = win(id);
      wm().toggleMaximize(id);
      away(id);
      away(id); // twice must not forget
      back(id);
      assert.equal(win(id).state, "maximized");
      wm().toggleMaximize(id);
      assert.deepEqual([win(id).x, win(id).y, win(id).w, win(id).h], [x, y, w, h]);
      wm().minimize(id);
      back(id);
      assert.equal(win(id).state, "normal");
    }
  }
});

test("focus never stays on a window that cannot be seen", opts, () => {
  fresh();
  const a = wm().open("notes"), b = wm().open("chat");
  wm().minimize(b);
  assert.equal(wm().focused, a, "minimize hands focus to the next window");
  wm().setWorkspace(2);
  assert.equal(wm().focused, null, "nothing is open on desktop 2");
  wm().setWorkspace(1);
  assert.equal(wm().focused, a, "back on desktop 1, its top window");
  wm().sendToWorkspace(a, 3);
  assert.equal(wm().focused, null);
  wm().setWorkspace(3);
  wm().minimizeAll();
  assert.equal(wm().focused, null);
  const c = wm().open("ide");
  wm().close(c);
  assert.equal(wm().focused, null, "closing does not focus a minimized window");
});

test("minimizing a window that is not focused leaves focus alone", opts, () => {
  fresh();
  const a = wm().open("notes"), b = wm().open("chat");
  wm().minimize(a);
  assert.equal(wm().focused, b);
});

test("a reload refits a maximized window to the screen and pulls lost windows back", opts, () => {
  const base = { appId: "notes", title: "n", icon: "notes", z: 1, workspace: 1, createdAt: 0 };
  const saved = {
    workspaces: 2, activeWorkspace: 1, focused: null, topZ: 1,
    windows: [
      { ...base, id: "max", x: 0, y: 40, w: 2560, h: 1300, state: "maximized", restore: { x: 5, y: 60, w: 700, h: 500 } },
      { ...base, id: "lost", x: 20, y: 60, w: 700, h: 500, state: "normal", workspace: 0 },
    ],
  };
  useWM.persist.getOptions().onRehydrateStorage()(saved);
  const { x, y, w, h, restore } = saved.windows[0];
  assert.deepEqual({ x, y, w, h }, { x: snapGeometry("max").x, y: snapGeometry("max").y, w: snapGeometry("max").w, h: snapGeometry("max").h });
  assert.equal(restore.w, 700);
  assert.equal(saved.windows[1].workspace, 1);
});

test("a full disk ends a snapshot with an error, not a wait that never ends", opts, async () => {
  // A transaction that fails at commit ends with "abort" only; no "error" event comes first.
  globalThis.indexedDB = {
    open() {
      const r = {};
      setTimeout(() => {
        r.result = {
          close() {},
          transaction(_stores, mode) {
            const t = { error: new Error("QuotaExceededError"), objectStore: () => ({ put() {}, delete() {}, getAll: () => ({ result: [] }), get: () => ({ result: { vfs: {}, settings: {}, scenes: [], themes: [] } }) }) };
            setTimeout(() => (mode === "readwrite" ? t.onabort?.() : t.oncomplete?.()), 1);
            return t;
          },
        };
        r.onsuccess();
      }, 1);
      return r;
    },
  };
  const { takeSnapshot, restoreSnapshot } = await loadKernel("rewind");
  const settled = (p) => Promise.race([p.then(() => "ok", () => "rejected"), new Promise((r) => { setTimeout(() => r("hung"), 300); })]);
  assert.equal(await settled(takeSnapshot("Manual", { force: true })), "rejected");
  assert.equal(await settled(restoreSnapshot("x")), "rejected");
});

test("a one-time instruction can be taken out of a window's saved args", opts, () => {
  fresh();
  const id = wm().open("console", { args: { start: "claude", path: "/a" } });
  wm().setArgs(id, { start: undefined });
  assert.deepEqual(JSON.parse(JSON.stringify(win(id).args)), { path: "/a" });
});
