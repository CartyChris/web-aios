/* Nothing a person relies on disappears. tests/inventory.json holds the names of every app, tool,
   theme, shortcut, saved store, setting and command; scripts/inventory.mjs reads them from the
   source. A rename counts as a removal: saved data and habits point at the old name. */
import test from "node:test";
import assert from "node:assert/strict";
import { inventory, recorded } from "../scripts/inventory.mjs";

const now = inventory(), was = recorded();

for (const [what, list] of Object.entries(was)) {
  test(`every one of the ${what} that was here is still here`, () => {
    assert.ok(list.length > 0, "the record is not empty");
    assert.deepEqual(list.filter((n) => !now[what]?.includes(n)), [], `gone from ${what}`);
  });
}

test("what is new has been recorded (run: node scripts/inventory.mjs --write)", () => {
  const fresh = Object.entries(now).flatMap(([k, v]) => v.filter((n) => !was[k]?.includes(n)).map((n) => `${k}: ${n}`));
  assert.deepEqual(fresh, []);
});
