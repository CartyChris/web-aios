/** /api/web?u= without a session gets its own cookie jar path, not one every visitor shares. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { canLoadRoutes, loadRoute } from "./route-harness.mjs";

test("a quick look gets a fresh session id; a given one is kept", { skip: !canLoadRoutes }, async () => {
  const { GET } = await loadRoute("web");
  const { NextRequest } = await import("next/server.js");
  const sid = (q) => /\/api\/web\/([^/]+)\//.exec(GET(new NextRequest(`http://os.test/api/web?u=https%3A%2F%2Fa.test%2F${q}`)).headers.get("location"))[1];
  assert.match(sid(""), /^[0-9a-f]{32}$/);
  assert.notEqual(sid(""), sid(""));
  assert.equal(sid("&s=abcdefgh12345678"), "abcdefgh12345678");
});
