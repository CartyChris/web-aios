/* The overview's geometry, and snapping windows beside each other. */
import test from "node:test";
import assert from "node:assert/strict";
import { arrange, neighbour, placeSets } from "../.test-build/overview.js";
import { remainder, sharing } from "../.test-build/snap.js";

const AREA = { x: 0, y: 160, w: 1280, h: 560 };
const box = (id, x, y, w, h) => ({ id, x, y, w, h });
const apart = (a, b) => a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;

test("no two windows overlap, all fit, and each keeps its shape", () => {
  let seed = 7;
  const rnd = (n) => { seed = (seed * 16807) % 2147483647; return seed % n; };
  for (let n = 1; n <= 24; n++) {
    const boxes = Array.from({ length: n }, (_, i) => box(`w${i}`, rnd(900), 40 + rnd(400), 320 + rnd(900), 240 + rnd(420)));
    const s = arrange(boxes, AREA);
    assert.equal(s.length, n, `${n} windows`);
    for (const a of s) {
      const b = boxes.find((x) => x.id === a.id);
      assert.ok(a.x >= AREA.x - 1 && a.y >= AREA.y - 1 && a.x + a.w <= AREA.x + AREA.w + 1 && a.y + a.h <= AREA.y + AREA.h + 1, `${n}: ${JSON.stringify(a)} is inside`);
      assert.ok(a.scale <= 1 && Math.abs(a.w / a.h - b.w / b.h) < 0.12);
      for (const o of s) if (o !== a) assert.ok(apart(a, o), `${n}: ${a.id} and ${o.id}`);
    }
  }
});

test("windows side by side stay in that order, and one window is not blown up", () => {
  const s = arrange([box("b", 700, 50, 500, 400), box("a", 20, 50, 500, 400)], AREA);
  assert.ok(s.find((x) => x.id === "a").x < s.find((x) => x.id === "b").x);
  assert.equal(arrange([box("a", 0, 0, 400, 300)], AREA)[0].w, 400);
  assert.deepEqual(arrange([], AREA), []);
});

test("arrow keys go to the window that is there", () => {
  const s = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([c, r]) => ({ ...box(`${c}${r}`, c * 300, r * 300, 200, 200), scale: 1 }));
  assert.deepEqual(["right", "down", "left", "up"].map((k) => neighbour(s, "00", k)), ["10", "01", null, null]);
  assert.equal(neighbour(s, "11", "left"), "01");
  assert.equal(neighbour(s, "gone", "left"), "00");
});

test("the offered places fill the work area without a seam, whatever its size", () => {
  for (const area of [{ x: 0, y: 40, w: 1367, h: 701 }, { x: 47, y: 40, w: 1919, h: 1003 }, { x: 0, y: 40, w: 900, h: 600 }]) {
    for (const set of placeSets(area)) {
      assert.equal(set.places.reduce((n, p) => n + p.rect.w * p.rect.h, 0), area.w * area.h, `${set.id} at ${area.w}`);
      for (const p of set.places) for (const q of set.places) if (p !== q) assert.ok(apart(p.rect, q.rect));
    }
  }
  assert.ok(!placeSets({ x: 0, y: 0, w: 900, h: 600 }).some((s) => s.id === "thirds"));
});

test("what is left beside a snapped window, and nothing beside one in a corner", () => {
  const [halves, wide, , quarters] = placeSets(AREA), rect = (s, i) => s.places[i].rect;
  assert.deepEqual(remainder(AREA, rect(halves, 0)), rect(halves, 1));
  assert.deepEqual(remainder(AREA, rect(halves, 1)), rect(halves, 0));
  assert.deepEqual(remainder(AREA, rect(wide, 0)), rect(wide, 1));
  assert.equal(remainder(AREA, rect(quarters, 0)), null);
  assert.equal(remainder(AREA, AREA), null);
});

test("only windows laid out against an edge move with it", () => {
  const me = box("me", 0, 40, 640, 700);
  const others = [box("beside", 640, 40, 640, 700), box("under", 0, 748, 640, 200), box("far", 700, 40, 500, 700), box("barely", 641, 700, 600, 700), me];
  assert.deepEqual(sharing(me, others, "e"), ["beside"]);
  assert.deepEqual(sharing(me, others, "s"), ["under"]);
  assert.deepEqual(sharing(me, others, "w"), []);
});
