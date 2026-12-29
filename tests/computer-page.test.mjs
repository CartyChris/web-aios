/* Browser "Computer" mode: how a page fetched by the person's computer is prepared. */
import test from "node:test";
import assert from "node:assert/strict";
import { computerSrcdoc, textSrcdoc, readComputerNav, COMPUTER_NAV_KEY } from "../.test-build/computer-page.js";

test("base and shim go first in head, before the page's own tags", () => {
  const out = computerSrcdoc('<html lang="en"><head><base href="/wrong/"><title>T</title></head><body>x</body></html>', "https://example.com/a/b");
  const iBase = out.indexOf('<base href="https://example.com/a/b">');
  assert.ok(iBase > 0 && iBase < out.indexOf('<base href="/wrong/">'), "ours wins: the first <base> is the one browsers use");
  assert.ok(out.indexOf("<script>") < out.indexOf("<title>"));
  assert.match(out, /<meta name="referrer" content="no-referrer">/);
});

test("both lead the document, whatever the page's markup", () => {
  for (const page of ["<html><body>hi</body></html>", "just text", "<!-- <head> --><script>x()</script>", "<script>x()</script><html><head></head></html>"]) {
    const out = computerSrcdoc(page, "https://x.dev/");
    assert.ok(out.startsWith('<!doctype html><base href="https://x.dev/">') && out.endsWith(page), page);
  }
});

test("a hostile final URL cannot break out of the base attribute", () => {
  const out = computerSrcdoc("<head></head>", 'https://x.dev/"><script>alert(1)</script>');
  assert.ok(!out.includes('"><script>alert(1)'));
  assert.match(out, /&quot;&gt;&lt;script&gt;/);
});

test("non-HTML is shown as escaped text", () => {
  const out = textSrcdoc('{"a":"<b>"}', "https://api.x.dev/v1");
  assert.match(out, /<pre>\{"a":"&lt;b&gt;"\}<\/pre>/);
});

test("only well-formed http(s) navigation messages are accepted", () => {
  assert.equal(readComputerNav({ [COMPUTER_NAV_KEY]: "https://example.com/x?y=1" }), "https://example.com/x?y=1");
  for (const bad of [null, "str", {}, { [COMPUTER_NAV_KEY]: "javascript:alert(1)" }, { [COMPUTER_NAV_KEY]: "file:///etc/passwd" }, { [COMPUTER_NAV_KEY]: 42 }, { [COMPUTER_NAV_KEY]: "not a url" }, { [COMPUTER_NAV_KEY]: "https://x/" + "a".repeat(9000) }]) {
    assert.equal(readComputerNav(bad), null, JSON.stringify(bad)?.slice(0, 60));
  }
});

test("the shim only posts messages: no eval, no storage, no parent access beyond postMessage", () => {
  const out = computerSrcdoc("<head></head>", "https://x.dev/");
  const shim = out.slice(out.indexOf("<script>"), out.indexOf("</script>"));
  for (const banned of ["eval(", "localStorage", "parent.document", "top.location", "Function("]) assert.ok(!shim.includes(banned), banned);
  assert.match(shim, /parent\.postMessage/);
});
