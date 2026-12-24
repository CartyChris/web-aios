/**
 * A Browser window that was just made to show a page (web_open with no Browser open, or an "open in Browser"
 * entry) loads it in its first tab. Before, such a window opened on the New tab page with the address typed in
 * and nothing loaded, so an agent saw "The person can see it" while the person saw an empty tab.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { openRequest, OPEN_FRESH_MS } from "../.test-build/browser-tabs.js";

const NOW = 1_800_000_000_000;
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");

test("a window made moments ago returns its http or https start page", () => {
  assert.equal(openRequest({ url: "https://example.com/a?b=1" }, NOW - 5, NOW), "https://example.com/a?b=1");
  assert.equal(openRequest({ url: "http://example.com", nav: NOW, mode: "web" }, NOW, NOW), "http://example.com");
  assert.equal(openRequest({ url: "HTTPS://Example.com" }, NOW - 1000, NOW), "HTTPS://Example.com");
});

test("a window restored from a saved layout does not load its old page", () => {
  assert.equal(openRequest({ url: "https://example.com" }, NOW - OPEN_FRESH_MS, NOW), "https://example.com");
  assert.equal(openRequest({ url: "https://example.com" }, NOW - OPEN_FRESH_MS - 1, NOW), null);
  assert.equal(openRequest({ url: "https://example.com", nav: NOW - 3 * 3600_000 }, NOW - 3 * 3600_000, NOW), null);
});

test("a window with no usable creation time is left alone", () => {
  for (const at of [undefined, NaN, Infinity, NOW + OPEN_FRESH_MS + 1]) {
    assert.equal(openRequest({ url: "https://example.com" }, at, NOW), null, String(at));
  }
});

test("only http and https pages are loaded", () => {
  for (const url of ["javascript:alert(1)", "data:text/html,hi", "file:///etc/passwd", "blob:https://x/1", "ftp://x/y", "//example.com", "example.com", "", "  https://example.com", 5, null, {}]) {
    assert.equal(openRequest({ url }, NOW, NOW), null, String(url));
  }
  assert.equal(openRequest(undefined, NOW, NOW), null);
  assert.equal(openRequest({}, NOW, NOW), null);
});

test("Browser shows that page in its first tab, once per mount", () => {
  const src = read("src/apps/Browser.tsx");
  assert.ok(/import \{[^}]*\bopenRequest\b[^}]*\} from "@\/lib\/browser-tabs"/.test(src), "openRequest is not imported");
  assert.ok(src.includes("if (startShown.current) return;"), "the once-per-mount guard is gone");
  assert.ok(src.includes("const url = openRequest(args, win.createdAt, Date.now());"), "the start page is not asked for");
  assert.ok(src.includes("if (url) setPending({ tabId: tabsState.activeId, url });"), "the start page is not loaded");
});
