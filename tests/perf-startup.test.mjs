/* What a phone downloads before the desktop can be tapped, and what must not be part of it.
 *
 * Measured 2026-12-22 (production build, 375x812, CPU 4x slower, 1.6 Mbit/s, 150 ms): the desktop
 * is usable when the last first-load script has arrived plus about 200 ms, so every byte the first
 * screen does not need is time the person waits. The pet (about 50 KB), the command palette, the
 * launcher and the shortcut sheet are not needed to draw the first screen.
 *
 * Two layers. The source layer always runs: it walks the STATIC import graph from the desktop shell
 * (a dynamic import() is not an edge) and fails when a lazy part is imported again. The build layer
 * reads a production build and skips cleanly when there is none (run `npm run build` first).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, statSync, readdirSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { firstLoad } from "../scripts/first-load.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (p) => readFileSync(join(root, p), "utf8");

function resolve(from, spec) {
  let base;
  if (spec.startsWith("@/")) base = join(root, "src", spec.slice(2));
  else if (spec.startsWith(".")) base = normalize(join(dirname(from), spec));
  else return null;
  for (const ext of ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]) { const p = base + ext; if (existsSync(p) && statSync(p).isFile()) return p; }
  return null;
}
const IMPORT = /^\s*(import|export)\s+(?!type\b)(?:[^;]*?\s+from\s+)?["']([^"']+)["']/gm;
function staticGraph(entry) {
  const seen = new Map([[entry, null]]);
  const queue = [entry];
  while (queue.length) {
    const f = queue.shift();
    for (const m of readFileSync(f, "utf8").matchAll(IMPORT)) { const r = resolve(f, m[2]); if (r && !seen.has(r)) { seen.set(r, f); queue.push(r); } }
  }
  return seen;
}
const graph = staticGraph(join(root, "src/shell/Desktop.tsx"));
const rel = (p) => p.slice(root.length);
const chain = (p) => { const out = []; for (let f = p; f; f = graph.get(f)) out.push(rel(f)); return out.join(" <- "); };

test("the walk sees the lazy-parts file and the desktop (sanity: it can find what IS imported)", () => {
  const files = [...graph.keys()].map(rel);
  assert.ok(files.includes("src/shell/lazy-parts.tsx"), "Desktop reaches the lazy parts file");
  assert.ok(files.includes("src/kernel/lazypart.tsx"));
  assert.ok(files.includes("src/shell/Dock.tsx"));
});

const LAZY = [
  ["src/shell/pets.tsx", "the pet (drawn only when switched on)"],
  ["src/kernel/pets.ts", "the pet catalogue"],
  ["src/shell/CommandPalette.tsx", "the command palette (opens on a key press)"],
  ["src/shell/Launcher.tsx", "the launcher (opens on a key press)"],
  ["src/shell/AiosChat.tsx", "the assistant (fetched on first use, or when the browser is idle)"],
  ["src/shell/AiosChatPanel.tsx", "the assistant's panel"],
  ["src/shell/ShortcutSheet.tsx", "the shortcut sheet (opens on a key press)"],
  ["src/shell/ShaderWallpaper.tsx", "the shader wallpapers (fetched when one is chosen)"],
  ["src/lib/wallpaper-shaders.ts", "the shaders"],
  ["src/shell/PinPicker.tsx", "the pin picker (opens from a menu)"],
  ["src/shell/Overview.tsx", "all windows at once (opens on a key press)"],
  ["src/shell/QuickSettings.tsx", "quick settings (opens from the top bar)"],
  ["src/shell/SnapMenu.tsx", "the snap menu"],
];
for (const [file, what] of LAZY) {
  test(`startup does not statically import ${what}`, () => {
    const hit = [...graph.keys()].find((f) => rel(f) === file);
    assert.equal(hit, undefined, hit && `imported at startup via ${chain(hit)}`);
  });
}

test("every lazy part is loaded with import(), and the shell asks for them after the first screen", () => {
  const parts = read("src/shell/lazy-parts.tsx");
  for (const f of ["./CommandPalette", "./Launcher", "./ShortcutSheet", "./pets"]) assert.ok(parts.includes(`import("${f}")`), `${f} is a dynamic import`);
  assert.match(read("src/shell/Desktop.tsx"), /preloadShellParts\(\)/, "Desktop preloads the parts when the browser is idle");
  assert.match(read("src/shell/lazy-parts.tsx"), /whenIdle\(/, "the preload waits for idle time");
  assert.match(read("src/shell/lazy-parts.tsx"), /PRELOAD_DELAY_MS = 4000/, "and for a few seconds, so it does not compete with the first taps");
});

test("the pet is only fetched when it is switched on", () => {
  const parts = read("src/shell/lazy-parts.tsx");
  assert.match(parts, /useSettings\(\(s\) => s\.petVisible\)/);
  assert.match(parts, /on \? <Pets \/> : null/);
});

test("whenIdle uses the idle callback where there is one and a timer in Safari", async () => {
  const src = read("src/kernel/idle.ts");
  assert.match(src, /requestIdleCallback/);
  assert.match(src, /setTimeout\(fn, 300\)/, "a timer fallback for browsers with no requestIdleCallback");
  assert.match(src, /cancelIdleCallback/);
});

// ── the build layer ───────────────────────────────────────────────────────────────────────────
// PERF_BUILD_ROOT points the build layer at another build (the lead uses it to prove the tests fail on the old one).
const buildRoot = process.env.PERF_BUILD_ROOT ?? root;
const built = firstLoad(buildRoot);
const skip = built ? false : "no production build here (run `npm run build`)";

test("first-load scripts do not contain the pet, the palette or the launcher", { skip }, () => {
  const MARKERS = [["Play fetch", "the pet"], ["Type a command, app, theme or file", "the command palette"], ["Search apps…", "the launcher"]];
  const all = readdirSync(join(buildRoot, ".next/static/chunks")).filter((f) => f.endsWith(".js")).map((f) => ({ f, t: readFileSync(join(buildRoot, ".next/static/chunks", f), "utf8") }));
  const first = new Set(built.scripts.map((s) => s.url.split("/").pop()));
  for (const [marker, what] of MARKERS) {
    const where = all.filter((c) => c.t.includes(marker)).map((c) => c.f);
    assert.ok(where.length > 0, `${what} is somewhere in the build (the marker check can find it)`);
    const early = where.filter((f) => first.has(f));
    assert.deepEqual(early, [], `${what} is in a first-load script: ${early.join(", ")}`);
  }
});

test("the first-load JavaScript stays under its ceiling", { skip }, () => {
  // 2026-12-22 baseline on commit 2ff759a: 320,841 B gzip (17 scripts). The ceiling only moves down.
  const CEILING_GZ = Number(process.env.FIRST_LOAD_CEILING_GZ ?? 300_000);
  assert.ok(built.jsGz <= CEILING_GZ, `first-load JS is ${built.jsGz} B gzip, ceiling ${CEILING_GZ}`);
});
