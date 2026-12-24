/** A small gzip reply that inflates to far past the cap is refused without being held in memory. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { canLoadRoutes, loadRoute, upstream } from "./route-harness.mjs";
import { readCapped } from "../.test-build/read-capped.js";

const skip = !canLoadRoutes;

test("readCapped stops pulling at the cap", async () => {
  let pulled = 0, cancelled = false;
  const body = new ReadableStream({ pull(c) { pulled++; c.enqueue(new Uint8Array(1024)); }, cancel() { cancelled = true; } });
  assert.equal(await readCapped(body, 10 * 1024), null);
  assert.ok(cancelled && pulled < 20, `pulled ${pulled}`);
  assert.deepEqual([...(await readCapped(new Response("abc").body, 3))], [97, 98, 99]);
  assert.equal((await readCapped(null, 3)).byteLength, 0);
});

test("proxy, read and mcp stop inflating at their caps", { skip }, async () => {
  const bomb = gzipSync(Buffer.alloc(200 * 1024 * 1024, 0x61));
  const up = await upstream((q, r) => { r.writeHead(200, { "content-type": "text/plain", "content-encoding": "gzip" }); r.end(bomb); });
  let watch;
  try {
    const { NextRequest } = await import("next/server.js");
    const target = `${up.base("big.test")}/b`;
    const enc = encodeURIComponent(target);
    const proxy = await loadRoute("proxy"), read = await loadRoute("read"), mcp = await loadRoute("mcp");
    let peak = 0;
    const before = process.memoryUsage().arrayBuffers;
    watch = setInterval(() => { peak = Math.max(peak, process.memoryUsage().arrayBuffers - before); }, 1);
    const answers = [
      ["proxy", 413, /5 MB/, () => proxy.GET(new NextRequest(`http://os.test/api/proxy?url=${enc}`))],
      ["raw", 413, /5 MB/, () => proxy.GET(new NextRequest(`http://os.test/api/proxy?mode=raw&url=${enc}`))],
      ["read", 400, /4 MB/, () => read.GET(new NextRequest(`http://os.test/api/read?url=${enc}`))],
      ["mcp", 502, /4 MB/, () => mcp.POST(new NextRequest("http://os.test/api/mcp", { method: "POST", headers: { host: "os.test", origin: "http://os.test", "content-type": "application/json" }, body: JSON.stringify({ url: target }) }))],
    ];
    for (const [name, status, message, call] of answers) {
      const res = await call();
      peak = Math.max(peak, process.memoryUsage().arrayBuffers - before);
      assert.equal(res.status, status, name);
      assert.match((await res.json()).error, message, name);
    }
    assert.ok(peak < 100 * 1024 * 1024, `held ${Math.round(peak / 1e6)} MB of a 200 MB body`);
  } finally { clearInterval(watch); up.close(); }
});
