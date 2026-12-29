// Opens every app the registry lists, in a real browser, on a desktop and on a phone, and fails
// on a crash, a page error, an empty window, something wider than the screen or a label that
// spills out of its button. A type check cannot see any of those.
import assert from "node:assert/strict";
import { BASE } from "./browser.mjs";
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

/** Every button, tab and chip of the open app whose own words reach past its border: [label, px]. */
const spills = (id, phone) => {
  const w = window.__aios.stores.wm.getState().windows.find((x) => x.appId === id);
  const root = phone ? document.querySelector(".app-surface")
    : w && document.querySelector(`[data-window-id="${w.id}"]`);
  const out = [], seen = { checkOpacity: true, checkVisibilityCSS: true };
  for (const el of root?.querySelectorAll("button, [role=tab], .os-chip") ?? []) {
    const box = el.getBoundingClientRect();
    if (!box.width || !box.height || !el.checkVisibility(seen)) continue;
    // Cut short on purpose, or there only for a screen reader. An inline box clips nothing.
    const clipped = (node) => {
      for (let e = node.parentElement; ; e = e.parentElement) {
        const s = getComputedStyle(e);
        if (e.closest("svg") || (s.display !== "inline" && s.overflowX !== "visible")) return true;
        if (e === el) return false;
      }
    };
    let over = 0;
    const words = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (words.nextNode()) {
      const node = words.currentNode;
      if (!node.data.trim() || !node.parentElement.checkVisibility(seen) || clipped(node)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const r = range.getBoundingClientRect();
      // Upwards and downwards a range is as tall as the font, which is more than a tight line and shows as nothing.
      const slack = parseFloat(getComputedStyle(node.parentElement).fontSize) * 0.3;
      const across = Math.max(box.left - r.left, r.right - box.right), down = Math.max(box.top - r.top, r.bottom - box.bottom);
      if (r.width && (across > 1.5 || down > Math.max(1.5, slack))) over = Math.max(over, across, down);
    }
    if (over) out.push([el.textContent.trim().replace(/\s+/g, " ").slice(0, 60), Math.round(over * 10) / 10]);
  }
  return out;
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
      for (const [label, px] of await p.run(spills, id, name === "phone")) bad.push(`${id} / ${name} / "${label}" / spills out of its box by ${px}px`);
      for (const e of p.errors.slice(before)) bad.push(`${id}: ${e}`);
      await p.shot(`${name}-${id}`);
      await p.run((app) => { const wm = window.__aios.stores.wm.getState(); for (const w of wm.windows.filter((x) => x.appId === app)) wm.close(w.id); }, id);
    }
    assert.deepEqual(bad, [], `${bad.length} problem(s):\n${bad.join("\n")}`); // all of them: a printed array is cut short
  });
}

test("the page has its Content-Security-Policy, and no app needs what it refuses", { timeout: 600_000 }, async (t) => {
  for (const path of ["/", "/vm"]) {
    const { headers } = await fetch(new URL(path, BASE));
    assert.match(headers.get("content-security-policy") ?? "", /frame-ancestors 'self'/, path);
    assert.equal(headers.get("x-frame-options"), "SAMEORIGIN", path);
  }
  const b = await launch();
  t.after(() => b.close());
  const p = await b.desktop();
  // Proof that a refusal is seen at all: the policy allows no <object>.
  await p.run(() => { const o = document.createElement("object"); o.data = "/icon-192.png"; document.body.append(o); setTimeout(() => o.remove(), 500); });
  await p.pause(1000);
  assert.ok(p.refused.some((r) => /object-src/.test(r)), `Chrome reported: ${p.refused.join(" | ") || "nothing"}`);
  p.refused.length = 0;
  const bad = [];
  for (const id of await p.run(() => window.__aios.apps.map((a) => a.id))) {
    await p.run((app) => window.__aios.open(app), id);
    await p.until(`${id} to draw something`, surface, [id, false], 12_000).catch(() => {}); // the sweep above judges that
    await p.pause(250);
    for (const r of p.refused.splice(0)) bad.push(`${id}: ${r}`);
    await p.run((app) => { const wm = window.__aios.stores.wm.getState(); for (const w of wm.windows.filter((x) => x.appId === app)) wm.close(w.id); }, id);
  }
  assert.deepEqual(bad, []);
});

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
  const r = await fetch(new URL("/_next/image?url=%2Ficon-192.png&w=64&q=75", BASE));
  assert.ok(r.status >= 400 && r.status < 500, `answered ${r.status}`);
});
