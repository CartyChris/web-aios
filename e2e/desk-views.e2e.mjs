// The desktop's own views: all windows at once, going from window to window, snapping from the
// maximize button, two windows that share an edge, quick settings, today, and light or dark.
import assert from "node:assert/strict";
import { launch, test } from "./report.mjs";
import { openApp, press, reload, says } from "./ai-helpers.mjs";

const LIMIT = { timeout: 90_000 };
async function desk(t, apps = []) {
  const b = await launch({ width: 1440, height: 900 });
  t.after(() => b.close());
  const p = await b.desktop();
  const wins = [];
  for (const a of apps) wins.push(await openApp(p, a));
  return { b, p, wins };
}
const wm = (p) => p.run(() => {
  const s = window.__aios.stores.wm.getState();
  return { focused: s.windows.find((w) => w.id === s.focused)?.appId ?? null, workspace: s.activeWorkspace, windows: s.windows.map(({ appId, x, y, w, h, state, workspace }) => ({ appId, x, y, w, h, state, workspace })) };
});
const middle = (p, sel) => p.run((s) => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, sel);

test("all windows at once: live, apart, and back where they were", LIMIT, async (t) => {
  const { p } = await desk(t, ["notes", "calc", "files"]);
  const before = await wm(p);
  await p.key("E", "ctrl", "shift");
  await p.until("the overview", () => document.querySelectorAll("[data-overview] [data-slot]").length === 3);
  await p.pause(400);
  await p.shot("desk-overview");
  const frames = await p.run(() => [...document.querySelectorAll("[data-window-id]")].map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; }));
  for (let i = 0; i < 3; i++) for (let j = 0; j < i; j++) {
    const [a, b] = [frames[i], frames[j]];
    assert.ok(a[2] <= b[0] || b[2] <= a[0] || a[3] <= b[1] || b[3] <= a[1], "two windows overlap");
  }
  // A press on one goes to it, and the frames return to where the store has them.
  await press(p, "[data-overview] button", "Go to Calculator");
  await p.until("the overview to close", () => !document.querySelector("[data-overview]"));
  await p.pause(450);
  const after = await wm(p);
  assert.equal(after.focused, "calc");
  assert.deepEqual(after.windows, before.windows, "no window was moved by looking");
  const calc = after.windows.find((w) => w.appId === "calc");
  const drawn = await p.run(() => { const s = window.__aios.stores.wm.getState(), e = document.querySelector(`[data-window-id="${s.focused}"]`).getBoundingClientRect(); return [e.x, e.y, e.width, e.height].map(Math.round); });
  assert.deepEqual(drawn, [calc.x, calc.y, calc.w, calc.h]);

  // Keys: close one, and go to another desktop.
  await p.key("E", "ctrl", "shift");
  await p.until("the overview again", () => !!document.activeElement?.dataset.slot);
  await press(p, "[data-overview] button", "Close Calculator");
  await p.until("two windows", () => window.__aios.stores.wm.getState().windows.length === 2);
  await p.run(() => document.querySelector("[data-overview] [data-slot]").focus());
  await p.key("2");
  await p.until("desktop 2", () => window.__aios.stores.wm.getState().activeWorkspace === 2);
  await says(p, "[data-overview]", /No windows on desktop 2/);
  await press(p, "[data-overview] button", /^Desktop 1,/);
  await p.until("desktop 1", () => document.querySelectorAll("[data-overview] [data-slot]").length === 2);
  await p.key("Escape");
  await p.until("the overview to close", () => !document.querySelector("[data-overview]"));
  assert.deepEqual(p.errors, []);
});

test("the window keys show what they go through", LIMIT, async (t) => {
  const { p } = await desk(t, ["notes", "calc", "files"]);
  await p.run(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "`", code: "Backquote", ctrlKey: true, bubbles: true })));
  await p.until("the switcher", () => !!document.querySelector(".switcher-hud"));
  const on = await p.run(() => document.querySelector(".switcher-item[data-on]").textContent);
  const { focused } = await wm(p);
  assert.equal(on, { notes: "Notes", calc: "Calculator", files: "Files" }[focused]);
  await p.until("it to go", () => !document.querySelector(".switcher-hud"));
});

test("resting on maximize offers places, the other half is offered, and a shared edge moves both", LIMIT, async (t) => {
  const { p, wins: [notes] } = await desk(t, ["notes", "files"]);
  await p.run(() => { const s = window.__aios.stores.wm.getState(); s.focus(s.windows.find((w) => w.appId === "notes").id); });
  await p.pause(300);
  const button = await middle(p, `${notes} button[aria-label="Maximize"]`);
  await p.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: button.x, y: button.y });
  await p.until("the snap menu", () => !!document.querySelector("[data-snap-menu]"));
  await p.shot("desk-snap-menu");
  await press(p, "[data-snap-menu] button", "Left half");
  await p.until("the other half to be offered", () => !!document.querySelector("[data-snap-rest]"));
  await p.pause(250);
  await p.shot("desk-snap-rest");
  await press(p, "[data-snap-rest] button", "Files");
  await p.pause(350);
  let { windows } = await wm(p);
  const of = (id) => windows.find((w) => w.appId === id);
  assert.equal(of("notes").x, 0);
  assert.equal(of("notes").x + of("notes").w, of("files").x, "the halves meet");
  assert.equal(of("files").x + of("files").w, 1440);

  const edge = of("files").x, y = of("notes").y + 300;
  // The windows glide to their halves. The edge can be taken once it is where the store has it.
  await p.until("the shared edge to be under the hand", (x, yy) => getComputedStyle(document.elementFromPoint(x, yy)).cursor === "e-resize" || getComputedStyle(document.elementFromPoint(x, yy)).cursor === "w-resize", [edge - 1, y]);
  await p.drag(edge - 1, y, edge + 160, y);
  await p.until("the edge to move", (was) => window.__aios.stores.wm.getState().windows.find((w) => w.appId === "notes").w !== was, [edge]);
  await p.pause(200);
  ({ windows } = await wm(p));
  assert.ok(Math.abs(Math.abs(of("notes").w - edge) - 161) < 4, `the edge followed the hand: ${of("notes").w}`);
  assert.equal(of("notes").x + of("notes").w, of("files").x, "and both still meet");
  assert.equal(of("files").x + of("files").w, 1440);
  assert.deepEqual(p.errors, []);
});

test("quick settings change the desktop at once, and today shows what the Calendar has", LIMIT, async (t) => {
  const { p } = await desk(t);
  assert.equal(await p.run(() => document.documentElement.dataset.scheme), "dark");
  await press(p, 'button[aria-label="Quick settings"]');
  await press(p, "[data-quick-settings] button", "Dark");
  await p.until("a light desktop", () => document.documentElement.dataset.scheme === "light");
  await p.shot("desk-quick-light");
  await press(p, "[data-quick-settings] button", "Do not disturb");
  await p.run(() => window.__aios.bus.emit("notify", { title: "Not now" }));
  await p.pause(500);
  assert.equal(await p.run(() => document.querySelector("[data-live-toasts]")?.textContent.includes("Not now") ?? false), false, "nothing pops up");
  assert.ok(await p.run(() => window.__aios.stores.wm.getState().notifications.some((n) => n.title === "Not now")), "and it is in the list");
  await press(p, "[data-quick-settings] button", "Dark");
  await p.until("the dark theme from before", () => window.__aios.stores.settings.getState().themeId === "aurora");
  await p.key("Escape");

  await reload(p);
  assert.equal(await p.run(() => window.__aios.stores.settings.getState().dnd), true, "it is kept");
  await press(p, 'button[title$="Show today"]');
  await says(p, "[data-today-panel]", /Nothing planned\./);
  await p.shot("desk-today");
  assert.deepEqual(p.errors, []);
});

test("the dock lists an app's windows, wherever they are", LIMIT, async (t) => {
  const { p } = await desk(t, ["notes"]);
  await p.run(() => {
    const wm = window.__aios.stores.wm.getState(), s = window.__aios.stores.settings.getState();
    if (!s.dockApps.includes("notes")) s.set("dockApps", [...s.dockApps, "notes"]);
    const first = wm.windows[0], second = wm.open("notes", { title: "Second notes", icon: first.icon, size: { w: 500, h: 400 } });
    wm.sendToWorkspace(second, 3);
  });
  const icon = '[data-dock] [data-app-id="notes"]';
  await p.until("the icon", (s) => !!document.querySelector(s), [icon]);
  const at = await middle(p, icon);
  await p.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y - 200 });
  await p.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
  await p.until("both windows listed", () => document.querySelectorAll(".dock-peek [data-go]").length === 2);
  await says(p, ".dock-peek", /desktop 3/);
  await p.pause(200);
  await p.shot("dock-windows");
  // Into the list, without it closing on the way.
  const row = await p.run(() => { const r = [...document.querySelectorAll(".dock-peek [data-go]")].find((x) => /desktop 3/.test(x.textContent)).getBoundingClientRect(); return { x: r.x + 40, y: r.y + r.height / 2 }; });
  await p.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: row.x, y: row.y });
  await p.pause(400);
  for (const type of ["mousePressed", "mouseReleased"]) await p.send("Input.dispatchMouseEvent", { type, x: row.x, y: row.y, button: "left", clickCount: 1 });
  await p.until("desktop 3", () => window.__aios.stores.wm.getState().activeWorkspace === 3);
  await p.until("the list to go", () => !document.querySelector(".dock-peek"));
  // The same with the keyboard: up from the icon, and Escape goes back to it.
  await p.run((s) => document.querySelector(s).focus(), icon);
  await p.key("ArrowUp");
  await p.until("the cursor in the list", () => document.activeElement?.closest(".dock-peek") !== null);
  await p.key("Escape");
  await p.until("the cursor on the icon", (s) => document.activeElement === document.querySelector(s) && !document.querySelector(".dock-peek"), [icon]);
  assert.deepEqual(p.errors, []);
});
