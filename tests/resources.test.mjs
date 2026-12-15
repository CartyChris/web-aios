/* The Resources directory: well-formed, unique, every domain populated, and findable. */
import test from "node:test";
import assert from "node:assert/strict";
import { RESOURCES, DOMAINS, searchResources } from "../.test-build/resources.js";

test("every link is https, parses, and appears once", () => {
  const urls = new Set(), ids = new Set();
  for (const r of RESOURCES) {
    const u = new URL(r.url);
    assert.equal(u.protocol, "https:", r.id);
    assert.ok(!u.username && !u.password && !u.search.includes("ref="), `${r.id}: no credentials or referral codes`);
    assert.ok(!urls.has(r.url), `duplicate url ${r.url}`); urls.add(r.url);
    assert.ok(!ids.has(r.id), `duplicate id ${r.id}`); ids.add(r.id);
    assert.ok(r.blurb.length > 10 && r.blurb.length < 120, `${r.id} blurb length`);
  }
});

test("every domain has at least two resources and every resource a known domain", () => {
  const known = new Set(DOMAINS.map((d) => d.id));
  for (const r of RESOURCES) assert.ok(known.has(r.domain), r.id);
  for (const d of DOMAINS) assert.ok(RESOURCES.filter((r) => r.domain === d.id).length >= 2, d.id);
  assert.ok(RESOURCES.length >= 70);
});

test("search: every word must match, across name, blurb, tags, domain and host", () => {
  assert.deepEqual(searchResources("python docs").map((r) => r.id), ["pydocs"]);
  assert.ok(searchResources("ollama").some((r) => r.id === "ollama-lib"));
  assert.ok(searchResources("", "kids").every((r) => r.domain === "kids"));
  assert.ok(searchResources("mozilla").some((r) => r.id === "mdn"), "matches the hostname");
  assert.deepEqual(searchResources("zzzz-no-match"), []);
});
