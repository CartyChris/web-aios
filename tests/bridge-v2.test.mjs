/* Bridge 2.0: terminals, the proxy, local models and the Wisp relay, run for real.
 *
 * Two daemons: A with the default local-network guard, B with WEB_AIOS_BRIDGE_LAN=1 so
 * it may reach the test's own servers on 127.0.0.1. Fake agents on PATH report whether
 * they got a terminal and which arguments, the way a real CLI would see them. */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";
import { mkdtempSync, writeFileSync, chmodSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { BRIDGE_DAEMON_SOURCE } from "../.test-build/bridge-daemon-source.js";
import { isPrivateAddress } from "../.test-build/ssrf.js";

const dir = mkdtempSync(join(tmpdir(), "bridge2-"));
const bin = join(dir, "bin");
const TOKEN = "t0ken-v2-tests";
const base = 19000 + Math.floor(Math.random() * 1500);
const PORT_A = base, PORT_B = base + 1;
const procs = [];
let web, echo, ollama, WEB_PORT, ECHO_PORT, OLLAMA_PORT;

const listen = (srv) => new Promise((r) => srv.listen(0, "127.0.0.1", () => r(srv.address().port)));

async function startDaemon(port, extraEnv) {
  const p = spawn(process.execPath, ["--import", join(dir, "dns.mjs"), join(dir, "daemon.mjs")], {
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, SHELL: "/bin/sh", WEB_AIOS_BRIDGE_PORTS: String(port), WEB_AIOS_BRIDGE_TOKEN: TOKEN, WEB_AIOS_BRIDGE_ROOT: join(dir, "ws"), ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });
  procs.push(p);
  let out = "";
  await new Promise((res, rej) => {
    p.stdout.on("data", (d) => { out += d; if (out.includes("Pairing token")) res(); });
    p.on("exit", (c) => rej(new Error(`daemon exited ${c}`)));
    setTimeout(() => rej(new Error("daemon did not start")), 8000);
  });
  return out;
}

let bannerA = "";
before(async () => {
  mkdirSync(bin);
  // Node by a link, not by its folder: a real claude lives beside it on a Mac with Homebrew.
  symlinkSync(process.execPath, join(bin, "node"));
  // A terminal agent that says whether it got a real terminal and which arguments.
  writeFileSync(join(bin, "kimi"), '#!/bin/sh\nif [ -t 0 ]; then t=true; else t=false; fi\necho "tty=$t argv=$*"\nsleep 0.3\n');
  chmodSync(join(bin, "kimi"), 0o755);
  writeFileSync(join(dir, "daemon.mjs"), BRIDGE_DAEMON_SOURCE);
  writeFileSync(join(dir, "dns.mjs"), `import dns from "node:dns"; import { createRequire, syncBuiltinESMExports } from "node:module";
const checked = dns.promises.lookup, later = dns.lookup;
createRequire(import.meta.url)("node:dns/promises").lookup = dns.promises.lookup = async (h, o) => h === "rebind.test" ? [{ address: "93.184.215.14", family: 4 }] : checked(h, o);
dns.lookup = (h, o, cb) => { if (typeof o === "function") { cb = o; o = {}; } if (h !== "rebind.test") return later(h, o, cb); return o.all ? cb(null, [{ address: "127.0.0.1", family: 4 }]) : cb(null, "127.0.0.1", 4); };
syncBuiltinESMExports();`);

  web = http.createServer((req, res) => {
    if (req.url === "/r") { res.writeHead(302, { location: "/final" }); return res.end(); }
    if (req.url === "/loop") { res.writeHead(302, { location: "/loop" }); return res.end(); }
    if (req.url === "/gz") { res.writeHead(200, { "content-encoding": "gzip" }); return res.end(gzipSync("packed page")); }
    if (req.url === "/echo") { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => res.end(`${req.method} ${req.headers["x-key"]} ${req.headers.host} ${b}`)); return; }
    res.writeHead(200, { "content-type": "text/plain", "set-cookie": "a=b" });
    res.end(`hello from ${req.url} ua=${req.headers["user-agent"]?.includes("Web-AIOS") ? "bridge" : "other"}`);
  });
  WEB_PORT = await listen(web);
  echo = net.createServer((s) => s.pipe(s));
  ECHO_PORT = await listen(echo);
  ollama = http.createServer((req, res) => {
    if (req.url === "/api/tags") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ models: [{ name: "llama3.2:3b" }] })); }
    if (req.url === "/v1/chat/completions" && req.method === "POST") {
      let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const model = JSON.parse(b).model;
        res.write(`data: {"model":"${model}","n":1}\n\n`);
        setTimeout(() => { res.write("data: [DONE]\n\n"); res.end(); }, 50);
      });
      return;
    }
    res.writeHead(404); res.end();
  });
  OLLAMA_PORT = await listen(ollama);
  bannerA = await startDaemon(PORT_A, { OLLAMA_HOST: "127.0.0.1:1" });
  await startDaemon(PORT_B, { WEB_AIOS_BRIDGE_LAN: "1", OLLAMA_HOST: `127.0.0.1:${OLLAMA_PORT}` });
});
after(() => { for (const p of procs) p.kill(); web?.close(); echo?.close(); ollama?.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

const u = (port, p) => `http://127.0.0.1:${port}${p}`;
const H = { "content-type": "application/json", "x-aurora-token": TOKEN };
const post = (port, p, body, headers = H) => fetch(u(port, p), { method: "POST", headers, body: JSON.stringify(body) });

/** Collects a terminal's output until `until` matches or time runs out. */
async function readTerm(port, id, until, ms = 8000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms);
  let text = "", exit = null;
  try {
    const r = await fetch(u(port, `/pty/${id}/stream`), { headers: H, signal: ac.signal });
    const reader = r.body.getReader(); let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += Buffer.from(value).toString("utf8");
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const msg = JSON.parse(buf.slice(0, nl)); buf = buf.slice(nl + 1);
        if (msg.d) text += Buffer.from(msg.d, "base64").toString("utf8");
        if (msg.exit) exit = msg.exit;
      }
      if (until.test(text) || exit) break;
    }
    ac.abort();
  } catch { /* aborted at the deadline */ }
  clearTimeout(t);
  return { text, exit };
}

test("health reports version, features, agents and how terminals are made", async () => {
  const h = await (await fetch(u(PORT_A, "/whoami"), { headers: H })).json();
  assert.equal(h.version, "2.2.0");
  for (const f of ["pty", "proxy", "wisp", "ollama", "tree"]) assert.ok(h.features.includes(f), f);
  assert.deepEqual(h.agents.map((a) => a.id), ["kimi"], "only agents actually on PATH");
  assert.ok(["python3", "script"].includes(h.pty), `pty mode ${h.pty}`);
  assert.equal(h.lan, false);
});

test("the banner prints a one-click pairing link with the token in the #fragment", () => {
  assert.match(bannerA, new RegExp(`https://web-aios\\.vercel\\.app/#bridge=http%3A%2F%2F127\\.0\\.0\\.1%3A${PORT_A}&token=${TOKEN}`));
});

test("Chrome's private-network preflight is answered", async () => {
  const r = await fetch(u(PORT_A, "/pty"), { method: "OPTIONS", headers: { "Access-Control-Request-Private-Network": "true", "Access-Control-Request-Method": "POST" } });
  assert.equal(r.status, 204);
  assert.equal(r.headers.get("access-control-allow-private-network"), "true");
});

test("nothing that acts works without the token", async () => {
  const bad = { "content-type": "application/json", "x-aurora-token": "nope" };
  assert.equal((await post(PORT_A, "/pty", { cmd: "shell" }, bad)).status, 401);
  assert.equal((await post(PORT_A, "/proxy", { url: "https://example.com" }, bad)).status, 401);
  assert.equal((await fetch(u(PORT_A, "/ollama/api/tags"))).status, 401);
  assert.equal((await fetch(u(PORT_A, "/tree"))).status, 401);
  const ws = new WebSocket(`ws://127.0.0.1:${PORT_A}/wisp/wrong/`);
  const outcome = await new Promise((r) => { ws.onopen = () => r("open"); ws.onerror = () => r("refused"); });
  assert.equal(outcome, "refused");
});

test("a shell gets a real terminal of the asked size, and resizing reaches it", async () => {
  if ((await (await fetch(u(PORT_A, "/health"), { headers: H })).json()).pty !== "python3") return; // script(1) cannot resize
  const s = await (await post(PORT_A, "/pty", { cmd: "shell", cols: 91, rows: 23 })).json();
  assert.match(s.id, /^[0-9a-f]{12}$/);
  await post(PORT_A, `/pty/${s.id}/input`, { data: "stty size; echo MARK$((2+3))\n" });
  const first = await readTerm(PORT_A, s.id, /MARK5/);
  assert.match(first.text, /23 91/, "rows cols as asked");
  assert.match(first.text, /MARK5/, "the shell ran the command");
  assert.equal((await (await post(PORT_A, `/pty/${s.id}/resize`, { cols: 120, rows: 40 })).json()).resizable, true);
  await post(PORT_A, `/pty/${s.id}/input`, { data: "stty size\n" });
  const second = await readTerm(PORT_A, s.id, /40 120/);
  assert.match(second.text, /40 120/, "the resize reached the terminal");
  assert.match(second.text, /MARK5/, "a reattached stream replays the scrollback");
  await post(PORT_A, `/pty/${s.id}/input`, { data: "exit 3\n" });
  const end = await readTerm(PORT_A, s.id, /$^/);
  assert.equal(end.exit?.code, 3, "the exit code comes through");
});

test("a terminal agent starts by id with its arguments, on a TTY, and nothing else starts", async () => {
  const s = await (await post(PORT_A, "/pty", { cmd: "kimi", args: ["--yolo", "two words"] })).json();
  const out = await readTerm(PORT_A, s.id, /argv=/);
  assert.match(out.text, /tty=true argv=--yolo two words/);
  assert.equal((await post(PORT_A, "/pty", { cmd: "rm" })).status, 400, "not an agent id");
  const missing = await post(PORT_A, "/pty", { cmd: "claude" });
  assert.equal(missing.status, 400);
  assert.match((await missing.json()).error, /could not find claude on PATH/);
  assert.equal((await post(PORT_A, "/pty", { cmd: "shell", cwd: join(dir, "no-such") })).status, 400);
});

test("the proxy refuses this computer's own network by default", async () => {
  const r = await post(PORT_A, "/proxy", { url: `http://127.0.0.1:${WEB_PORT}/x` });
  assert.equal(r.status, 403);
  assert.match((await r.json()).error, /WEB_AIOS_BRIDGE_LAN=1/);
  for (const url of ["file:///etc/passwd", "http://user:pw@example.com/"]) assert.equal((await post(PORT_A, "/proxy", { url })).status, 400, url);
  assert.equal((await post(PORT_A, "/proxy", { url: "https://example.com/", method: "connect" })).status, 400);
});

test("a website without the token learns only that a bridge is here", async () => {
  for (const headers of [{}, { "x-aurora-token": "wrong" }]) for (const p of ["/health", "/whoami"]) {
    assert.deepEqual(await (await fetch(u(PORT_A, p), { headers })).json(), { name: "web-aios-bridge", version: "2.2.0" });
  }
});

/* The daemon is one file without imports of ours, so it carries its own copy of the address rules. */
test("the daemon's address rules are the ones in src/lib/ssrf.ts", () => {
  const from = BRIDGE_DAEMON_SOURCE.indexOf("const privateV4 ="), to = BRIDGE_DAEMON_SOURCE.indexOf("async function resolveDest");
  const isPrivateIp = new Function("net", `${BRIDGE_DAEMON_SOURCE.slice(from, to)}; return isPrivateIp;`)(net);
  const v4 = ["0.0.0.0", "9.255.255.255", "10.0.0.1", "11.0.0.0", "100.63.255.255", "100.64.0.1", "100.127.0.1", "100.128.0.0", "127.0.0.1", "169.253.0.1", "169.254.169.254", "172.15.0.1", "172.16.0.1", "172.31.0.1", "172.32.0.1", "192.0.0.1", "192.0.1.1", "192.167.0.1", "192.168.1.1", "198.17.0.1", "198.18.0.1", "198.19.0.1", "198.20.0.1", "223.255.255.255", "224.0.0.1", "255.255.255.255", "8.8.8.8", "93.184.215.14"];
  const hex = (ip) => { const [a, b, c, d] = ip.split(".").map(Number); return `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`; };
  const cases = [...v4, "", "nonsense", "1.2.3", "::", "::1", "::2", "0:0:0:0:0:0:0:1", "fc00::1", "fdff::1", "fe00::1", "fe80::1", "fe80::1%eth0", "febf::1", "fec0::1", "ff02::1", "2001::1", "2001:db8::1", "2001:4860:4860::8888", "2606:4700::1111", "::1:0:0:0", "64:ff9b:2::808:808", "1:2:3:4:5:6:7::"];
  for (const ip of v4) for (const p of ["::ffff:", "::", "::ffff:0:", "64:ff9b::", "64:ff9b:1::", "64:ff9b:0:0:0:0:"]) cases.push(p + ip, p + hex(ip), (p + hex(ip)).toUpperCase());
  for (const ip of v4) cases.push(`2002:${hex(ip)}::1`);
  assert.ok(cases.length > 500);
  for (const ip of cases) assert.equal(isPrivateIp(ip), isPrivateAddress(ip), ip);
});

test("an IPv4 address inside an IPv6 one, and a name whose answer changes after the check, reach nothing here", async () => {
  assert.equal((await post(PORT_A, "/proxy", { url: `http://[::ffff:127.0.0.1]:${WEB_PORT}/` })).status, 403);
  // rebind.test is a public address to the check and loopback to any later lookup (see before()).
  // Nothing listens there, so on a machine with a network the dial just hangs: three seconds will do.
  const r = await fetch(u(PORT_A, `/proxy?url=${encodeURIComponent(`http://rebind.test:${WEB_PORT}/`)}`), { headers: H, signal: AbortSignal.timeout(3000) }).then((x) => x.text(), () => "");
  assert.doesNotMatch(r, /hello from/);
});

test("the proxy fetches with CORS open, follows redirects and reports the final URL", async () => {
  const r = await post(PORT_B, "/proxy", { url: `http://127.0.0.1:${WEB_PORT}/r` });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("access-control-allow-origin"), "*");
  assert.equal(r.headers.get("x-final-url"), `http://127.0.0.1:${WEB_PORT}/final`);
  assert.equal(r.headers.get("set-cookie"), null, "upstream cookies are not passed to the page");
  assert.equal(await r.text(), "hello from /final ua=bridge");
  assert.equal(await (await post(PORT_B, "/proxy", { url: `http://localhost:${WEB_PORT}/gz` })).text(), "packed page");
  assert.equal(await (await post(PORT_B, "/proxy", { url: `http://127.0.0.1:${WEB_PORT}/echo`, method: "post", headers: { "X-Key": "k", Host: "evil" }, body: "aGk=", bodyEncoding: "base64" })).text(), `POST k 127.0.0.1:${WEB_PORT} hi`);
  assert.equal((await post(PORT_B, "/proxy", { url: `http://127.0.0.1:${WEB_PORT}/loop` })).status, 502);
});

test("Ollama passes through, streaming, and a stopped one says so plainly", async () => {
  const tags = await (await fetch(u(PORT_B, "/ollama/api/tags"), { headers: H })).json();
  assert.equal(tags.models[0].name, "llama3.2:3b");
  const chat = await fetch(u(PORT_B, "/ollama/v1/chat/completions"), { method: "POST", headers: H, body: JSON.stringify({ model: "llama3.2:3b", stream: true }) });
  assert.equal(chat.status, 200);
  assert.match(chat.headers.get("content-type"), /event-stream/);
  const text = await chat.text();
  assert.match(text, /"model":"llama3.2:3b"/);
  assert.match(text, /\[DONE\]/);
  const down = await fetch(u(PORT_A, "/ollama/api/tags"), { headers: H });
  assert.equal(down.status, 502);
  assert.match((await down.json()).error, /Ollama is not answering.*Is it running\?/);
});

test("the tree refuses to leave the workspace", async () => {
  assert.equal((await fetch(u(PORT_A, "/tree?path=../"), { headers: H })).status, 400);
  await post(PORT_A, "/write", { path: "sync/a/b.md", content: "# b" });
  const t = await (await fetch(u(PORT_A, "/tree?path=sync"), { headers: H })).json();
  const f = t.entries.find((e) => e.path === "a/b.md");
  assert.ok(f && f.size === 3 && /^[0-9a-f]{32}$/.test(f.sha) && f.mtimeMs > 0);
});

/* ── Wisp ── */
function wispPacket(type, id, payload = Buffer.alloc(0)) {
  const h = Buffer.alloc(5); h[0] = type; h.writeUInt32LE(id, 1);
  return Buffer.concat([h, Buffer.from(payload)]);
}
function openWisp(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/wisp/${TOKEN}/`);
  ws.binaryType = "arraybuffer";
  const queue = [], waiters = [];
  ws.onmessage = (e) => { const b = Buffer.from(e.data); const w = waiters.shift(); if (w) w(b); else queue.push(b); };
  const next = (ms = 5000) => new Promise((res, rej) => { const q = queue.shift(); if (q) return res(q); waiters.push(res); setTimeout(() => rej(new Error("no wisp packet")), ms); });
  return new Promise((res, rej) => { ws.onopen = () => res({ ws, next }); ws.onerror = () => rej(new Error("wisp refused")); });
}
const connectPayload = (kind, port, host) => { const b = Buffer.alloc(3); b[0] = kind; b.writeUInt16LE(port, 1); return Buffer.concat([b, Buffer.from(host)]); };

test("wisp: CONTINUE first, then a TCP stream that carries data both ways", async () => {
  const { ws, next } = await openWisp(PORT_B);
  const hello = await next();
  assert.equal(hello[0], 3, "CONTINUE"); assert.equal(hello.readUInt32LE(1), 0, "on stream 0"); assert.equal(hello.readUInt32LE(5), 128);
  ws.send(wispPacket(1, 7, connectPayload(1, ECHO_PORT, "127.0.0.1")));
  ws.send(wispPacket(2, 7, Buffer.from("ping over wisp"))); // sent before the connect finished: must be queued
  const back = await next();
  assert.equal(back[0], 2, "DATA"); assert.equal(back.readUInt32LE(1), 7);
  assert.equal(back.subarray(5).toString(), "ping over wisp");
  ws.send(wispPacket(4, 7, Buffer.from([2])));
  ws.close();
});

test("wisp: flow control grants a fresh window after half the buffer", async () => {
  const { ws, next } = await openWisp(PORT_B);
  await next();
  ws.send(wispPacket(1, 9, connectPayload(1, ECHO_PORT, "localhost")));
  let grants = 0, echoed = 0;
  for (let i = 0; i < 64; i++) ws.send(wispPacket(2, 9, Buffer.from("x")));
  const deadline = Date.now() + 5000;
  while ((grants < 1 || echoed < 64) && Date.now() < deadline) {
    const p = await next().catch(() => null);
    if (!p) break;
    if (p[0] === 3 && p.readUInt32LE(1) === 9) { grants++; assert.equal(p.readUInt32LE(5), 128); }
    if (p[0] === 2) echoed += p.length - 5;
  }
  assert.equal(grants, 1, "one CONTINUE after 64 packets");
  assert.equal(echoed, 64);
  ws.close();
});

test("wisp: the default guard closes a stream to this computer with 'blocked' (0x48)", async () => {
  const { ws, next } = await openWisp(PORT_A);
  await next();
  ws.send(wispPacket(1, 3, connectPayload(1, ECHO_PORT, "127.0.0.1")));
  const p = await next();
  assert.equal(p[0], 4, "CLOSE"); assert.equal(p.readUInt32LE(1), 3); assert.equal(p[5], 0x48);
  ws.send(wispPacket(1, 4, connectPayload(1, 1, "nonexistent.invalid")));
  const q = await next();
  assert.equal(q[0], 4); assert.equal(q[5], 0x42, "unreachable host");
  ws.close();
});
