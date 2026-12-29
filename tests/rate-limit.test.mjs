import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { callerOf, overLimit, limited } from "../.test-build/rate-limit.js";

const from = (ip) => new Headers({ "x-forwarded-for": ip });

test("lets the limit through, refuses the next, and starts again a minute later", () => {
  const t = 1_000_000;
  for (let i = 0; i < 3; i++) assert.equal(overLimit("a", "g", 3, t), 0);
  assert.equal(overLimit("a", "g", 3, t + 10_000), 50);
  assert.equal(overLimit("b", "g", 3, t + 10_000), 0, "another address has its own count");
  assert.equal(overLimit("a", "h", 3, t + 10_000), 0, "another group has its own count");
  assert.equal(overLimit("a", "g", 3, t + 60_000), 0);
});

test("takes the first forwarded address, and an IPv6 network as one caller", () => {
  assert.equal(callerOf(from("1.2.3.4, 5.6.7.8")), "1.2.3.4");
  assert.equal(callerOf(from("2001:db8:1:2:3:4:5:6")), callerOf(from("2001:db8:1:2:9:9:9:9")));
  assert.notEqual(callerOf(from("2001:db8:1:2:3:4:5:6")), callerOf(from("2001:db8:1:3:3:4:5:6")));
  assert.equal(callerOf(from("2001:db8::a:1:2:3")), callerOf(from("2001:db8::b:1:2:3")), "a shortened address is still in its /64");
  assert.equal(callerOf(from("2001:db8::1")), callerOf(from("2001:db8:0:0:9::")));
  assert.notEqual(callerOf(from("2001:db8:0:1::1")), callerOf(from("2001:db8::1")));
  assert.equal(callerOf(from("::1")), "0:0:0:0");
  assert.equal(callerOf(from("::ffff:1.2.3.4")), "::ffff:1.2.3.4");
  assert.equal(callerOf(new Headers()), "unknown");
});

test("limits only the public deployment, and answers 429 with a wait", async () => {
  const was = process.env.VERCEL;
  try {
    delete process.env.VERCEL;
    for (let i = 0; i < 200; i++) assert.equal(limited(from("9.9.9.9"), "ai"), null);
    process.env.VERCEL = "1";
    for (let i = 0; i < 120; i++) assert.equal(limited(from("9.9.9.9"), "ai"), null);
    const res = limited(from("9.9.9.9"), "ai");
    assert.equal(res.status, 429);
    assert.ok(Number(res.headers.get("retry-after")) >= 1);
    assert.match((await res.json()).error, /Too many requests/);
  } finally { if (was === undefined) delete process.env.VERCEL; else process.env.VERCEL = was; }
});

test("every API route asks the limiter", () => {
  const routes = readdirSync("src/app/api", { recursive: true }).filter((f) => f.endsWith("route.ts"));
  assert.ok(routes.length >= 12);
  for (const f of routes) assert.match(readFileSync(`src/app/api/${f}`, "utf8"), /(limited|mustWait)\(req\.headers, "/, f);
});
