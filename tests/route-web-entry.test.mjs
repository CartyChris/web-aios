/** /api/web?u= without a session gets its own cookie jar path, not one every visitor shares. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { canLoadRoutes, loadRoute, upstream } from "./route-harness.mjs";

test("a quick look gets a fresh session id; a given one is kept", { skip: !canLoadRoutes }, async () => {
  const { GET } = await loadRoute("web");
  const { NextRequest } = await import("next/server.js");
  const sid = (q) => /\/api\/web\/([^/]+)\//.exec(GET(new NextRequest(`http://os.test/api/web?u=https%3A%2F%2Fa.test%2F${q}`)).headers.get("location"))[1];
  assert.match(sid(""), /^[0-9a-f]{32}$/);
  assert.notEqual(sid(""), sid(""));
  assert.equal(sid("&s=abcdefgh12345678"), "abcdefgh12345678");
});

/** The route's 25 seconds pass in 100 ms here. */
async function hurried(run) {
  const real = globalThis.setTimeout;
  globalThis.setTimeout = (f, ms, ...a) => real(f, ms === 25_000 ? 100 : ms, ...a);
  try { return await run(); } finally { globalThis.setTimeout = real; }
}

test("Web mode waits 25 seconds for an answer to begin, and as long as it takes for the rest", { skip: !canLoadRoutes }, async () => {
  const up = await upstream((q, r) => {
    if (q.url === "/never") return;
    r.writeHead(200, { "content-type": "video/mp4", "content-length": "10" });
    let n = 0;
    const t = setInterval(() => { r.write("x"); if (++n === 10) { clearInterval(t); r.end(); } }, 30);
  });
  try {
    const { GET } = await loadRoute("web/[sid]/[...path]");
    const { NextRequest } = await import("next/server.js");
    const get = (p) => hurried(() => GET(new NextRequest(`http://os.test/api/web/abcdefgh1/${up.base("site.test").replace("://", "/")}/${p}`)));
    assert.equal((await (await get("v.mp4")).text()).length, 10);
    const never = await get("never");
    assert.equal(never.status, 502);
    assert.match(await never.text(), /did not answer within 25 seconds/);
  } finally { up.close(); }
});

test("Web mode keeps a Secure cookie off the plain http address", { skip: !canLoadRoutes }, async () => {
  let got;
  const up = await upstream((q, r) => { got = q.headers.cookie; r.end("ok"); });
  try {
    const { GET } = await loadRoute("web/[sid]/[...path]");
    const { NextRequest } = await import("next/server.js");
    const jar = encodeURIComponent(JSON.stringify({ "site.test": { id: { v: "secret", s: 1 }, lang: { v: "en" } } }));
    await GET(new NextRequest(`http://os.test/api/web/abcdefgh1/${up.base("site.test").replace("://", "/")}/`, { headers: { cookie: `wj=${jar}` } }));
    assert.equal(got, "lang=en");
  } finally { up.close(); }
});
