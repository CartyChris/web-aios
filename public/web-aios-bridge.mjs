#!/usr/bin/env node
/* Web-AIOS bridge: the companion that lets a browser tab use this computer.
 *
 * One file, no dependencies, Node 18 or later:
 *   curl -fsSLO https://web-aios.vercel.app/web-aios-bridge.mjs && node web-aios-bridge.mjs
 *
 * What it gives the page, all on 127.0.0.1 only:
 *   - terminals on this computer (a shell, Claude Code, Codex, Kimi Code and other
 *     terminal agents), with real resizable PTYs where python3 exists
 *   - AI through Claude Code / Codex with fixed, read-only arguments (/ai)
 *   - local models: Ollama and LM Studio, passed through without their CORS limits
 *   - a fetch proxy, so the page can read any public web page (no CORS)
 *   - a Wisp relay, which is how the Linux running in the browser tab reaches the internet
 *   - MCP at /mcp: agents on this computer can use the Web-AIOS desktop in the paired page,
 *     once you switch that on there (the page asks before anything that matters)
 *   - files in one workspace folder (read, write, list, tree) for desktop sync
 *
 * Everything that acts needs the pairing token. It is random, printed below, and dies with
 * this process. Anyone holding it can do what you can in a terminal, so it is shown only
 * here and handed to the page by the pairing link (a #fragment, which never reaches a
 * server). Ctrl-C ends the session and invalidates it.
 *
 * By default the proxy and the relay refuse private and loopback addresses, so a web page
 * cannot use them to reach your router or other machines on your network.
 * WEB_AIOS_BRIDGE_LAN=1 lifts that.
 */
import http from "node:http";
import https from "node:https";
import zlib from "node:zlib";
import net from "node:net";
import dgram from "node:dgram";
import dns from "node:dns/promises";
import { execFile, spawn } from "node:child_process";
import { Readable, pipeline } from "node:stream";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const VERSION = "2.2.0";
const env = process.env;
const PORTS = (env.WEB_AIOS_BRIDGE_PORTS || "8787,8788,8789,8790,8791").split(",").map(Number);
const TOKEN = env.WEB_AIOS_BRIDGE_TOKEN || crypto.randomBytes(16).toString("hex");
const ROOT = path.resolve(String(env.WEB_AIOS_BRIDGE_ROOT || path.join(os.homedir(), "web-aios-workspace")).replace(/^~(?=$|\/)/, os.homedir()));
const APP = (env.WEB_AIOS_APP || "https://web-aios.vercel.app").replace(/\/+$/, "");
const ALLOW_LAN = env.WEB_AIOS_BRIDGE_LAN === "1";
const hostUrl = (v, dflt) => { const s = String(v || dflt); return (/^https?:\/\//.test(s) ? s : "http://" + s).replace(/\/+$/, ""); };
const OLLAMA = hostUrl(env.OLLAMA_HOST, "127.0.0.1:11434");
const LMSTUDIO = hostUrl(env.LMSTUDIO_HOST, "127.0.0.1:1234");
const ALLOW = new Set(["ls", "pwd", "date", "uname", "whoami", "node", "python3", "git", "which", "echo"]);
const AI_DIR = path.join(ROOT, ".ai");
fs.mkdirSync(AI_DIR, { recursive: true });

/* ── helpers ─────────────────────────────────────────────────────────────── */

const onPath = (bin) => (env.PATH || "").split(path.delimiter).some((d) => { try { return fs.statSync(path.join(d, bin)).isFile(); } catch { return false; } });
const sameToken = (given) => {
  const a = Buffer.from(String(given || "")), b = Buffer.from(TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
const cors = (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization,x-aurora-token,mcp-session-id,mcp-protocol-version");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,DELETE,OPTIONS");
  res.setHeader("Access-Control-Expose-Headers", "x-final-url,x-upstream-status,content-type,mcp-session-id");
  // Chrome asks before a public page may reach localhost (Private Network Access).
  if (req.headers["access-control-request-private-network"]) res.setHeader("Access-Control-Allow-Private-Network", "true");
};
const json = (req, res, code, body) => {
  cors(req, res);
  res.writeHead(code, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
};
const readBody = (req, limit) => new Promise((resolve, reject) => {
  const chunks = []; let n = 0;
  req.on("data", (c) => { n += c.length; if (n > limit) { reject(new Error("request too large")); req.destroy(); } else chunks.push(c); });
  req.on("end", () => resolve(Buffer.concat(chunks)));
  req.on("error", reject);
});
/** The text in some bytes, or null when they are not UTF-8. A leading BOM stays, so nothing is lost. */
const utf8 = (bytes) => { try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); } catch { return null; } };
const readJson = async (req, limit) => JSON.parse((await readBody(req, limit)).toString("utf8") || "{}");

/** Refuse any path that escapes the workspace, including via "..". */
const safePath = (p) => {
  const full = path.resolve(ROOT, p || ".");
  if (full !== ROOT && !full.startsWith(ROOT + path.sep)) throw new Error("path escapes workspace");
  return full;
};

/* Private, loopback and link-local addresses: the proxy and the relay refuse them unless
   WEB_AIOS_BRIDGE_LAN=1, so a page cannot use this computer to reach the local network.
   The same rules as the site's own src/lib/ssrf.ts; a test holds the two together. */
const privateV4 = ([a, b, c]) =>
  a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
  (a === 100 && b >= 64 && b <= 127) || (a === 192 && b === 0 && c === 0) || (a === 198 && (b === 18 || b === 19));
/** Eight 16-bit groups of an address net.isIPv6 accepted. */
function groupsV6(ip) {
  const s = ip.split("%")[0].replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/, (_m, a, b, c, d) => `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`);
  const [head, tail] = s.split("::").map((h) => (h ? h.split(":") : []));
  return (tail ? [...head, ...Array(8 - head.length - tail.length).fill("0"), ...tail] : head).map((g) => parseInt(g, 16));
}
function isPrivateIp(ip) {
  if (net.isIPv4(ip)) return privateV4(ip.split(".").map(Number));
  if (!net.isIPv6(ip)) return true;
  const g = groupsV6(ip), zero = (n) => g.slice(0, n).every((x) => x === 0);
  const v4 = (hi, lo) => privateV4([hi >> 8, hi & 255, lo >> 8, lo & 255]);
  if ((zero(7) && g[7] <= 1) || (g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xff80) === 0xfe80 || (g[0] & 0xff00) === 0xff00) return true;
  // An IPv4 address inside an IPv6 one is judged as that IPv4 address, however it is spelt.
  if ((zero(5) && g[5] === 0xffff) || zero(6)) return v4(g[6], g[7]); // mapped, compatible
  if (zero(4) && g[4] === 0xffff && g[5] === 0) return true; // translated
  if (g[0] === 0x64 && g[1] === 0xff9b) return g[2] === 1 || (g.slice(2, 6).every((x) => x === 0) && v4(g[6], g[7])); // NAT64
  if (g[0] === 0x2002) return v4(g[1], g[2]); // 6to4
  return g[0] === 0x2001 && (g[1] === 0 || g[1] === 0xdb8); // Teredo, documentation
}
async function resolveDest(host) {
  const h = String(host).replace(/^\[|\]$/g, "");
  const addrs = net.isIP(h) ? [{ address: h, family: net.isIP(h) }] : await dns.lookup(h, { all: true });
  if (!addrs.length) throw Object.assign(new Error("unresolvable"), { code: "ENOTFOUND" });
  if (!ALLOW_LAN && addrs.some((a) => isPrivateIp(a.address))) throw Object.assign(new Error(`${h} is a private address; start the bridge with WEB_AIOS_BRIDGE_LAN=1 to allow it`), { code: "EBLOCKED" });
  return addrs;
}
/** A lookup that answers with the addresses already checked: the connection cannot be
 *  re-resolved somewhere else, and Node still tries each in turn (::1, then 127.0.0.1). */
const pinnedLookup = (addrs) => (_host, opts, cb) => (opts && opts.all ? cb(null, addrs) : cb(null, addrs[0].address, addrs[0].family));

/* ── terminal agents ─────────────────────────────────────────────────────── */

/** Terminal agents the page can start by id. The shell is the person's own login shell. */
const AGENTS = [
  { id: "claude", name: "Claude Code", bin: "claude" },
  { id: "codex", name: "Codex", bin: "codex" },
  { id: "kimi", name: "Kimi Code", bin: "kimi" },
  { id: "gemini", name: "Gemini CLI", bin: "gemini" },
  { id: "qwen", name: "Qwen Code", bin: "qwen" },
  { id: "opencode", name: "opencode", bin: "opencode" },
  { id: "aider", name: "Aider", bin: "aider" },
  { id: "goose", name: "Goose", bin: "goose" },
  { id: "crush", name: "Crush", bin: "crush" },
  { id: "cursor-agent", name: "Cursor Agent", bin: "cursor-agent" },
  { id: "copilot", name: "GitHub Copilot CLI", bin: "copilot" },
  { id: "amp", name: "Amp", bin: "amp" },
  { id: "ollama", name: "Ollama", bin: "ollama" },
];
const detectAgents = () => AGENTS.filter((a) => onPath(a.bin)).map(({ id, name }) => ({ id, name }));
const SHELL = env.SHELL && fs.existsSync(env.SHELL) ? env.SHELL : fs.existsSync("/bin/zsh") ? "/bin/zsh" : "/bin/bash";
const PTY_MODE = process.platform === "win32" ? null : onPath("python3") ? "python3" : onPath("script") ? "script" : null;

/* A real pseudo-terminal without native modules: python3's pty module, with resize
   requests on fd 3 ("R cols rows\n"). TIOCSWINSZ on the master makes the kernel send
   SIGWINCH to the foreground job, so full-screen programs redraw. */
const PTY_PY = `
import os, sys, pty, select, struct, fcntl, termios
cols, rows = int(sys.argv[1]), int(sys.argv[2]); argv = sys.argv[3:]
pid, fd = pty.fork()
if pid == 0:
    try:
        os.execvp(argv[0], argv)
    except Exception as e:
        sys.stderr.write("could not start %s: %s\\r\\n" % (argv[0], e)); os._exit(127)
def size(c, r):
    try: fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", r, c, 0, 0))
    except Exception: pass
size(cols, rows)
watch = [0, fd, 3]; ctl = b""
def wall(f, b):
    while b:
        n = os.write(f, b); b = b[n:]
while True:
    try: r, _, _ = select.select(watch, [], [])
    except InterruptedError: continue
    if fd in r:
        try: d = os.read(fd, 65536)
        except OSError: d = b""
        if not d: break
        wall(1, d)
    if 0 in r:
        d = os.read(0, 65536)
        if d: wall(fd, d)
        else: watch.remove(0)
    if 3 in r:
        d = os.read(3, 4096)
        if not d: watch.remove(3)
        ctl += d
        while b"\\n" in ctl:
            line, ctl = ctl.split(b"\\n", 1); p = line.split()
            if len(p) == 3 and p[0] == b"R": size(int(p[1]), int(p[2]))
_, st = os.waitpid(pid, 0)
sys.exit(os.WEXITSTATUS(st) if os.WIFEXITED(st) else 128 + os.WTERMSIG(st))
`;

const sessions = new Map();
const MAX_SESSIONS = 16, SCROLLBACK = 512 * 1024;
const clampSize = (n, lo, hi, d) => { const v = Number(n); return Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v))) : d; };
const quote = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";

/** How each agent is told about the desktop, for this run only: nothing is written to its
 *  settings. The token travels in the environment, never in arguments other programs can see. */
const mcpUrl = () => `http://127.0.0.1:${server.address().port}/mcp`;
const OPERATOR_ARGS = {
  claude: () => ["--mcp-config", JSON.stringify({ mcpServers: { "web-aios": { type: "http", url: mcpUrl(), headers: { "x-aurora-token": "${WEB_AIOS_TOKEN}" } } } })],
  codex: () => ["-c", `mcp_servers.web_aios.url="${mcpUrl()}"`, "-c", 'mcp_servers.web_aios.bearer_token_env_var="WEB_AIOS_TOKEN"'],
};

function startPty({ cmd, args, cwd, cols, rows, operator }) {
  if (!PTY_MODE) throw new Error("terminals need python3 or script(1) on this computer");
  if (sessions.size >= MAX_SESSIONS) throw new Error(`at most ${MAX_SESSIONS} terminals at once; close one`);
  let argv, title;
  if (cmd === "shell") { argv = [SHELL, "-l"]; title = path.basename(SHELL); }
  else {
    const agent = AGENTS.find((a) => a.id === cmd);
    if (!agent) throw new Error(`${cmd} is not a known terminal agent`);
    if (!onPath(agent.bin)) throw new Error(`could not find ${agent.bin} on PATH. Is ${agent.name} installed?`);
    argv = [agent.bin]; title = agent.name;
  }
  const extra = Array.isArray(args) ? args.filter((a) => typeof a === "string").slice(0, 32) : [];
  argv = argv.concat(extra);
  // Last, because Claude Code's --mcp-config takes every value that follows it.
  if (operator && Object.prototype.hasOwnProperty.call(OPERATOR_ARGS, cmd)) argv = argv.concat(OPERATOR_ARGS[cmd]());
  const dir = cwd ? path.resolve(String(cwd).replace(/^~(?=$|\/)/, os.homedir())) : ROOT;
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error(`no such folder: ${dir}`);
  const c = clampSize(cols, 10, 500, 100), r = clampSize(rows, 4, 200, 30);
  const childEnv = { ...env, TERM: "xterm-256color", COLORTERM: "truecolor", WEB_AIOS: "1", ...(operator ? { WEB_AIOS_MCP: mcpUrl(), WEB_AIOS_TOKEN: TOKEN } : {}) };
  let proc;
  if (PTY_MODE === "python3") {
    proc = spawn("python3", ["-c", PTY_PY, String(c), String(r), ...argv], { cwd: dir, env: childEnv, stdio: ["pipe", "pipe", "pipe", "pipe"] });
  } else if (process.platform === "darwin") {
    proc = spawn("script", ["-q", "/dev/null", ...argv], { cwd: dir, env: { ...childEnv, COLUMNS: String(c), LINES: String(r) }, stdio: ["pipe", "pipe", "pipe"] });
  } else {
    proc = spawn("script", ["-qfec", argv.map(quote).join(" "), "/dev/null"], { cwd: dir, env: { ...childEnv, COLUMNS: String(c), LINES: String(r) }, stdio: ["pipe", "pipe", "pipe"] });
  }
  const s = { id: crypto.randomBytes(6).toString("hex"), title, cmd, cwd: dir, cols: c, rows: r, proc, chunks: [], size: 0, seq: 0, clients: new Set(), exit: null, started: Date.now() };
  const push = (d) => {
    s.chunks.push(d); s.size += d.length; s.seq += d.length;
    while (s.size > SCROLLBACK && s.chunks.length > 1) s.size -= s.chunks.shift().length;
    const line = JSON.stringify({ d: d.toString("base64") }) + "\n";
    for (const res of s.clients) res.write(line);
  };
  proc.stdout.on("data", push);
  proc.stderr.on("data", push);
  proc.stdin.on("error", () => {});
  proc.stdio[3]?.on?.("error", () => {});
  proc.on("error", (e) => push(Buffer.from(`\r\n[could not start: ${e.message}]\r\n`)));
  proc.on("exit", (code, sig) => {
    s.exit = { code, signal: sig };
    const line = JSON.stringify({ exit: s.exit }) + "\n";
    for (const res of s.clients) { res.write(line); res.end(); }
    s.clients.clear();
    // A finished terminal stays readable for a minute, then goes.
    setTimeout(() => sessions.delete(s.id), 60_000).unref();
  });
  sessions.set(s.id, s);
  return s;
}
const describe = (s) => ({ id: s.id, title: s.title, cmd: s.cmd, cwd: s.cwd, cols: s.cols, rows: s.rows, exit: s.exit, started: s.started });

/* ── Wisp relay over WebSocket (the browser Linux's network) ─────────────── */

function wsAccept(req, socket) {
  const key = req.headers["sec-websocket-key"];
  if (!key || String(req.headers.upgrade || "").toLowerCase() !== "websocket") return false;
  const accept = crypto.createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
  // A client that offers subprotocols must get one back or browsers drop the connection;
  // answering and then sending CONTINUE first keeps a Wisp v2 client on v1, per the spec.
  const proto = String(req.headers["sec-websocket-protocol"] || "").split(",")[0].trim();
  socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n" + (proto ? "Sec-WebSocket-Protocol: " + proto + "\r\n" : "") + "\r\n");
  return true;
}
function wsFrame(payload, opcode = 2) {
  const n = payload.length;
  const head = n < 126 ? Buffer.from([0x80 | opcode, n]) : n < 65536 ? Buffer.from([0x80 | opcode, 126, n >> 8, n & 255]) : Buffer.concat([Buffer.from([0x80 | opcode, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; })()]);
  return Buffer.concat([head, payload]);
}
/** Calls onMessage(Buffer) for each complete binary/text message; answers pings and closes. */
function wsReader(socket, onMessage, onClose) {
  let buf = Buffer.alloc(0), parts = [], closed = false;
  const close = () => { if (!closed) { closed = true; onClose(); } };
  socket.on("data", (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      if (buf.length < 2) return;
      const fin = buf[0] & 0x80, op = buf[0] & 0x0f, masked = buf[1] & 0x80;
      let len = buf[1] & 0x7f, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      if (len > 16 * 1024 * 1024) { socket.destroy(); return close(); }
      const need = off + (masked ? 4 : 0) + len;
      if (buf.length < need) return;
      let payload = buf.subarray(off + (masked ? 4 : 0), need);
      if (masked) { const m = buf.subarray(off, off + 4); payload = Buffer.from(payload); for (let i = 0; i < payload.length; i++) payload[i] ^= m[i & 3]; }
      buf = buf.subarray(need);
      if (op === 8) { try { socket.end(wsFrame(Buffer.alloc(0), 8)); } catch {} return close(); }
      if (op === 9) { socket.write(wsFrame(payload, 10)); continue; }
      if (op === 10) continue;
      parts.push(payload);
      if (fin) { const msg = Buffer.concat(parts); parts = []; onMessage(msg); }
    }
  });
  socket.on("close", close);
  socket.on("error", close);
}

const WISP_BUFFER = 128;
const W_CONNECT = 1, W_DATA = 2, W_CONTINUE = 3, W_CLOSE = 4;
function wispPacket(type, id, payload = Buffer.alloc(0)) {
  const h = Buffer.alloc(5); h[0] = type; h.writeUInt32LE(id >>> 0, 1);
  return wsFrame(Buffer.concat([h, payload]));
}
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const closeReason = (e) => e?.code === "EBLOCKED" ? 0x48 : e?.code === "ECONNREFUSED" ? 0x44 : e?.code === "ETIMEDOUT" ? 0x43 : e?.code === "ENOTFOUND" || e?.code === "EHOSTUNREACH" || e?.code === "ENETUNREACH" ? 0x42 : 0x03;

function wispSession(socket) {
  const streams = new Map();
  const send = (b) => { if (!socket.destroyed) socket.write(b); };
  const end = (id, reason) => {
    const s = streams.get(id); if (!s) return;
    streams.delete(id);
    try { s.sock?.destroy?.(); s.sock?.close?.(); } catch {}
    if (reason != null) send(wispPacket(W_CLOSE, id, Buffer.from([reason])));
  };
  send(wispPacket(W_CONTINUE, 0, u32(WISP_BUFFER)));
  wsReader(socket, (msg) => {
    if (msg.length < 5) return;
    const type = msg[0], id = msg.readUInt32LE(1), pl = msg.subarray(5);
    if (type === W_CONNECT) {
      if (pl.length < 4 || streams.has(id)) return send(wispPacket(W_CLOSE, id, Buffer.from([0x41])));
      const kind = pl[0], port = pl.readUInt16LE(1), host = pl.subarray(3).toString("utf8").replace(/\0+$/, "");
      const s = { kind, sock: null, ready: false, pending: [], recv: 0 };
      streams.set(id, s);
      resolveDest(host).then((addrs) => {
        if (!streams.has(id)) return;
        const addr = addrs[0];
        if (kind === 2) {
          const u = dgram.createSocket(addr.family === 6 ? "udp6" : "udp4");
          s.sock = u;
          u.on("message", (m) => send(wispPacket(W_DATA, id, m)));
          u.on("error", (e) => end(id, closeReason(e)));
          u.connect(port, addr.address, () => { s.ready = true; for (const p of s.pending) u.send(p); s.pending = []; });
          return;
        }
        const t = net.connect({ host: String(host).replace(/^\[|\]$/g, ""), port, lookup: pinnedLookup(addrs), autoSelectFamily: true });
        s.sock = t;
        t.setNoDelay(true);
        // A connecting socket queues writes itself, so it is ready at once.
        s.ready = true;
        for (const p of s.pending) t.write(p);
        s.pending = [];
        t.on("data", (d) => send(wispPacket(W_DATA, id, d)));
        t.on("error", (e) => end(id, closeReason(e)));
        t.on("close", () => end(id, 0x02));
      }).catch((e) => end(id, closeReason(e)));
    } else if (type === W_DATA) {
      const s = streams.get(id); if (!s) return;
      if (!s.ready) s.pending.push(Buffer.from(pl));
      else if (s.kind === 2) s.sock.send(pl);
      else s.sock.write(pl);
      // TCP only: grant the client a fresh window after half of it is used.
      if (s.kind !== 2 && ++s.recv >= WISP_BUFFER / 2) { s.recv = 0; send(wispPacket(W_CONTINUE, id, u32(WISP_BUFFER))); }
    } else if (type === W_CLOSE) {
      end(id, null);
    }
  }, () => { for (const id of [...streams.keys()]) end(id, null); });
}

/* ── MCP: agents on this computer use the desktop in the paired page ─────── */

/* The page holds one request open (/operator/page) and gets calls on it as lines of JSON; it
   answers with POST /operator/result. Nothing here understands the calls: what an agent may
   do, and what the person is asked, is decided in the page. */
let page = null;
let callSeq = 0;
const calls = new Map();
const mcpSessions = new Map();
const TOOLS_CACHE = path.join(AI_DIR, "web-aios-tools.json");
const NO_PAGE = "Web-AIOS is not listening. Ask the user to open Web-AIOS in their browser and turn on \"Agents may use this desktop\" (Bridge app, or the Agent Console).";
const toPage = (o) => page.write(JSON.stringify(o) + "\n");

function askPage(method, params, client, ms) {
  return new Promise((resolve, reject) => {
    if (!page) return reject(new Error(NO_PAGE));
    const id = `c${++callSeq}`;
    const timer = setTimeout(() => { calls.delete(id); reject(new Error("The page did not answer in time.")); }, ms);
    calls.set(id, { resolve, reject, timer });
    toPage({ id, method, params, client });
  });
}
const settleCall = (id, f) => { const c = calls.get(id); if (!c) return false; calls.delete(id); clearTimeout(c.timer); f(c); return true; };

async function mcp(msg, sid) {
  const ok = (result) => ({ jsonrpc: "2.0", id: msg.id, result });
  const client = { id: sid, name: mcpSessions.get(sid) || "An agent on your computer" };
  if (msg.method === "ping") return ok({});
  if (msg.method === "initialize") {
    const v = String(msg.params?.protocolVersion || "");
    return ok({
      protocolVersion: /^20\d\d-\d\d-\d\d$/.test(v) ? v : "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "web-aios", title: "Web-AIOS desktop", version: VERSION },
      instructions: page ? (await askPage("tools/list", {}, client, 5000).catch(() => ({}))).instructions : NO_PAGE,
    });
  }
  if (msg.method === "tools/list") {
    try {
      const { tools } = await askPage("tools/list", {}, client, 5000);
      fs.writeFileSync(TOOLS_CACHE, JSON.stringify(tools));
      return ok({ tools });
    } catch {
      // Agents ask once, at startup, often before the page is open: give them the last list.
      try { return ok({ tools: JSON.parse(fs.readFileSync(TOOLS_CACHE, "utf8")) }); }
      catch { return ok({ tools: [{ name: "list_apps", description: "List the apps in the user's Web-AIOS desktop. " + NO_PAGE, inputSchema: { type: "object", properties: {} } }] }); }
    }
  }
  if (msg.method === "tools/call") {
    // Longer than the page's 60 s of waiting for the person, plus the action itself.
    try { return ok(await askPage("tools/call", msg.params, client, 150_000)); }
    catch (e) { return ok({ content: [{ type: "text", text: String(e.message || e) }], isError: true }); }
  }
  return { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `Unknown method ${msg.method}` } };
}

/* ── HTTP routes ─────────────────────────────────────────────────────────── */

async function passthrough(req, res, target) {
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (!/^(host|origin|referer|connection|content-length|x-aurora-token|accept-encoding|access-control-.*|sec-.*)$/i.test(k)) headers[k] = v;
  }
  const body = req.method === "GET" || req.method === "HEAD" ? undefined : await readBody(req, 50e6);
  const ac = new AbortController();
  res.on("close", () => ac.abort());
  const r = await fetch(target, { method: req.method, headers, body, signal: ac.signal, redirect: "follow" });
  cors(req, res);
  const out = { "x-upstream-status": String(r.status), "x-final-url": r.url };
  const ct = r.headers.get("content-type"); if (ct) out["content-type"] = ct;
  res.writeHead(r.status, out);
  if (r.body) Readable.fromWeb(r.body).on("error", () => res.end()).pipe(res); else res.end();
}

/** One request, sent to an address resolveDest has just checked: fetch() would look the name up
 *  a second time, and the answer may have changed to 127.0.0.1 by then. */
async function send(u, method, headers, body, signal) {
  const lookup = pinnedLookup(await resolveDest(u.hostname));
  return new Promise((resolve, reject) => {
    const q = (u.protocol === "https:" ? https : http).request(u, { method, headers, lookup, signal, agent: false, autoSelectFamily: true, timeout: 300_000 }, resolve);
    q.on("timeout", () => q.destroy(new Error("the site did not answer in time")));
    q.on("error", reject);
    q.on("close", () => reject(new Error("the site closed the connection without answering")));
    q.end(body);
  });
}
// A reply cut off by its server still gives what arrived, as fetch does.
const gunzip = () => zlib.createGunzip({ finishFlush: zlib.constants.Z_SYNC_FLUSH });
const DECODERS = { gzip: gunzip, "x-gzip": gunzip, br: () => zlib.createBrotliDecompress({ finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH }), deflate: () => zlib.createInflate({ finishFlush: zlib.constants.Z_SYNC_FLUSH }) };

/** The fetch proxy: follows redirects itself so each hop is checked against the LAN rule. */
async function proxy(req, res, spec) {
  let url = String(spec.url || "");
  const method = String(spec.method || "GET").toUpperCase();
  if (/^(CONNECT|TRACE)$/.test(method)) return json(req, res, 400, { error: `${method} is not allowed` });
  const headers = {};
  for (const [k, v] of Object.entries(spec.headers || {})) if (typeof v === "string" && !/^(host|connection|keep-alive|upgrade|expect|te|trailer|transfer-encoding|content-length|accept-encoding)$/i.test(k)) headers[k.toLowerCase()] = v;
  headers.accept ??= "*/*";
  headers["accept-encoding"] = "gzip, br";
  headers["user-agent"] ??= "Mozilla/5.0 (Web-AIOS bridge) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140 Safari/537.36";
  const body = spec.body == null ? undefined : spec.bodyEncoding === "base64" ? Buffer.from(String(spec.body), "base64") : String(spec.body);
  const ac = new AbortController();
  res.on("close", () => ac.abort());
  let r;
  for (let hop = 0; hop < 8; hop++) {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return json(req, res, 400, { error: "only http and https" });
    if (u.username || u.password) return json(req, res, 400, { error: "addresses with a user name or password are not allowed" });
    r = await send(u, hop ? "GET" : method, headers, hop ? undefined : body, ac.signal);
    const loc = r.statusCode >= 300 && r.statusCode < 400 ? r.headers.location : null;
    if (!loc) break;
    r.destroy();
    if (hop === 7) throw new Error("too many redirects");
    const next = new URL(loc, u);
    // As a browser does: what signs someone in at one site is not sent on to another.
    if (next.origin !== u.origin) for (const k of Object.keys(headers)) if (/^(proxy-)?authorization$|^cookie$|(^|-)(key|token|secret)$/.test(k)) delete headers[k];
    url = next.toString();
  }
  cors(req, res);
  const out = { "x-upstream-status": String(r.statusCode), "x-final-url": url };
  const ct = r.headers["content-type"]; if (ct) out["content-type"] = ct;
  res.writeHead(r.statusCode, out);
  const encoding = String(r.headers["content-encoding"] || "").trim().toLowerCase();
  const decode = Object.hasOwn(DECODERS, encoding) && method !== "HEAD" && ![204, 304].includes(r.statusCode) ? [DECODERS[encoding]()] : [];
  pipeline(r, ...decode, res, () => {});
}

const TREE_ENTRIES = 5000, TREE_DEPTH = 12;
/** Fills `out`. Returns "entries" or "depth" when a limit cut the listing short, else null. */
function tree(dir, out, base, depth) {
  if (depth > TREE_DEPTH) return "depth";
  let cut = null;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === ".ai") continue;
    if (out.length >= TREE_ENTRIES) return "entries";
    const full = path.join(dir, e.name), rel = path.relative(base, full).split(path.sep).join("/");
    if (e.isDirectory()) { out.push({ path: rel, dir: true }); cut = tree(full, out, base, depth + 1) || cut; }
    else if (e.isFile()) {
      const st = fs.statSync(full);
      const item = { path: rel, dir: false, size: st.size, mtimeMs: Math.round(st.mtimeMs) };
      if (st.size <= 5e6) item.sha = crypto.createHash("sha256").update(fs.readFileSync(full)).digest("hex").slice(0, 32);
      out.push(item);
    }
    // A link or a device: named without a hash, so sync neither copies it nor writes through it.
    else out.push({ path: rel, dir: false });
  }
  return cut;
}

/* Any website can ask this, and a page looks for the bridge with it before it is paired: without
   the token it learns only that a bridge is here. */
const hello = () => ({ name: "web-aios-bridge", version: VERSION });
const health = () => ({
  ...hello(), root: ROOT, allow: [...ALLOW],
  clis: ["claude", "codex"].filter(onPath),
  agents: detectAgents(),
  pty: PTY_MODE, shell: path.basename(SHELL), platform: process.platform,
  lan: ALLOW_LAN, ollama: OLLAMA, lmstudio: LMSTUDIO,
  features: ["exec", "ai", "fs", "tree", "pty", "proxy", "wisp", "ollama", "lmstudio", "mcp"],
  operator: Boolean(page),
});

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === "OPTIONS") { cors(req, res); res.writeHead(204); return res.end(); }
    const url = new URL(req.url, "http://localhost");
    const p = url.pathname;

    if (p === "/health" || p === "/whoami") return json(req, res, 200, sameToken(req.headers["x-aurora-token"]) ? health() : hello());

    // Everything past this point requires the token.
    // MCP clients can usually only send Authorization: Bearer.
    const bearer = /^Bearer (\S+)$/i.exec(String(req.headers.authorization || ""))?.[1];
    if (!sameToken(req.headers["x-aurora-token"]) && !(p === "/mcp" && sameToken(bearer))) return json(req, res, 401, { error: "bad or missing token" });

    if (p === "/mcp") {
      const given = String(req.headers["mcp-session-id"] || "");
      if (req.method === "DELETE") { if (mcpSessions.delete(given) && page) toPage({ gone: given }); cors(req, res); res.writeHead(204); return res.end(); }
      // No stream of our own to offer: the spec's answer is 405.
      if (req.method !== "POST") return json(req, res, 405, { error: "POST JSON-RPC messages here" });
      let msg;
      try { msg = await readJson(req, 5e6); } catch { return json(req, res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); }
      if (!msg || typeof msg !== "object" || Array.isArray(msg) || typeof msg.method !== "string") return json(req, res, 400, { jsonrpc: "2.0", id: msg?.id ?? null, error: { code: -32600, message: "Send one JSON-RPC request per POST" } });
      let sid = given;
      if (msg.method === "initialize") {
        sid = crypto.randomUUID();
        mcpSessions.set(sid, String(msg.params?.clientInfo?.title || msg.params?.clientInfo?.name || "An agent on your computer").slice(0, 60));
        if (mcpSessions.size > 200) mcpSessions.delete(mcpSessions.keys().next().value);
        res.setHeader("Mcp-Session-Id", sid);
      } else if (given && !mcpSessions.has(given)) return json(req, res, 404, { jsonrpc: "2.0", id: msg.id ?? null, error: { code: -32001, message: "Session not found" } });
      if (msg.id === undefined) { cors(req, res); res.writeHead(202); return res.end(); }
      return json(req, res, 200, await mcp(msg, sid || "none"));
    }
    if (p === "/operator/page" && req.method === "GET") {
      // The newest tab wins; the older one is told, so the two do not fight over it.
      if (page) { toPage({ replaced: true }); page.end(); }
      cors(req, res);
      res.writeHead(200, { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" });
      res.write("\n");
      page = res;
      const beat = setInterval(() => res.write("\n"), 15_000);
      res.on("close", () => {
        clearInterval(beat);
        if (page !== res) return;
        page = null;
        for (const id of [...calls.keys()]) settleCall(id, (c) => c.reject(new Error("The Web-AIOS page was closed or reloaded.")));
      });
      return;
    }
    if (p === "/operator/result" && req.method === "POST") {
      const q = await readJson(req, 10e6);
      return json(req, res, 200, { ok: settleCall(String(q.id), (c) => (q.error ? c.reject(new Error(String(q.error))) : c.resolve(q.result))) });
    }

    if (p === "/exec" && req.method === "POST") {
      let cmd;
      try { cmd = (await readJson(req, 1e6)).cmd; } catch { return json(req, res, 400, { error: "bad JSON" }); }
      const parts = String(cmd || "").trim().split(/\s+/);
      const bin = parts[0];
      if (!ALLOW.has(bin)) return json(req, res, 403, { error: bin + " is not allowlisted" });
      // execFile, not exec: no shell means no injection through the arguments.
      return execFile(bin, parts.slice(1), { cwd: ROOT, timeout: 25000, maxBuffer: 4e6 }, (err, stdout, stderr) => {
        json(req, res, 200, { stdout: stdout || "", stderr: stderr || (err ? String(err.message) : "") });
      });
    }

    if (p === "/ai" && req.method === "POST") {
      let q;
      try { q = await readJson(req, 2e6); } catch { return json(req, res, 400, { error: "bad JSON" }); }
      const make = AI_CLIS[q && q.cli];
      if (!make || !Object.prototype.hasOwnProperty.call(AI_CLIS, q.cli)) return json(req, res, 403, { error: String(q && q.cli) + " is not an allowlisted AI CLI (" + Object.keys(AI_CLIS).join(", ") + ")" });
      const model = q.model ? String(q.model) : "";
      if (model && !MODEL_RE.test(model)) return json(req, res, 400, { error: "bad model name" });
      const system = q.system ? String(q.system).slice(0, 20000) : "";
      const prompt = String(q.prompt || "").slice(0, 400000);
      if (!prompt.trim()) return json(req, res, 400, { error: "empty prompt" });
      // Codex has no system-prompt flag: the system text leads the prompt instead.
      const stdin = q.cli === "codex" && system ? system + "\n\n" + prompt : prompt;
      const started = Date.now();
      const child = execFile(q.cli, make(model, q.cli === "claude" ? system : ""), { cwd: AI_DIR, timeout: 300000, maxBuffer: 8e6, env }, (err, stdout, stderr) => {
        if (err && !stdout) return json(req, res, 502, { error: (err.killed ? "timed out" : String(err.message)).slice(0, 500), stderr: String(stderr || "").slice(-2000) });
        json(req, res, 200, { text: String(stdout || "").trim(), ms: Date.now() - started, cli: q.cli });
      });
      child.stdin.on("error", () => {});
      child.stdin.end(stdin);
      return;
    }

    if (p === "/read") {
      try {
        const bytes = fs.readFileSync(safePath(url.searchParams.get("path"))), content = utf8(bytes);
        if (content !== null) return json(req, res, 200, { content });
        // Only a page that asked for bytes knows them from text; an older one would save the base64.
        if (url.searchParams.get("binary") !== "1") return json(req, res, 400, { error: "not a text file (reload Web-AIOS to sync pictures and other binary files)" });
        return json(req, res, 200, { content: bytes.toString("base64"), encoding: "base64" });
      } catch (e) { return json(req, res, 400, { error: e.message }); }
    }
    if (p === "/write" && req.method === "POST") {
      try {
        const { path: rel, content, encoding } = await readJson(req, 20e6);
        const f = safePath(rel);
        if (encoding !== undefined && encoding !== "base64") throw new Error("unknown encoding");
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, encoding ? Buffer.from(String(content ?? ""), "base64") : String(content ?? ""));
        return json(req, res, 200, { ok: true, path: f });
      } catch (e) { return json(req, res, 400, { error: e.message }); }
    }
    if (p === "/list") {
      try {
        const entries = fs.readdirSync(safePath(url.searchParams.get("path")), { withFileTypes: true }).map((e) => ({ name: e.name, dir: e.isDirectory() }));
        return json(req, res, 200, { entries });
      } catch (e) { return json(req, res, 400, { error: e.message }); }
    }
    if (p === "/tree") {
      try {
        const dir = safePath(url.searchParams.get("path"));
        fs.mkdirSync(dir, { recursive: true });
        const out = [], cut = tree(dir, out, dir, 0);
        // `binary`: /read and /write here can carry bytes as base64.
        return json(req, res, 200, { root: dir, entries: out, truncated: cut !== null, ...(cut && { cut }), binary: true });
      } catch (e) { return json(req, res, 400, { error: e.message }); }
    }

    // Terminals.
    if (p === "/pty" && req.method === "GET") return json(req, res, 200, { sessions: [...sessions.values()].map(describe), mode: PTY_MODE });
    if (p === "/pty" && req.method === "POST") {
      try { const s = startPty(await readJson(req, 1e5)); return json(req, res, 200, describe(s)); }
      catch (e) { return json(req, res, 400, { error: e.message }); }
    }
    const m = /^\/pty\/([0-9a-f]{12})(\/(stream|input|resize))?$/.exec(p);
    if (m) {
      const s = sessions.get(m[1]);
      if (!s) return json(req, res, 404, { error: "no such terminal (it may have ended)" });
      const what = m[3];
      if (!what && req.method === "DELETE") { try { s.proc.kill("SIGHUP"); setTimeout(() => s.proc.kill("SIGKILL"), 1500).unref(); } catch {} return json(req, res, 200, { ok: true }); }
      if (what === "stream") {
        cors(req, res);
        res.writeHead(200, { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" });
        // Replay the scrollback first, so a reattached page sees the screen it left.
        const back = Buffer.concat(s.chunks);
        if (back.length) res.write(JSON.stringify({ d: back.toString("base64"), replay: true }) + "\n");
        if (s.exit) { res.write(JSON.stringify({ exit: s.exit }) + "\n"); return res.end(); }
        s.clients.add(res);
        req.on("close", () => s.clients.delete(res));
        return;
      }
      if (what === "input" && req.method === "POST") {
        const q = await readJson(req, 1e6);
        const data = q.b64 ? Buffer.from(String(q.b64), "base64") : Buffer.from(String(q.data ?? ""), "utf8");
        if (!s.exit) s.proc.stdin.write(data);
        return json(req, res, 200, { ok: !s.exit });
      }
      if (what === "resize" && req.method === "POST") {
        const q = await readJson(req, 1e4);
        s.cols = clampSize(q.cols, 10, 500, s.cols); s.rows = clampSize(q.rows, 4, 200, s.rows);
        const ctl = s.proc.stdio[3];
        if (ctl && !s.exit) ctl.write(`R ${s.cols} ${s.rows}\n`);
        return json(req, res, 200, { ok: true, resizable: Boolean(ctl) });
      }
      return json(req, res, 404, { error: "not found" });
    }

    // Web and local models without CORS.
    if (p === "/proxy" && req.method === "POST") {
      try { return await proxy(req, res, await readJson(req, 20e6)); }
      catch (e) { return json(req, res, e.code === "EBLOCKED" ? 403 : 502, { error: String(e.message || e) }); }
    }
    if (p === "/proxy" && req.method === "GET") {
      try { return await proxy(req, res, { url: url.searchParams.get("url") }); }
      catch (e) { return json(req, res, e.code === "EBLOCKED" ? 403 : 502, { error: String(e.message || e) }); }
    }
    for (const [prefix, base, name] of [["/ollama", OLLAMA, "Ollama"], ["/lmstudio", LMSTUDIO, "LM Studio"]]) {
      if (p === prefix || p.startsWith(prefix + "/")) {
        try { return await passthrough(req, res, base + p.slice(prefix.length) + url.search); }
        catch (e) { return json(req, res, 502, { error: `${name} is not answering at ${base}: ${e.cause?.code || e.message}. Is it running?` }); }
      }
    }

    json(req, res, 404, { error: "not found" });
  } catch (e) {
    if (!res.headersSent) json(req, res, 500, { error: String(e?.message || e) });
    else res.end();
  }
});

server.on("upgrade", (req, socket) => {
  const m = /^\/wisp\/([^/]+)\/?$/.exec(new URL(req.url, "http://localhost").pathname);
  if (!m || !sameToken(m[1])) { socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n"); return; }
  socket.on("error", () => {});
  if (!wsAccept(req, socket)) { socket.end("HTTP/1.1 400 Bad Request\r\n\r\n"); return; }
  socket.setNoDelay(true);
  wispSession(socket);
});

/* Fixed arguments per AI CLI. The prompt is never an argument. */
const AI_CLIS = {
  claude: (model, system) => ["-p", "--output-format", "text"]
    .concat(model ? ["--model", model] : [])
    .concat(system ? ["--append-system-prompt", system] : [])
    .concat(["--disallowedTools", "Bash", "Edit", "Write", "NotebookEdit", "MultiEdit"]),
  codex: (model) => ["exec", "--skip-git-repo-check", "--sandbox", "read-only", "--ephemeral"]
    .concat(model ? ["-m", model] : [])
    .concat(["-"]),
};
// Starts with a letter or digit: "--dangerously-skip-permissions" is not a model.
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const shutdown = () => { for (const s of sessions.values()) { try { s.proc.kill("SIGHUP"); } catch {} } process.exit(0); };
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

(function listen(i) {
  if (i >= PORTS.length) { console.error("No free port in", PORTS.join(", ")); process.exit(1); }
  server.once("error", () => listen(i + 1));
  server.listen(PORTS[i], "127.0.0.1", () => {
    const port = PORTS[i];
    const agents = detectAgents().map((a) => a.name);
    console.log(`Web-AIOS bridge ${VERSION} on http://127.0.0.1:${port}`);
    console.log("Workspace: " + ROOT);
    console.log("AI CLIs found: " + (["claude", "codex"].filter(onPath).join(", ") || "none"));
    console.log("Terminal agents: " + (agents.join(", ") || "none found on PATH"));
    console.log("Terminals: " + (PTY_MODE === "python3" ? "python3 pty (resizable)" : PTY_MODE === "script" ? "script(1) (fixed size)" : "unavailable (needs python3)"));
    console.log("Local network: " + (ALLOW_LAN ? "ALLOWED (WEB_AIOS_BRIDGE_LAN=1)" : "refused (set WEB_AIOS_BRIDGE_LAN=1 to allow)"));
    console.log("");
    console.log("  Pair in one click:  " + `${APP}/#bridge=${encodeURIComponent(`http://127.0.0.1:${port}`)}&token=${TOKEN}`);
    console.log("  Pairing token:      " + TOKEN);
    console.log("");
    console.log("  For other agents:   MCP server " + `http://127.0.0.1:${port}/mcp` + " with header x-aurora-token (or Authorization: Bearer) set to the token");
    console.log("");
    console.log("Keep this window open while you use it. Ctrl-C ends the session and invalidates the token.");
  });
})(0);
