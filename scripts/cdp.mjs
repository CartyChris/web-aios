// Drive a page in a fresh headless Chrome and print what the script returns.
//
//   node scripts/cdp.mjs <script.js | -e "expr"> [--url=http://localhost:3190/] [--w=1280 --h=800]
//        [--mobile] [--shot=out.png] [--timeout=100] [--settle=2000] [--profile=dir]
//        [--phone | --cpu=4 --net=1638,150] [--idle=5]
//
// --phone is the profile the speed numbers in docs use: 375x812 touch, CPU 4x slower, 1.6 Mbit/s,
// 150 ms round trip. --cpu=N slows the page N times; --net=kbit,ms limits the link (down; up is 40%).
// --idle=S leaves the page alone for S seconds after it settles, then prints one line, IDLE {...}: the
// milliseconds of main-thread work per second the browser itself counted (task, script, layout, style).
// A page nobody touches should be near 0; one that redraws an animation every frame is not.
//
// The script runs in the page (top-level await works). Lines of the form
//   //#key Enter   //#type text   //#click x y   //#drag x1 y1 x2 y2 [hold]   //#release x y
//   //#wait ms   //#shot file.png
// between code blocks are REAL browser input, which synthetic events cannot stand in for.
// Page exceptions and console errors are printed under PAGE ERRORS. No dependency: Node's
// own WebSocket speaks the DevTools protocol. CHROME=path picks another Chromium.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const args = process.argv.slice(2);
const opt = (k, d) => { const x = args.find((s) => s.startsWith(`--${k}=`)); return x ? x.slice(k.length + 3) : d; };
const has = (k) => args.includes(`--${k}`);
const code = args[0] === "-e" ? args[1] : fs.readFileSync(args[0], "utf8");
const phone = has("phone"), mobile = has("mobile") || phone;
const W = +opt("w", phone ? 375 : 1280), H = +opt("h", phone ? 812 : 800);
const dir = opt("profile") ?? fs.mkdtempSync(path.join(os.tmpdir(), "cdp-"));
const chrome = spawn(process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${dir}`, "--no-first-run", "--no-default-browser-check", "--mute-audio", `--window-size=${W},${H}`, "about:blank"],
  { stdio: ["ignore", "ignore", "pipe"] });
const finish = (codeOut) => {
  try { chrome.kill("SIGKILL"); } catch { /* gone */ }
  setTimeout(() => { if (!opt("profile")) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); process.exit(codeOut); }, 300);
};
setTimeout(() => { console.error("TIMEOUT"); finish(3); }, +opt("timeout", 100) * 1000).unref();

try {
  const ws = await new Promise((ok, no) => {
    let b = "";
    chrome.stderr.on("data", (d) => { b += d; const m = /ws:\/\/\S+/.exec(b); if (m) ok(m[0]); });
    chrome.on("error", no);
    chrome.on("exit", () => no(new Error("chrome exited: " + b.slice(-300))));
  });
  const tabs = await (await fetch(`http://127.0.0.1:${new URL(ws).port}/json`)).json();
  const sock = new WebSocket(tabs.find((t) => t.type === "page").webSocketDebuggerUrl);
  await new Promise((ok) => { sock.onopen = ok; });
  let id = 0, loaded;
  const waiting = new Map(), errors = [];
  sock.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id) {
      const [ok, no] = waiting.get(m.id); waiting.delete(m.id);
      if (m.error) no(new Error(JSON.stringify(m.error))); else ok(m.result);
    } else if (m.method === "Runtime.exceptionThrown") {
      const d = m.params.exceptionDetails;
      errors.push((d.exception?.description || d.text).slice(0, 400));
    } else if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") {
      errors.push("console: " + m.params.args.map((x) => x.value ?? x.description ?? "").join(" ").slice(0, 400));
    } else if (m.method === "Page.loadEventFired") loaded?.();
    else if (m.method === "Page.javascriptDialogOpening") void send("Page.handleJavaScriptDialog", { accept: true });
  };
  const send = (method, params = {}) => new Promise((ok, no) => { waiting.set(++id, [ok, no]); sock.send(JSON.stringify({ id, method, params })); });
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const shoot = async (file) => fs.writeFileSync(file, Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data, "base64"));
  await send("Page.enable"); await send("Runtime.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: 1, mobile });
  if (mobile) await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  const cpu = +opt("cpu", phone ? 4 : 1), net = opt("net", phone ? "1638,150" : "");
  if (cpu > 1) await send("Emulation.setCPUThrottlingRate", { rate: cpu });
  if (net) {
    const [kbit, rtt] = net.split(",").map(Number);
    await send("Network.enable");
    await send("Network.emulateNetworkConditions", { offline: false, latency: rtt, downloadThroughput: (kbit * 1024) / 8, uploadThroughput: (kbit * 1024 * 0.4) / 8 });
  }
  const ready = new Promise((r) => { loaded = r; });
  await send("Page.navigate", { url: opt("url", "http://localhost:3190/") });
  await ready; await pause(+opt("settle", 2000));
  if (+opt("idle", 0) > 0) {
    await send("Performance.enable");
    const counters = async () => Object.fromEntries((await send("Performance.getMetrics")).metrics.map((x) => [x.name, x.value]));
    const secs = +opt("idle", 0), a = await counters(), t0 = Date.now();
    await pause(secs * 1000);
    const b = await counters(), per = (k) => Math.round(((b[k] - a[k]) / ((Date.now() - t0) / 1000)) * 1000);
    console.log("IDLE", JSON.stringify({ seconds: secs, taskMsPerSec: per("TaskDuration"), scriptMsPerSec: per("ScriptDuration"), layoutMsPerSec: per("LayoutDuration"), styleMsPerSec: per("RecalcStyleDuration") }));
  }

  const KEYS = { Enter: [13, "\r"], Escape: [27], ArrowLeft: [37], ArrowUp: [38], ArrowRight: [39], ArrowDown: [40], Space: [32, " "], Tab: [9], Backspace: [8] };
  const input = {
    wait: (v) => pause(+v),
    shot: shoot,
    type: (text) => send("Input.insertText", { text }),
    async click(v) {
      const [x, y] = v.split(" ").map(Number);
      for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", clickCount: type === "mouseMoved" ? 0 : 1 });
    },
    async drag(v) { // x1 y1 x2 y2 [hold]: "hold" leaves the button down
      const [x1, y1, x2, y2] = v.split(" ").map(Number);
      const at = (type, x, y) => send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: x1, y: y1 });
      await at("mousePressed", x1, y1);
      for (let i = 1; i <= 12; i++) await at("mouseMoved", x1 + ((x2 - x1) * i) / 12, y1 + ((y2 - y1) * i) / 12);
      if (!v.endsWith("hold")) await at("mouseReleased", x2, y2);
    },
    async release(v) { const [x, y] = v.split(" ").map(Number); await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 }); },
    async key(v) {
      const [vk, text] = KEYS[v] ?? [v.toUpperCase().charCodeAt(0), v];
      const key = v === "Space" ? " " : v, c = KEYS[v] ? v : `Key${v.toUpperCase()}`;
      for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key, code: c, windowsVirtualKeyCode: vk, ...(type === "keyDown" && text ? { text } : {}) });
    },
  };
  let out;
  for (const part of code.split(/^(?=\/\/#)/m)) {
    const m = /^\/\/#(\w+) ?(.*)\n?/.exec(part);
    if (m) await input[m[1]](m[2]);
    const body = m ? part.slice(m[0].length) : part;
    if (!body.trim()) continue;
    const r = await send("Runtime.evaluate", { expression: body, awaitPromise: true, returnByValue: true, userGesture: true, replMode: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    out = r.result.value;
  }
  if (opt("shot")) await shoot(opt("shot"));
  console.log(JSON.stringify(out, null, 1));
  if (errors.length) console.log("PAGE ERRORS:", JSON.stringify([...new Set(errors)].slice(0, 12), null, 1));
  finish(0);
} catch (e) { console.error(String(e.stack ?? e)); finish(1); }
