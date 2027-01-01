// node lab/contrast.mjs theme from to : words in every app that are too faint to read (WCAG AA), as drawn.
import { launch, serve, stop, say, appOpen, appClose } from "./kit.mjs";
const [theme = "aurora", from = "0", to = "99"] = process.argv.slice(2);
await serve();
const b = await launch({}); const p = await b.desktop();
await p.run((t) => window.__aios.stores.settings.getState().applyTheme(t), theme); await p.pause(900);
const scan = () => {
  const c = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const rgba = (s) => { c.clearRect(0, 0, 1, 1); c.fillStyle = "#000"; c.fillStyle = s; c.fillRect(0, 0, 1, 1); const d = c.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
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
    const layers = []; let op = 1, skip = false;
    for (let x = e; x; x = x.parentElement) {
      const s = getComputedStyle(x);
      if (s.backgroundImage !== "none" && s.backgroundImage.includes("gradient") === false) { skip = true; break; }
      if (s.backgroundImage.includes("gradient")) { skip = true; break; }
      layers.push(rgba(s.backgroundColor)); op *= Number(s.opacity);
      if (layers.at(-1)[3] > 0.99) break;
    }
    if (skip) continue;
    let bg = [...base.slice(0, 3), 1]; for (const l of layers.reverse()) bg = over(l, bg);
    const s = getComputedStyle(e), f = rgba(s.color); f[3] *= op;
    const q = ratio(over(f, bg), bg), px = parseFloat(s.fontSize), big = px >= 24 || (px >= 18.6 && Number(s.fontWeight) >= 700);
    if (q < (big ? 3 : 4.5) - 0.05) { const k = `${e.tagName.toLowerCase()}.${String(e.className).slice(0, 90)}`; const o = out.get(k); if (!o || q < o[0]) out.set(k, [Math.round(q * 100) / 100, t.slice(0, 32), s.opacity]); }
  }
  return [...out].map(([k, v]) => [...v, k]);
};
const ids = (await p.run(() => window.__aios.apps.map((a) => a.id))).slice(+from, +to); let n = 0;
for (const id of ids) {
  await appOpen(p, id); await p.pause(900);
  const bad = await p.run(scan); n += bad.length;
  if (bad.length) say(`${theme} ${id}`, bad.slice(0, 8));
  await appClose(p, id);
}
say(`${theme} total`, n);
await b.close(); stop(); process.exit(0);
