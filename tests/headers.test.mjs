/* The response headers this app is served with. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("the deployment lets this page ask for the location, which Weather does, and no framed page", () => {
  const all = JSON.parse(read("vercel.json")).headers.find((h) => h.source === "/(.*)").headers;
  assert.match(all.find((h) => h.key === "Permissions-Policy").value, /geolocation=\(self\)/);
  assert.match(read("src/apps/Weather.tsx"), /navigator\.geolocation/);
});
