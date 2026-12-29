/* The page of today with the Bridge a person already has running: 2.1.0, as it was on 2026-12-29
 * (fixtures/live-2026-12-29), started for real in a temporary folder and spoken to by the page's
 * own code. The pairing must hold, no file may be harmed, and what needs the newer Bridge says so. */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { canLoadKernel, loadKernel } from "./kernel-harness.mjs";
import { syncFolder } from "../.test-build/folder-sync.js";
import { bytesToDataUrl, dataUrlToBytes } from "../.test-build/data-url.js";

const opts = { skip: !canLoadKernel };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oldbridge-")), ws = path.join(dir, "ws");
const TOKEN = "old-bridge-pairing", PORT = 23500 + Math.floor(Math.random() * 1500), base = `http://127.0.0.1:${PORT}`;
const { useBridge, bridgeFetch, bridgeReady, localModelFetch } = canLoadKernel ? await loadKernel("bridge") : {};
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452ff00fe80", "hex");
let web, WEB;
const running = [];
async function start(source, port, root) {
  const file = path.join(root, "daemon.mjs");
  fs.mkdirSync(root, { recursive: true });
  fs.copyFileSync(new URL(source, import.meta.url), file);
  const p = spawn(process.execPath, [file], { env: { PATH: process.env.PATH, HOME: dir, SHELL: "/bin/sh", WEB_AIOS_BRIDGE_PORTS: String(port), WEB_AIOS_BRIDGE_TOKEN: TOKEN, WEB_AIOS_BRIDGE_ROOT: ws, WEB_AIOS_BRIDGE_LAN: "1" }, stdio: ["ignore", "pipe", "inherit"] });
  running.push(p);
  await new Promise((ok, no) => { p.stdout.on("data", (d) => String(d).includes("Pairing token") && ok()); p.on("exit", (c) => no(new Error(`daemon exited ${c}`))); });
}
before(async () => {
  await start("./fixtures/live-2026-12-29/web-aios-bridge.mjs.txt", PORT, path.join(dir, "old"));
  web = http.createServer((q, r) => { if (q.url === "/r") { r.writeHead(302, { location: "/page" }); return r.end(); } r.end(`page ${q.url}`); });
  WEB = await new Promise((ok) => web.listen(0, "127.0.0.1", () => ok(web.address().port)));
  // What the old page saved.
  useBridge?.setState({ base, token: TOKEN });
});
after(() => { for (const p of running) p.kill(); web.close(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
const post = (p, body) => bridgeFetch(p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("the saved pairing keeps working, and the page says the Bridge is older and where the new one is", opts, async () => {
  assert.equal(await useBridge.getState().check(), true);
  const { info, problem, status } = useBridge.getState();
  assert.deepEqual([status, info.version, info.root], ["online", "2.1.0", ws]);
  assert.match(problem, /This bridge is 2\.1\.0\. It keeps working, but .* needs 2\.2\.0.*Download it on the Daemon tab/);
  assert.ok(bridgeReady() && localModelFetch("ollama", "http://localhost:11434/v1"));
  // The browser asks first because of the token header the page now sends here.
  const ask = await fetch(`${base}/health`, { method: "OPTIONS", headers: { origin: "https://web-aios.vercel.app", "access-control-request-method": "GET", "access-control-request-headers": "x-aurora-token", "access-control-request-private-network": "true" } });
  assert.equal(ask.status, 204);
  assert.match(ask.headers.get("access-control-allow-headers"), /x-aurora-token/i);
  assert.equal(ask.headers.get("access-control-allow-origin"), "*");
});

test("files, commands, web pages and terminals work as they did", opts, async () => {
  assert.equal((await post("/write", { path: "a/note.md", content: "caf\u00e9" })).status, 200);
  assert.equal((await (await bridgeFetch("/read?binary=1&path=a/note.md")).json()).content, "caf\u00e9");
  assert.ok((await (await bridgeFetch("/tree?path=a")).json()).entries.some((e) => e.path === "note.md" && e.sha));
  assert.match((await (await post("/exec", { cmd: "ls a" })).json()).stdout, /note\.md/);
  assert.equal(await (await post("/proxy", { url: `http://127.0.0.1:${WEB}/r` })).text(), "page /page");
  const { id } = await (await post("/pty", { cmd: "shell", cols: 80, rows: 24 })).json();
  assert.match(id, /^[0-9a-f]{12}$/);
  assert.equal((await post(`/pty/${id}/input`, { data: "exit\n" })).status, 200);
  assert.equal((await bridgeFetch("/pty")).status, 200);
  assert.equal((await bridgeFetch(`/pty/${id}`, { method: "DELETE" })).status, 200);
});

test("sync: text crosses, pictures are left alone on both sides with the reason, and cross once the Bridge is new", opts, async () => {
  const at = (f) => path.join(ws, "sync", "Web-AIOS", f), log = [];
  fs.mkdirSync(at("."), { recursive: true });
  // The old page sent a picture as the text of its data: URL, and remembered that as in step.
  const url = bytesToDataUrl("sent.png", PNG), hash = async (b) => Buffer.from(await crypto.subtle.digest("SHA-256", b)).toString("hex").slice(0, 32), was = await hash(Buffer.from(url));
  fs.writeFileSync(at("sent.png"), url);
  fs.writeFileSync(at("theirs.png"), PNG);
  fs.writeFileSync(at("theirs.md"), "from the computer");
  const vfs = new Map([["sent.png", url], ["mine.png", url], ["mine.md", "from here"]]);
  let history = { "sent.png": { l: was, r: was } };
  const run = async () => {
    log.length = 0;
    const r = await syncFolder({ fetch: bridgeFetch, local: Object.fromEntries(vfs), read: (f) => vfs.get(f), write: (f, c) => { vfs.set(f, c); }, log: (l) => { log.push(l); } }, "Web-AIOS", history);
    history = r.base;
    return r;
  };
  for (const changed of [2, 0]) {
    assert.equal((await run()).changed, changed);
    assert.ok(log.some((l) => /3 pictures, PDFs and other binary files need Bridge 2\.2 to sync\. Download it on the Daemon tab/.test(l)), log.join("\n"));
  }
  assert.equal(fs.readFileSync(at("mine.md"), "utf8"), "from here");
  assert.equal(vfs.get("theirs.md"), "from the computer");
  assert.equal(fs.readFileSync(at("sent.png"), "utf8"), url);
  assert.ok(fs.readFileSync(at("theirs.png")).equals(PNG) && !vfs.has("theirs.png") && !fs.existsSync(at("mine.png")));

  await start("../public/web-aios-bridge.mjs", PORT + 1, path.join(dir, "new"));
  useBridge.setState({ base: `http://127.0.0.1:${PORT + 1}` });
  assert.equal(await useBridge.getState().check(), true);
  assert.equal(useBridge.getState().problem, null);
  assert.equal((await run()).changed, 3);
  for (const f of ["sent.png", "theirs.png", "mine.png"]) {
    assert.ok(fs.readFileSync(at(f)).equals(PNG), f);
    assert.ok(Buffer.from(dataUrlToBytes(vfs.get(f)).bytes).equals(PNG), f);
  }
  assert.equal((await run()).changed, 0);
});
