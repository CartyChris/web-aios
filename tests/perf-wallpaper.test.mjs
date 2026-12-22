/* The wallpaper loop is the only thing that moves on an idle desktop, so its cost is the idle cost.
 * Measured 2026-12-22 (production build, headless Chromium, software canvas, nobody touching the page):
 *   1280x800 desktop: main thread 684 ms busy per second; phone profile (CPU 4x): 979 ms per second,
 *   and opening a chat window took 125 ms against 30 ms with the animation off.
 * Cost grows with pixels drawn per frame and with frames per second. This pins both reductions.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { renderScale, pace, FRAME_MS } from "../.test-build/wallpaper-pace.js";

test("the soft mesh is drawn at half width and height; crisp kinds keep their pixels, capped at 2", () => {
  for (const r of [1, 2, 3]) assert.equal(renderScale("mesh", r), 0.5);
  assert.equal(renderScale("stars", 1), 1);
  assert.equal(renderScale("stars", 2), 2);
  assert.equal(renderScale("stars", 3), 2);
  assert.equal(renderScale("grid", 0), 1, "a missing ratio counts as 1");
});

function run(hz, seconds = 5) {
  const dt = 1000 / hz; let last = -1, drawn = 0, steps = 0;
  for (let t = 1000; t < 1000 + seconds * 1000; t += dt) { const p = pace(last, t); if (p.draw) { drawn++; steps += p.steps; last = t; } }
  return { fps: drawn / seconds, stepsPerSec: steps / seconds };
}

test("on a 60 Hz screen about 20 frames a second are drawn, on 120 Hz about 24 (never more than 25)", () => {
  const a = run(60), b = run(120);
  assert.ok(a.fps >= 19 && a.fps <= 25, `60 Hz drew ${a.fps} a second`);
  assert.ok(b.fps >= 19 && b.fps <= 25, `120 Hz drew ${b.fps} a second`);
  assert.ok(FRAME_MS >= 40, "the floor between drawn frames is at least 40 ms");
});

test("loops that move a fixed amount per frame keep their speed: 60 steps a second whatever the rate", () => {
  for (const hz of [60, 120, 90]) { const r = run(hz); assert.ok(Math.abs(r.stepsPerSec - 60) <= 3, `${hz} Hz gave ${r.stepsPerSec} steps a second`); }
});

test("the first frame is drawn at once, a long gap (tab was hidden) moves things by at most 6 steps", () => {
  assert.deepEqual(pace(-1, 12345), { draw: true, steps: 1 });
  assert.equal(pace(1000, 31000).steps, 6);
});

test("the wallpaper component uses the pace and the scale, and redraws at once after a resize", () => {
  const src = readFileSync(new URL("../src/shell/Wallpaper.tsx", import.meta.url), "utf8");
  assert.match(src, /import \{ pace, renderScale \} from "@\/lib\/wallpaper-pace"/);
  assert.match(src, /renderScale\(kind, window\.devicePixelRatio\)/);
  assert.match(src, /looping \? pace\(drawnAt, t\)/);
  assert.match(src, /d\.vx \* p\.steps/, "particles move by elapsed steps");
  assert.match(src, /drawnAt = -1; \/\/ a resized canvas is blank/, "a resize must not leave a blank canvas for a few frames");
});
