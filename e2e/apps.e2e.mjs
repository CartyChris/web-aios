// Opens every app the registry lists, in a real browser, on a desktop and on a phone, and fails
// on a crash, a page error, an empty window or something wider than the screen. A type check
// cannot see any of those.
import assert from "node:assert/strict";
import { launch, test } from "./report.mjs";

const PHONE = { width: 402, height: 874, mobile: true };

/** What the open app looks like, or null while its code is still arriving. */
const surface = (id, phone) => {
  const w = window.__aios.stores.wm.getState().windows.find((x) => x.appId === id);
  const root = phone ? document.querySelector(".app-surface")
    : w && document.querySelector(`[data-window-id="${w.id}"]`);
  if (!root) return null;
  const crashed = root.querySelector("[data-app-crashed]")?.textContent ?? null;
  const drawn = root.querySelectorAll("button, input, textarea, select, canvas, iframe, svg, table, li").length;
  const text = root.innerText.trim().length;
  // One of the framed apps is a single frame, and has drawn once what is in it has loaded.
  const framed = [...root.querySelectorAll("iframe")].some((f) => window.__loadedFrames.has(f) && f.getBoundingClientRect().height > 100);
  if (!crashed && !framed && drawn < 3 && text < 40) return null;
  return { crashed, drawn, text, wide: Math.round(document.documentElement.scrollWidth - innerWidth) };
};

for (const [name, view] of [["desktop", {}], ["phone", PHONE]]) {
  test(`every app opens on a ${name}`, { timeout: 600_000 }, async (t) => {
    const b = await launch(view);
    t.after(() => b.close());
    const p = await b.desktop();
    assert.deepEqual(p.errors, [], "the desktop boots with no page errors");
    await p.shot(`${name}-home`);
    await p.run(() => {
      window.__loadedFrames = new WeakSet();
      document.addEventListener("load", (e) => { if (e.target instanceof HTMLIFrameElement) window.__loadedFrames.add(e.target); }, true);
    });
    const ids = await p.run(() => window.__aios.apps.map((a) => a.id));
    assert.ok(ids.length >= 63, `the registry still lists every app (${ids.length})`);
    const bad = [];
    for (const id of ids) {
      const before = p.errors.length;
      await p.run((app, phone) => { if (phone) window.__aios.bus.emit("app:open", { appId: app }); else window.__aios.open(app); }, id, name === "phone");
      let s = null;
      try { s = await p.until(`${id} to draw something`, surface, [id, name === "phone"], 12_000); } catch (e) { bad.push(`${id}: ${e.message}`); }
      await p.pause(250);
      if (s?.crashed) bad.push(`${id}: crashed: ${s.crashed}`);
      if (s && s.wide > 1) bad.push(`${id}: the page is ${s.wide}px wider than the screen`);
      for (const e of p.errors.slice(before)) bad.push(`${id}: ${e}`);
      await p.shot(`${name}-${id}`);
      await p.run((app) => { const wm = window.__aios.stores.wm.getState(); for (const w of wm.windows.filter((x) => x.appId === app)) wm.close(w.id); }, id);
    }
    assert.deepEqual(bad, [], `${bad.length} problem(s)`);
  });
}

test("a file written on the desktop is still there after a reload", { timeout: 60_000 }, async (t) => {
  const b = await launch();
  t.after(() => b.close());
  const p = await b.desktop();
  const ok = await p.run(() => { window.__aios.stores.vfs.getState().write("/notes/e2e.md", "kept across a reload"); return true; });
  assert.ok(ok);
  await p.pause(1500);
  await p.reload();
  await p.until("the desktop to boot again", () => !!window.__aios);
  assert.equal(await p.run(() => window.__aios.stores.vfs.getState().read("/notes/e2e.md")?.content), "kept across a reload");
});

test("the image optimizer endpoint is off", async () => {
  const { BASE } = await import("./browser.mjs");
  const r = await fetch(new URL("/_next/image?url=%2Ficon-192.png&w=64&q=75", BASE));
  assert.ok(r.status >= 400 && r.status < 500, `answered ${r.status}`);
});
