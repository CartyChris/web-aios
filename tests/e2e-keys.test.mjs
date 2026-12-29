/* The key presses the browser checks send: a wrong code is a different key. */
import test from "node:test";
import assert from "node:assert/strict";
import { keyEvent } from "../e2e/browser.mjs";

test("letters, digits and named keys keep their own codes", () => {
  assert.deepEqual(keyEvent("a"), { key: "a", code: "KeyA", vk: 65, text: "a" });
  assert.deepEqual(keyEvent("7"), { key: "7", code: "Digit7", vk: 55, text: "7" });
  assert.deepEqual(keyEvent("Space"), { key: " ", code: "Space", vk: 32, text: " " });
  assert.deepEqual(keyEvent("Delete"), { key: "Delete", code: "Delete", vk: 46, text: undefined });
});

test("punctuation is never sent as Delete, an arrow or another named key", () => {
  for (const c of ".(%&'#$!-?/") assert.deepEqual(keyEvent(c), { key: c, code: "", vk: 0, text: c }, c);
  assert.equal(keyEvent("PageDown").text, undefined, "a name is not typed as text");
});
