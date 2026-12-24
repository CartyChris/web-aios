/** What the relay routes answer on the OS's own origin: nothing that can run there, and nothing
 *  another website can make a visitor's browser ask for. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { canLoadRoutes, loadRoute, upstream } from "./route-harness.mjs";
import { INERT_CSP, isSameOrigin, refusePost, relayedType } from "../.test-build/relay-guard.js";

const skip = !canLoadRoutes;
const OWN = { host: "os.test", origin: "http://os.test", "content-type": "application/json" };

test("only inert types are passed through, rebuilt so a second type cannot ride along", () => {
  assert.equal(relayedType("application/json; charset=utf-8"), "application/json; charset=utf-8");
  assert.equal(relayedType("IMAGE/PNG"), "image/png");
  for (const t of ["text/html", "image/svg+xml", "application/xml", "text/javascript", "application/xhtml+xml", "", null]) {
    assert.equal(relayedType(t), "text/plain; charset=utf-8", String(t));
  }
  assert.equal(relayedType("text/plain, text/html"), "text/plain; charset=utf-8");
  assert.equal(relayedType("text/plain;x=1, text/html"), "text/plain");
});

test("a POST is ours only as JSON from a page of this site", () => {
  const h = (o) => new Headers(o);
  assert.equal(refusePost(h(OWN)), null);
  assert.equal(refusePost(h({ "sec-fetch-site": "same-origin", "content-type": "application/json; charset=utf-8" })), null);
  assert.equal(refusePost(h({ ...OWN, "content-type": "text/plain" })).status, 415);
  assert.equal(refusePost(h({ ...OWN, origin: "http://evil.test" })).status, 403);
  assert.equal(refusePost(h({ "content-type": "application/json" })).status, 403, "no Origin and no Sec-Fetch-Site");
  assert.equal(isSameOrigin(h({ ...OWN, "sec-fetch-site": "cross-site" })), false);
  assert.equal(isSameOrigin(h({ ...OWN, "sec-fetch-site": "same-site" })), false);
  assert.equal(isSameOrigin(h({ host: "internal:3000", "x-forwarded-host": "os.test", origin: "https://os.test" })), true);
  assert.equal(isSameOrigin(h({ host: "os.test", origin: "null" })), false);
});

test("/api/proxy?mode=raw never serves a third party's document as one of ours", { skip }, async () => {
  const up = await upstream((q, r) => {
    const svg = q.url.startsWith("/svg");
    r.writeHead(q.url === "/missing" ? 404 : 200, { "content-type": svg ? "image/svg+xml" : "text/html" });
    r.end("<script>alert(localStorage)</script>");
  });
  try {
    const { GET } = await loadRoute("proxy");
    const { NextRequest } = await import("next/server.js");
    for (const path of ["/page", "/svg", "/missing"]) {
      const res = await GET(new NextRequest(`http://os.test/api/proxy?mode=raw&url=${encodeURIComponent(up.base("site.test") + path)}`));
      assert.equal(res.status, path === "/missing" ? 404 : 200);
      assert.equal(res.headers.get("content-type"), "text/plain; charset=utf-8", path);
      assert.equal(res.headers.get("content-security-policy"), INERT_CSP, path);
      assert.equal(res.headers.get("x-content-type-options"), "nosniff", path);
      assert.equal(res.headers.get("content-disposition"), "attachment", path);
      assert.equal(await res.text(), "<script>alert(localStorage)</script>", "the app still reads the bytes");
    }
  } finally { up.close(); }
});

test("/api/mcp relays only same-site JSON, and only answers as JSON or an event stream", { skip }, async () => {
  const seen = [];
  const up = await upstream((q, r) => {
    seen.push(q.url);
    const type = q.url === "/html" ? "text/html" : q.url === "/sse" ? "text/event-stream" : "application/json";
    r.writeHead(200, { "content-type": type, "mcp-session-id": "s-1" });
    r.end(q.url === "/sse" ? "data: {\"result\":1}\n\n" : "{\"result\":1}");
  });
  try {
    const { POST } = await loadRoute("mcp");
    const { NextRequest } = await import("next/server.js");
    const call = (path, headers) => POST(new NextRequest("http://os.test/api/mcp", { method: "POST", headers, body: JSON.stringify({ url: up.base("mcp.test") + path, body: "{}" }) }));

    const form = await call("/html", { host: "os.test", origin: "http://evil.test", "content-type": "text/plain" });
    assert.equal(form.status, 403);
    assert.equal((await call("/html", { ...OWN, "content-type": "text/plain" })).status, 415);
    assert.deepEqual(seen, [], "a refused request reaches nobody");

    const html = await call("/html", OWN);
    assert.equal(html.headers.get("content-type"), "text/plain; charset=utf-8");
    assert.equal(html.headers.get("content-security-policy"), INERT_CSP);
    assert.equal(html.headers.get("x-content-type-options"), "nosniff");
    const json = await call("/json", OWN);
    assert.equal(json.headers.get("content-type"), "application/json");
    assert.equal(json.headers.get("mcp-session-id"), "s-1");
    assert.deepEqual(await json.json(), { result: 1 });
    assert.equal((await call("/sse", OWN)).headers.get("content-type"), "text/event-stream");
  } finally { up.close(); }
});
