// Every word in every app can be read: its contrast with what is behind it, as drawn, is at least
// what WCAG AA asks for (4.5:1, or 3:1 for large text). On the dark and on the light first theme;
// THEMES=win95,nord looks at others.
import assert from "node:assert/strict";
import { launch, test } from "./report.mjs";

const THEMES = (process.env.THEMES ?? "aurora,paper").split(",");

/** The words of the front window that are too faint, each once. */
const scan = () => {
  const c = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const seen = new Map();
  const rgba = (s) => {
    if (seen.has(s)) return [...seen.get(s)];
    c.clearRect(0, 0, 1, 1); c.fillStyle = s; c.fillRect(0, 0, 1, 1);
    const d = c.getImageData(0, 0, 1, 1).data, v = [d[0], d[1], d[2], d[3] / 255];
    seen.set(s, v); return [...v];
  };
  const over = (f, g) => [0, 1, 2].map((i) => f[i] * f[3] + g[i] * (1 - f[3])).concat(1);
  const lum = (v) => { const [r, g, b] = v.map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  const base = rgba(getComputedStyle(document.documentElement).getPropertyValue("--bg"));
  const root = [...document.querySelectorAll("[data-window-id]")].at(-1) ?? document.body, out = new Map();
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const n = walk.currentNode, e = n.parentElement, t = n.data.trim();
    if (!t || !e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) || e.closest("canvas, [aria-hidden=true], .code-under, script, style, svg, [disabled], [aria-disabled=true]")) continue;
    const r = e.getBoundingClientRect(); if (r.width < 2 || r.height < 2) continue;
    // Drawn over a picture: what is behind it cannot be read off the page.
    if (document.elementsFromPoint(r.x + r.width / 2, r.y + r.height / 2).some((x) => x.tagName === "CANVAS" || x.tagName === "IMG")) continue;
    const layers = []; let op = 1, skip = false;
    for (let x = e; x; x = x.parentElement) {
      const s = getComputedStyle(x);
      if (s.backgroundImage !== "none") { skip = true; break; }
      layers.push(rgba(s.backgroundColor)); op *= Number(s.opacity);
      if (layers.at(-1)[3] > 0.99) break;
    }
    if (skip) continue;
    let bg = [...base.slice(0, 3), 1]; for (const l of layers.reverse()) bg = over(l, bg);
    const s = getComputedStyle(e), f = rgba(s.color); f[3] *= op;
    const q = ratio(over(f, bg), bg), px = parseFloat(s.fontSize), big = px >= 24 || (px >= 18.6 && Number(s.fontWeight) >= 700);
    if (q < (big ? 3 : 4.5) - 0.05) { const k = `${e.tagName.toLowerCase()}.${String(e.className).slice(0, 90)}`; const o = out.get(k); if (!o || q < o[0]) out.set(k, [Math.round(q * 100) / 100, t.slice(0, 32)]); }
  }
  return [...out].map(([k, v]) => `${v[1]} (${v[0]}:1) ${k}`);
};

for (const theme of THEMES) for (const half of [0, 1]) {
  test(`no word is too faint to read on ${theme}, ${half ? "second" : "first"} half of the apps`, { timeout: 150_000 }, async (t) => {
    const b = await launch();
    t.after(() => b.close());
    const p = await b.desktop();
    await p.run((id) => window.__aios.stores.settings.getState().applyTheme(id), theme);
    const ids = (await p.run(() => window.__aios.apps.map((a) => a.id))).filter((_, i) => i % 2 === half);
    const faint = {};
    for (const id of ids) {
      await p.run((app) => { const wm = window.__aios.stores.wm.getState(); for (const w of wm.windows) wm.close(w.id); window.__aios.open(app); }, id);
      await p.until(`${id} to be drawn`, (app) => {
        const w = window.__aios.stores.wm.getState().windows.find((x) => x.appId === app);
        const root = w && document.querySelector(`[data-window-id="${w.id}"]`);
        return !!root && root.querySelectorAll("button, input, textarea, select, canvas, iframe").length > 2;
      }, [id]);
      // Long enough for the window to be fully opaque and its first answer to be in.
      await p.pause(450);
      const bad = await p.run(scan);
      if (bad.length) faint[id] = bad.slice(0, 6);
    }
    assert.deepEqual(faint, {});
  });
}
