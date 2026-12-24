/** DNS rebinding against the four relay routes, and Web mode over the pinned connection. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { canLoadRoutes, loadRoute, upstream } from "./route-harness.mjs";

const skip = !canLoadRoutes;
const SID = "abcdefgh12345678";
const next = () => import("next/server.js");

test("a name that answers public to the check and loopback to the connection is refused everywhere", { skip }, async () => {
  const hits = [];
  const up = await upstream((q, r) => { hits.push(q.url); r.setHeader("content-type", "text/plain"); r.end("LOOPBACK-ONLY-SECRET"); });
  try {
    const { NextRequest } = await next();
    const target = `${up.base("rebind.test")}/admin`;
    const enc = encodeURIComponent(target);
    const answers = {
      proxy: await (await loadRoute("proxy")).GET(new NextRequest(`http://os.test/api/proxy?url=${enc}`)),
      read: await (await loadRoute("read")).GET(new NextRequest(`http://os.test/api/read?url=${enc}`)),
      web: await (await loadRoute("web/[sid]/[...path]")).GET(new NextRequest(`http://os.test/api/web/${SID}/http/${target.slice(7)}`)),
      mcp: await (await loadRoute("mcp")).POST(new NextRequest("http://os.test/api/mcp", { method: "POST", headers: { host: "os.test", origin: "http://os.test", "content-type": "application/json" }, body: JSON.stringify({ url: target }) })),
    };
    for (const [name, res] of Object.entries(answers)) {
      assert.ok(res.status >= 400, `${name} answered ${res.status}`);
      assert.doesNotMatch(await res.text(), /LOOPBACK-ONLY-SECRET/, name);
    }
    assert.deepEqual(hits, [], "nothing ever connected");
  } finally { up.close(); }
});

test("Web mode still reads a gzip page, posts a form and keeps a two-cookie login", { skip }, async () => {
  const seen = [];
  const up = await upstream((q, r) => {
    const chunks = [];
    q.on("data", (c) => chunks.push(c));
    q.on("end", () => {
      seen.push({ url: q.url, method: q.method, cookie: q.headers.cookie ?? "", type: q.headers["content-type"], body: Buffer.concat(chunks).toString() });
      if (q.url === "/login") {
        r.writeHead(303, { location: "/home", "set-cookie": ["sid=abc; Path=/; Expires=Wed, 09 Jun 2100 10:18:14 GMT", "who=me; HttpOnly"] });
        return r.end();
      }
      const bytes = gzipSync('<html><head><title>Home</title></head><body><a href="/next">next</a></body></html>');
      r.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip", "content-length": bytes.length });
      r.end(bytes);
    });
  });
  try {
    const { NextRequest } = await next();
    const route = await loadRoute("web/[sid]/[...path]");
    const at = `http://os.test/api/web/${SID}/http/${up.base("site.test").slice(7)}`;
    const login = await route.POST(new NextRequest(`${at}/login`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "user=a&pass=b" }));
    assert.equal(login.status, 303);
    assert.equal(login.headers.get("location"), `${at}/home`);
    assert.deepEqual([seen[0].body, seen[0].type], ["user=a&pass=b", "application/x-www-form-urlencoded"]);
    const jar = login.headers.getSetCookie()[0].split(";")[0];
    const home = await route.GET(new NextRequest(`${at}/home`, { headers: { cookie: jar } }));
    assert.equal(home.status, 200);
    assert.equal(home.headers.get("content-encoding"), null);
    const html = await home.text();
    assert.ok(html.includes(`href="${at}/next"`), "the decoded page was rewritten");
    assert.equal(seen[1].cookie, "sid=abc; who=me");
  } finally { up.close(); }
});
