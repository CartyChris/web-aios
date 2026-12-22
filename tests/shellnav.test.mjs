/* Three small navigation helpers for the launcher and the command palette,
   and proof that the shell actually uses them. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { matchScore, rankApps, moveGridIndex, isGridKey, SNAP_ZONES } from "../.test-build/shellnav.js";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

const APPS = [
  { id: "calendar", name: "Calendar", description: "Plan your days, with notes for each one" },
  { id: "chat", name: "AIOS Chat", description: "Talk to a model" },
  { id: "snippets", name: "Snippet Notes", description: "Keep small pieces of text" },
  { id: "notes", name: "Notes", description: "Write things down" },
  { id: "files", name: "Files", description: "Browse everything you saved" },
];
const legacy = (q) => APPS.filter((a) => a.name.toLowerCase().includes(q) || a.description.toLowerCase().includes(q) || a.id.includes(q));

test("launcher: the best match comes first, not the first in registry order", () => {
  // Registry order puts Calendar first because its description mentions notes.
  assert.equal(legacy("no")[0].id, "calendar");
  assert.deepEqual(rankApps(APPS, "no").map((a) => a.id), ["notes", "snippets", "calendar"]);
});

test("launcher: the tiers are name, word start, contains, id, description", () => {
  assert.equal(matchScore(APPS[3], "notes"), 100);
  assert.equal(matchScore(APPS[3], "no"), 80);
  assert.equal(matchScore(APPS[1], "chat"), 60);
  assert.equal(matchScore(APPS[0], "alen"), 40);
  assert.equal(matchScore({ id: "calc", name: "Numbers", description: "x" }, "calc"), 30);
  assert.equal(matchScore(APPS[4], "saved"), 10);
  assert.equal(matchScore(APPS[4], "zzzz"), 0);
});

test("launcher: it finds exactly the apps the old filter found", () => {
  for (const q of ["no", "note", "a", "chat", "plan", "zzzz", "files", "SAVED", "  notes "]) {
    const old = legacy(q.trim().toLowerCase()).map((a) => a.id).sort();
    assert.deepEqual(rankApps(APPS, q).map((a) => a.id).sort(), old, `query "${q}"`);
  }
});

test("launcher: an empty query keeps registry order and does not mutate the input", () => {
  const copy = APPS.slice();
  assert.deepEqual(rankApps(APPS, "").map((a) => a.id), APPS.map((a) => a.id));
  assert.deepEqual(rankApps(APPS, "   ").map((a) => a.id), APPS.map((a) => a.id));
  assert.deepEqual(APPS, copy);
  assert.notEqual(rankApps(APPS, ""), APPS);
});

test("launcher: equal matches keep registry order", () => {
  const same = [
    { id: "b", name: "Bee Notes", description: "" },
    { id: "a", name: "Ant Notes", description: "" },
  ];
  assert.deepEqual(rankApps(same, "notes").map((a) => a.id), ["b", "a"]);
});

test("grid: arrows move one cell and never wrap", () => {
  // 7 cells, 3 columns:  0 1 2 / 3 4 5 / 6
  assert.equal(moveGridIndex(2, "ArrowRight", 3, 7), 3);
  assert.equal(moveGridIndex(6, "ArrowRight", 3, 7), 6);
  assert.equal(moveGridIndex(0, "ArrowLeft", 3, 7), 0);
  assert.equal(moveGridIndex(3, "ArrowLeft", 3, 7), 2);
  assert.equal(moveGridIndex(4, "ArrowUp", 3, 7), 1);
  assert.equal(moveGridIndex(1, "ArrowDown", 3, 7), 4);
});

test("grid: up from the first row leaves the grid; down into a short last row lands on its last cell", () => {
  assert.equal(moveGridIndex(1, "ArrowUp", 3, 7), -1);
  assert.equal(moveGridIndex(4, "ArrowDown", 3, 7), 6);
  assert.equal(moveGridIndex(5, "ArrowDown", 3, 7), 6);
  assert.equal(moveGridIndex(6, "ArrowDown", 3, 7), 6);
});

test("grid: Home, End, one column, no cells, a silly column count", () => {
  assert.equal(moveGridIndex(4, "Home", 3, 7), 0);
  assert.equal(moveGridIndex(2, "End", 3, 7), 6);
  assert.equal(moveGridIndex(1, "ArrowDown", 1, 4), 2);
  assert.equal(moveGridIndex(0, "ArrowDown", 0, 4), 1);
  assert.equal(moveGridIndex(0, "ArrowRight", 3, 0), -1);
  assert.equal(moveGridIndex(99, "ArrowLeft", 3, 7), 5);
  assert.ok(isGridKey("ArrowDown") && isGridKey("Home") && !isGridKey("Enter") && !isGridKey("a"));
});

test("palette: every snap zone the window manager knows has one entry with words", () => {
  const union = /export type ZoneId = ([^;]+);/.exec(read("src/lib/zones.ts"))[1];
  const known = [...union.matchAll(/"([a-z]+)"/g)].map((m) => m[1]).sort();
  assert.ok(known.length >= 10);
  assert.deepEqual(SNAP_ZONES.map((z) => z.zone).sort(), known);
  assert.equal(new Set(SNAP_ZONES.map((z) => z.label)).size, SNAP_ZONES.length);
  for (const z of SNAP_ZONES) assert.match(z.label, /^[a-z ]{4,}$/);
});

test("the shell uses them: ranking and arrows in the launcher, snapping in the palette", () => {
  const launcher = read("src/shell/Launcher.tsx");
  assert.match(launcher, /rankApps\(APPS\.filter/);
  assert.match(launcher, /moveGridIndex\(at, e\.key/);
  assert.match(launcher, /onKeyDown=\{onGridKey\}/);
  assert.match(launcher, /e\.key === "ArrowDown"/, "ArrowDown in the search box must reach the first card");
  const palette = read("src/shell/CommandPalette.tsx");
  assert.match(palette, /SNAP_ZONES\.map/);
  assert.match(palette, /wm\.snap\(target, zone\)/);
  assert.match(palette, /const target = wm\.focused/);
});
