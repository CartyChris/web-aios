/* Keys typed in an app must never reach the icons selected on the desktop behind it. */
import test from "node:test";
import assert from "node:assert/strict";
import { desktopOwnsKey, iconToward } from "../.test-build/desktop-keys.js";

/** An element that sits inside whatever `inside` names. */
const el = (inside = [], extra = {}) => ({ closest: (sel) => (sel.split(", ").some((s) => inside.includes(s)) ? {} : null), ...extra });

test("the bare page is the desktop's", () => {
  assert.equal(desktopOwnsKey(el()), true);
  assert.equal(desktopOwnsKey(null), true);
  assert.equal(desktopOwnsKey({}), true, "the document has no closest()");
});

test("a document being written in keeps its own Backspace", () => {
  assert.equal(desktopOwnsKey(el([], { isContentEditable: true })), false);
});

test("anything inside a window, a dialog, a menu or a control keeps its keys", () => {
  for (const s of ["[data-window-id]", "[role=dialog]", "[role=menu]", "input", "textarea", "select", "button"]) {
    assert.equal(desktopOwnsKey(el([s])), false, s);
  }
});

test("arrows go to the nearest icon that way, in line before out of line", () => {
  const icons = [{ id: "a", x: 0, y: 0 }, { id: "b", x: 0, y: 92 }, { id: "c", x: 92, y: 8 }, { id: "d", x: 300, y: 0 }];
  assert.equal(iconToward(icons, "a", "ArrowDown"), "b", "not c, which is a little lower but far to the side");
  assert.equal(iconToward(icons, "a", "ArrowRight"), "c");
  assert.equal(iconToward(icons, "c", "ArrowRight"), "d");
  assert.equal(iconToward(icons, "b", "ArrowUp"), "a");
  assert.equal(iconToward(icons, "a", "ArrowLeft"), null, "nothing that way");
  assert.equal(iconToward(icons, "a", "Enter"), null);
  assert.equal(iconToward(icons, "gone", "ArrowUp"), null);
});

test("two icons on the same spot can both be reached", () => {
  const icons = [{ id: "a", x: 5, y: 5 }, { id: "b", x: 5, y: 5 }];
  assert.equal(iconToward(icons, "a", "ArrowDown"), "b");
  assert.equal(iconToward(icons, "b", "ArrowUp"), "a");
  assert.equal(iconToward(icons, "b", "ArrowDown"), null);
});
