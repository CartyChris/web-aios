/** Every range input made by the shared Slider has an accessible name (its visible label), so a screen reader and an
 *  agent reading the page both see "Temperature", not an unnamed slider. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("the shared Slider names its range input with the label it shows", () => {
  const src = readFileSync(new URL("../src/apps/_ui.tsx", import.meta.url), "utf8");
  const slider = src.match(/export function Slider[\s\S]*?\n}\n/);
  assert.ok(slider, "Slider not found in _ui.tsx");
  assert.match(slider[0], /<input type="range" aria-label=\{label\}/);
});
