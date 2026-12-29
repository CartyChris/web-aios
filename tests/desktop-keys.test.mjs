/* Keys typed in an app must never reach the icons selected on the desktop behind it. */
import test from "node:test";
import assert from "node:assert/strict";
import { desktopOwnsKey } from "../.test-build/desktop-keys.js";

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
