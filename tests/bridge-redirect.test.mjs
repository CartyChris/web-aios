// The bridge's proxy follows redirects itself, so it must do what a browser does on the way: leave
// behind, at the first site, whatever signs the person in there.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const listen = (handler) => new Promise((ok) => { const s = http.createServer(handler); s.listen(0, "127.0.0.1", () => ok(s)); });

test("a redirect to another site does not carry the first site's sign-in", { timeout: 20_000 }, async (t) => {
  let seen = null, same = null;
  const other = await listen((req, res) => { seen = req.headers; res.end("other"); });
  const first = await listen((req, res) => {
    if (req.url === "/same") { same = req.headers; res.end("same"); return; }
    res.writeHead(302, { location: req.url === "/away" ? `http://127.0.0.1:${other.address().port}/` : "/same" }); res.end();
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-redirect-")), port = 20_000 + Math.floor(Math.random() * 20_000);
  const daemon = spawn(process.execPath, [new URL("../public/web-aios-bridge.mjs", import.meta.url).pathname], {
    cwd: dir, stdio: ["ignore", "pipe", "ignore"],
    env: { ...process.env, WEB_AIOS_BRIDGE_PORTS: String(port), WEB_AIOS_BRIDGE_TOKEN: "test-token-0123456789", WEB_AIOS_BRIDGE_LAN: "1", WEB_AIOS_BRIDGE_ROOT: dir },
  });
  t.after(() => { daemon.kill("SIGKILL"); other.close(); first.close(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  await new Promise((ok) => daemon.stdout.once("data", ok));
  const go = (to) => fetch(`http://127.0.0.1:${port}/proxy`, {
    method: "POST", headers: { "content-type": "application/json", "x-aurora-token": "test-token-0123456789" },
    body: JSON.stringify({ url: `http://127.0.0.1:${first.address().port}${to}`, headers: { Authorization: "Bearer one", Cookie: "sid=1", "X-Api-Key": "two", "X-Kept": "yes" } }),
  }).then((r) => r.text());
  assert.equal(await go("/here"), "same");
  assert.equal(same.authorization, "Bearer one", "the same site still gets it");
  assert.equal(await go("/away"), "other");
  assert.deepEqual([seen.authorization, seen.cookie, seen["x-api-key"], seen["x-kept"]], [undefined, undefined, undefined, "yes"]);
});
