import { test } from "node:test";
import assert from "node:assert/strict";
import { readShimReport, assessPage, looksReadable, chooseFallback, problemFor, BLANK_AFTER_MS, SILENT_AFTER_MS, MIN_TEXT, MIN_IMAGES, READABLE_TEXT, BOT_PATTERN, NEEDS_JS } from "../.test-build/page-health.js";

const meas = (text, imgs = 0, links = 0, snippet = "", media = 0) => ({ text, imgs, links, media, snippet });
const rep = (title, m, status = 200, ageMs = 9000) => ({ title, measure: m, status, ageMs, reported: true });

test("the pinned numbers", () => {
  assert.deepEqual([MIN_TEXT, MIN_IMAGES, BLANK_AFTER_MS, SILENT_AFTER_MS, READABLE_TEXT], [40, 2, 7000, 12000, 300]);
});

test("a shim report is validated: hostile fields are clamped, typed and capped", () => {
  const ok = readShimReport({ type: "aios-web", url: "https://a.example/x", title: "T", m: { t: 12345, i: 4, l: 9, f: 2, s: "  hello \n world " }, st: 200 });
  assert.deepEqual(ok, { url: "https://a.example/x", title: "T", measure: { text: 12345, imgs: 4, links: 9, media: 2, snippet: "hello world" }, status: 200 });
  assert.equal(readShimReport({ type: "aios-web", url: "https://a.example/" }).measure, null, "an older shim sends no measure");
  assert.equal(readShimReport({ type: "other", url: "https://a.example/" }), null);
  assert.equal(readShimReport({ type: "aios-web", url: "javascript:alert(1)" }), null);
  assert.equal(readShimReport({ type: "aios-web", url: 5 }), null);
  assert.equal(readShimReport(null), null);
  const wild = readShimReport({ type: "aios-web", url: "https://a.example/", title: "x".repeat(900), m: { t: "9", i: -5, l: Infinity, s: "y".repeat(900) }, st: 1e12 });
  assert.equal(wild.title.length, 300);
  assert.equal(wild.measure.snippet.length, 200);
  assert.deepEqual([wild.measure.text, wild.measure.imgs, wild.measure.links, wild.status], [0, 0, 0, 999]);
});

test("a page with text is fine; a page still building is loading, not blamed", () => {
  assert.deepEqual(assessPage(rep("Wikipedia", meas(20000, 12, 400))), { state: "ok" });
  assert.deepEqual(assessPage(rep("Hacker News", meas(3896, 2, 200))), { state: "ok" });
  assert.deepEqual(assessPage(rep("x", meas(0, 0, 0), 200, 1000)), { state: "loading" });
  assert.deepEqual(assessPage({ title: "", measure: null, status: 0, ageMs: 500, reported: false }), { state: "loading" });
  assert.deepEqual(assessPage({ title: "", measure: null, status: 0, ageMs: 5000, reported: false }), { state: "loading" });
});

test("a page that stays empty after the wait is blank, with a way forward", () => {
  const a = assessPage(rep("nytimes.com", meas(0, 0, 0), 200, BLANK_AFTER_MS));
  assert.equal(a.state, "problem");
  assert.equal(a.problem.kind, "blank");
  assert.equal(assessPage(rep("nytimes.com", meas(0, 0, 0), 200, BLANK_AFTER_MS - 1)).state, "loading");
  assert.equal(assessPage(rep("A logo page", meas(10, 3, 1), 200, 20000)).state, "ok", "images count as something to look at");
  assert.equal(assessPage(rep("A video page", meas(5, 0, 1, "", 1), 200, 20000)).state, "ok", "an embedded player is something to look at");
  assert.equal(assessPage({ title: "", measure: null, status: 0, ageMs: SILENT_AFTER_MS, reported: false }).problem.kind, "blank");
});

test("bot checks and block pages are named at once, even with some text", () => {
  for (const [title, snippet] of [["Just a moment...", ""], ["", "You've been blocked by network security. If you think"], ["", "Max challenge attempts exceeded. Please refresh the page"], ["Access Denied", ""], ["", "Please verify you are a human to continue"], ["Attention Required! | Cloudflare", ""]]) {
    const a = assessPage(rep(title, meas(154, 0, 3, snippet), 200, 1500));
    assert.equal(a.state, "problem", `${title} / ${snippet}`);
    assert.equal(a.problem.kind, "bot-check");
  }
  assert.equal(assessPage(rep("Welcome", meas(5000, 3, 40, "You have been verified. Nothing to see"))).state, "ok", "long pages are not blamed for a word");
  assert.ok(BOT_PATTERN.test("Pardon Our Interruption"));
});

test("an HTTP error with little text is an error or a bot refusal; one with a full page is left alone", () => {
  assert.equal(assessPage(rep("", meas(120, 0, 2), 403, 1500)).problem.kind, "bot-check");
  assert.equal(assessPage(rep("", meas(120, 0, 2), 429, 1500)).problem.kind, "bot-check");
  assert.equal(assessPage(rep("", meas(120, 0, 2), 500, 1500)).problem.kind, "error");
  assert.equal(assessPage(rep("", meas(9000, 5, 90), 404, 1500)).state, "ok", "a real 404 page with a full site around it");
  const g = assessPage(rep("Error 404 (Not Found)!!1", meas(154, 0, 1), 200, 2000));
  assert.equal(g.problem.kind, "error", "Google's own 404 page, seen in the baseline");
  assert.match(g.problem.detail, /404/);
});

test("what auto mode tries: the person's computer, then readable text, else the panel; never cloud", () => {
  const long = "word ".repeat(200);
  assert.equal(chooseFallback({ bridgeOnline: true, readerText: null }), "computer");
  assert.equal(chooseFallback({ bridgeOnline: false, readerText: long, readerTitle: "An article" }), "reader");
  assert.equal(chooseFallback({ bridgeOnline: false, readerText: "short", readerTitle: "" }), "panel");
  assert.equal(chooseFallback({ bridgeOnline: false, readerText: null }), "panel");
  assert.equal(chooseFallback({ bridgeOnline: false, readerText: "Just a moment... " + "x".repeat(400), readerTitle: "" }), "panel", "the bot check's own text is not worth reading");
  assert.equal(looksReadable("a".repeat(299)), false);
  assert.equal(looksReadable("a".repeat(300)), true);
  assert.equal(problemFor("blank").headline, "This page did not show anything");
});

test("a page that only says it needs JavaScript is neither shown as working nor offered as readable text", () => {
  // What x.com sends to a plain fetch, measured 2026-12-21 (367 characters in all).
  const stub = "X JavaScript is not available. We have detected that JavaScript is disabled in this browser. Please enable JavaScript or switch to a supported browser to continue using x.com. You can see a list of supported browsers in our Help Center. " + "Terms of Service Privacy Policy Cookie Policy ".repeat(2);
  assert.ok(stub.length >= READABLE_TEXT, "long enough that length alone would pass it");
  assert.equal(looksReadable(stub, "X"), false);
  assert.equal(chooseFallback({ bridgeOnline: false, readerText: stub, readerTitle: "X" }), "panel");
  const a = assessPage(rep("X", meas(367, 1, 3, "JavaScript is not available. We have detected that JavaScript is disabled in this browser."), 200, 1200));
  assert.equal(a.state, "problem");
  assert.equal(a.problem.kind, "blank");
  assert.match(a.problem.detail, /JavaScript/);
  // A long article that merely mentions it is left alone.
  const article = "This guide explains how to enable JavaScript in your browser settings. ".repeat(60);
  assert.equal(looksReadable(article, "Guide"), true);
  assert.equal(assessPage(rep("Guide", meas(4000, 3, 40, "This guide explains how to enable JavaScript in your browser settings."), 200, 9000)).state, "ok");
  assert.ok(NEEDS_JS.test("Please enable JavaScript") && !NEEDS_JS.test("I like JavaScript"));
});
