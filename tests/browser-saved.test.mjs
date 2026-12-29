/* Browser tabs after a reload: what is kept, what never is, and what damaged storage turns into. */
import test from "node:test";
import assert from "node:assert/strict";
import { initialTabs, newTab, openTab, patchTab, pushEntry, stepTab, switchTab, currentEntry, activeTab, MAX_TABS } from "../.test-build/browser-tabs.js";
import { saveWindow, restoreTabs, readSavedWindows, dropWindow, wakePage, MAX_SAVED_WINDOWS, SAVED_EACH_SIDE } from "../.test-build/browser-saved.js";

const page = (n, view = "frame", title = `Page ${n}`) => ({ url: `https://x.test/${n}`, view, title, confirmed: true });
const tabWith = (id, ...pages) => pages.reduce(pushEntry, newTab(id));
const ids = () => { let n = 0; return () => `new${++n}`; };
/** Through storage and back, as a reload does it. */
const reload = (w) => readSavedWindows(JSON.parse(JSON.stringify(w)));

test("two tabs, their modes, titles, back and forward lists and the open one come back", () => {
  let s = { tabs: [stepTab(tabWith("a", page(1), page(2, "reader"), page(3)), -1), { ...tabWith("b", page(4, "web")), mode: "web" }], activeId: "b" };
  const r = restoreTabs(reload(saveWindow({}, "w1", s, 5)), "w1", ids());
  assert.deepEqual(r.tabs.map((t) => [t.id, t.mode, t.index, t.entries.map((e) => `${e.view} ${e.title}`)]),
    [["new1", "auto", 1, ["frame Page 1", "reader Page 2", "frame Page 3"]], ["new2", "web", 0, ["web Page 4"]]]);
  assert.equal(r.activeId, "new2");
  assert.equal(r.tabs[1].entries[0].confirmed, false, "a proxied page reports its real address again");
  assert.equal(restoreTabs({}, "w1", ids()), null);
  assert.equal(restoreTabs(reload(saveWindow({}, "w1", s, 5)), "constructor", ids()), null);
});

test("what is only in the address box is not saved, nor an address with a password in it", () => {
  const typed = patchTab(initialTabs("a"), "a", { draft: "my secret" });
  assert.deepEqual(saveWindow({}, "w1", typed, 1), {});
  const s = { tabs: [patchTab({ tabs: [tabWith("a", page(1), { url: "https://me:hunter2@x.test/", view: "web", confirmed: true })], activeId: "a" }, "a", { draft: "my secret" }).tabs[0]], activeId: "a" };
  const text = JSON.stringify(saveWindow({}, "w1", s, 1));
  assert.ok(!/secret|hunter2|draft/.test(text), text);
  assert.equal(currentEntry(restoreTabs(JSON.parse(text).w1 && { w1: JSON.parse(text).w1 }, "w1", ids()).tabs[0]).url, "https://x.test/1");
});

test("typing changes nothing saved; a new page does; a window whose pages are all gone is dropped", () => {
  const s = { tabs: [tabWith("a", page(1))], activeId: "a" }, w = saveWindow({}, "w1", s, 1);
  assert.equal(saveWindow(w, "w1", patchTab(s, "a", { draft: "typing" }), 2), w);
  assert.equal(saveWindow(w, "w1", patchTab(s, "a", tabWith("a", page(1), page(2))), 3).w1.at, 3);
  assert.deepEqual(saveWindow(w, "w1", initialTabs("z"), 4), {});
  assert.deepEqual([dropWindow(w, "w1"), dropWindow(w, "other") === w], [{}, true]);
});

test("the lists are capped around where each tab stands, and only the latest windows are kept", () => {
  const long = tabWith("a", ...Array.from({ length: 80 }, (_, i) => page(i)));
  const s = { tabs: [stepTab(long, -40)], activeId: "a" };
  const t = restoreTabs(reload(saveWindow({}, "w1", s, 1)), "w1", ids()).tabs[0];
  assert.equal(t.entries.length, 2 * SAVED_EACH_SIDE + 1);
  assert.equal(currentEntry(t).url, "https://x.test/39");
  let w = {};
  for (let i = 0; i < 10; i++) w = saveWindow(w, `w${i}`, s, i);
  assert.deepEqual(Object.keys(w).sort(), Array.from({ length: MAX_SAVED_WINDOWS }, (_, i) => `w${10 - MAX_SAVED_WINDOWS + i}`));
});

test("damaged or hostile storage gives fewer tabs, never a bad address or a crash", () => {
  const good = { mode: "auto", index: 0, entries: [{ url: "https://ok.test/", view: "frame", title: "ok" }] };
  const raw = { w: { at: "x", active: 4, tabs: [
    null, 7, { entries: "x" }, { mode: "evil", index: 1e9, entries: good.entries },
    { mode: "web", index: 2, entries: [{ url: "javascript:alert(1)", view: "frame" }, { url: "https://ok.test/2", view: "web", title: 5 }, { url: "data:text/html,x", view: "frame" }, { url: "https://", view: "web" }, { url: "https://ok.test/3", view: "nope" }] },
    ...Array.from({ length: 60 }, () => good),
  ] }, bad: { tabs: [] }, worse: null };
  const r = restoreTabs(readSavedWindows(raw), "w", ids());
  assert.ok(r.tabs.length <= MAX_TABS);
  for (const t of r.tabs) for (const e of t.entries) assert.match(e.url, /^https:\/\/ok\.test\//);
  assert.equal(currentEntry(activeTab(r)).url, "https://ok.test/2");
  for (const v of [null, [], "x", { w: { tabs: {} } }]) assert.deepEqual(readSavedWindows(v), {});
});

test("a cloud tab comes back stopped: looking at it loads nothing, any other page loads", () => {
  let s = openTab(switchTab({ tabs: [tabWith("a", page(1, "cloud"))], activeId: "a" }, "a"), tabWith("b", page(2, "web")));
  const r = restoreTabs(reload(saveWindow({}, "w1", s, 1)), "w1", ids());
  assert.deepEqual(r.tabs.map((t) => wakePage(t)?.url ?? null), [null, "https://x.test/2"]);
  assert.equal(currentEntry(r.tabs[0]).view, "cloud");
});
