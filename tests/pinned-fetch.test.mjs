/** pinnedFetch does what fetch did for the relays (cookies, bodies, compression) while judging
 *  the address it connects to. The third argument, the address rule, is relaxed here only to
 *  reach a local server. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { brotliCompressSync, createGzip, gzipSync } from "node:zlib";
import { pinnedFetch } from "../.test-build/server-guard.js";
import { isPrivateAddress } from "../.test-build/ssrf.js";

const any = () => false;
const PAGE = "<p>a compressed page</p>".repeat(200);

async function serve(handler) {
  const server = createServer(handler);
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  return { url: `http://localhost:${server.address().port}`, close() { server.closeAllConnections(); server.close(); } };
}

test("the two IPv6 forms that carry an IPv4 address past the gate are private", () => {
  for (const ip of ["::ffff:0:127.0.0.1", "::ffff:0:7f00:1", "::ffff:0:a9fe:a9fe", "64:ff9b:1::7f00:1", "64:ff9b:1:ffff::a9fe:a9fe"]) assert.equal(isPrivateAddress(ip), true, ip);
  assert.equal(isPrivateAddress("64:ff9b:2::808:808"), false);
});

test("a private IP literal is refused although nothing looks it up", async () => {
  for (const u of ["http://127.0.0.1:9/", "http://[::1]:9/", "http://169.254.169.254/"]) await assert.rejects(pinnedFetch(u), /private address/, u);
});

test("gzip and brotli replies are decoded and no longer claim to be encoded", async () => {
  let asked = [];
  const s = await serve((q, r) => {
    asked.push(q.headers["accept-encoding"]);
    const br = q.url === "/br";
    const bytes = br ? brotliCompressSync(PAGE) : gzipSync(PAGE);
    r.writeHead(200, { "content-type": "text/html", "content-encoding": br ? "br" : "gzip", "content-length": bytes.length });
    r.end(bytes);
  });
  try {
    for (const path of ["/gz", "/br", "/gz"]) {
      const res = await pinnedFetch(s.url + path, {}, any);
      assert.equal(res.headers.get("content-encoding"), null, path);
      assert.equal(res.headers.get("content-length"), null, path);
      assert.equal(await res.text(), PAGE, path);
    }
    await (await pinnedFetch(`${s.url}/gz`, { headers: { range: "bytes=0-9" } }, any)).body.cancel();
    assert.deepEqual(asked, ["gzip, br", "gzip, br", "gzip, br", "identity"]);
  } finally { s.close(); }
});

test("two Set-Cookie headers stay two, and a binary or string POST body arrives with its length", async () => {
  const s = await serve((q, r) => {
    const chunks = [];
    q.on("data", (c) => chunks.push(c));
    q.on("end", () => {
      r.setHeader("set-cookie", ["a=1; Expires=Wed, 09 Jun 2100 10:18:14 GMT", "b=2; HttpOnly"]);
      r.end(JSON.stringify({ method: q.method, length: q.headers["content-length"], body: Buffer.concat(chunks).toString("hex") }));
    });
  });
  try {
    const sent = new Uint8Array([0, 255, 10, 65]);
    for (const [method, body, hex] of [["POST", sent.buffer, "00ff0a41"], ["PUT", sent, "00ff0a41"], ["DELETE", sent, "00ff0a41"], ["POST", "a=1", "613d31"], ["POST", undefined, ""]]) {
      const res = await pinnedFetch(s.url, { method, body }, any);
      assert.deepEqual(res.headers.getSetCookie(), ["a=1; Expires=Wed, 09 Jun 2100 10:18:14 GMT", "b=2; HttpOnly"]);
      assert.deepEqual(await res.json(), { method, length: String(hex.length / 2), body: hex });
    }
  } finally { s.close(); }
});

test("a reply that cannot be a Response rejects instead of crashing, and a redirect is not followed", async () => {
  let followed = false;
  const s = await serve((q, r) => {
    if (q.url === "/odd") { r.socket.end("HTTP/1.1 999 Request denied\r\ncontent-length: 0\r\n\r\n"); return; }
    if (q.url === "/moved") { r.writeHead(302, { location: "/there" }); r.end(); return; }
    if (q.url === "/empty") { r.writeHead(205, { "content-encoding": "gzip" }); r.end(); return; }
    followed = true; r.end("there");
  });
  try {
    await assert.rejects(pinnedFetch(`${s.url}/odd`, {}, any), /cannot be relayed \(status 999\)/);
    const res = await pinnedFetch(`${s.url}/moved`, {}, any);
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), "/there");
    assert.equal((await pinnedFetch(`${s.url}/empty`, {}, any)).status, 205);
    assert.equal(followed, false);
  } finally { s.close(); }
});

test("an abort or timeout ends the request with the signal's own reason", async () => {
  const s = await serve(() => { /* never answers */ });
  try {
    await assert.rejects(pinnedFetch(s.url, { signal: AbortSignal.timeout(200) }, any), { name: "TimeoutError" });
    await assert.rejects(pinnedFetch(s.url, { signal: AbortSignal.abort() }, any), { name: "AbortError" });
  } finally { s.close(); }
});

test("a compressed event stream arrives piece by piece, and a HEAD claims no encoding", async () => {
  let finish;
  const s = await serve((q, r) => {
    r.writeHead(200, { "content-type": "text/event-stream", "content-encoding": "gzip" });
    if (q.method === "HEAD") return r.end();
    const gz = createGzip();
    gz.pipe(r);
    gz.write("data: first\n\n");
    gz.flush();
    finish = () => gz.end("data: last\n\n");
  });
  try {
    const res = await pinnedFetch(s.url, { signal: AbortSignal.timeout(20000) }, any);
    const reader = res.body.getReader();
    assert.equal(new TextDecoder().decode((await reader.read()).value), "data: first\n\n", "before the server has finished");
    finish();
    assert.equal(new TextDecoder().decode((await reader.read()).value), "data: last\n\n");
    assert.equal((await pinnedFetch(s.url, { method: "HEAD" }, any)).headers.get("content-encoding"), null);
  } finally { s.close(); }
});

test("an old request's timeout does not cut a later one on the same pooled connection", async () => {
  const ports = [];
  const s = await serve((q, r) => { ports.push(q.socket.remotePort); setTimeout(() => r.end("ok"), q.url === "/slow" ? 600 : 0); });
  try {
    assert.equal(await (await pinnedFetch(`${s.url}/fast`, { signal: AbortSignal.timeout(250) }, any)).text(), "ok");
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(await (await pinnedFetch(`${s.url}/slow`, {}, any)).text(), "ok");
    assert.equal(ports[1], ports[0], "control: the connection was reused");
  } finally { s.close(); }
});
