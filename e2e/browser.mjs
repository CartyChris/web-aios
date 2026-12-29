// A small headless-Chrome driver for the browser checks. No dependency: Node's own WebSocket
// speaks the DevTools protocol, as in scripts/cdp.mjs (which is the command-line version).
// CHROME=path picks the browser; otherwise the usual places are tried.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CANDIDATES = [
  process.env.CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser",
].filter(Boolean);

export const BASE = process.env.E2E_URL ?? "http://localhost:3190/";
export const SHOTS = process.env.E2E_SHOTS ?? path.join(os.tmpdir(), "web-aios-shots");

const KEYS = {
  Enter: [13, "\r"], Escape: [27], ArrowLeft: [37], ArrowUp: [38], ArrowRight: [39], ArrowDown: [40],
  Space: [32, " "], Tab: [9], Backspace: [8], Delete: [46], Home: [36], End: [35], F2: [113],
};
const MODS = { alt: 1, ctrl: 2, meta: 4, shift: 8 };

/** What a key press reports. A single letter or digit has a code of its own; any other character is
 *  sent as its text alone, because its character code is some other key's number: "." is 46, Delete. */
export function keyEvent(name) {
  const [vk, text] = KEYS[name] ?? [/^[a-z0-9]$/i.test(name) ? name.toUpperCase().charCodeAt(0) : 0, name.length === 1 ? name : undefined];
  const code = KEYS[name] ? name : /^[a-z]$/i.test(name) ? `Key${name.toUpperCase()}` : /^\d$/.test(name) ? `Digit${name}` : name.length > 1 ? name : "";
  return { key: name === "Space" ? " " : name, code, vk, text };
}

/** Noise that says nothing about the page: a favicon or a third-party host the runner cannot reach. */
const NOISE = [/Failed to load resource/i, /net::ERR_/i];

/** Start one browser. `profile` keeps storage between launches, as a returning visitor's would be. */
export async function launch({ width = 1280, height = 800, mobile = false, profile } = {}) {
  const exe = CANDIDATES.find((p) => fs.existsSync(p));
  if (!exe) throw new Error("No Chrome found. Set CHROME to its path.");
  const dir = profile ?? fs.mkdtempSync(path.join(os.tmpdir(), "e2e-"));
  const proc = spawn(exe, [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${dir}`, "--no-first-run", "--no-default-browser-check",
    "--mute-audio", "--no-sandbox", "--disable-dev-shm-usage", "--enable-unsafe-swiftshader",
    // Chrome's on-device model must never start a download from a test run.
    "--disable-features=OptimizationGuideOnDeviceModel,PromptAPIForGeminiNano",
    `--window-size=${width},${height}`, "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  const endpoint = await new Promise((ok, no) => {
    let b = "";
    proc.stderr.on("data", (d) => { b += d; const m = /ws:\/\/\S+/.exec(b); if (m) ok(m[0]); });
    proc.on("error", no);
    proc.on("exit", () => no(new Error("Chrome exited: " + b.slice(-300))));
  });
  const port = new URL(endpoint).port;

  async function page({ url = BASE, settle = 600 } = {}) {
    const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
    const sock = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((ok) => { sock.onopen = ok; });
    let id = 0, onLoad = null;
    const waiting = new Map(), errors = [], refused = [];
    sock.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id) {
        const [ok, no] = waiting.get(m.id) ?? []; waiting.delete(m.id);
        if (m.error) no?.(new Error(JSON.stringify(m.error))); else ok?.(m.result);
      } else if (m.method === "Runtime.exceptionThrown") {
        const d = m.params.exceptionDetails;
        errors.push((d.exception?.description || d.text).slice(0, 600));
      } else if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") {
        const text = m.params.args.map((x) => x.value ?? x.description ?? "").join(" ").slice(0, 600);
        if (!NOISE.some((r) => r.test(text))) errors.push("console: " + text);
      } else if (m.method === "Log.entryAdded") {
        // Chrome's words for a load our own policy stopped. "ancestor" is another site that will not be framed.
        const { text, url = "" } = m.params.entry;
        if (/Content Security Policy/i.test(text) && !/ancestor/i.test(text)) refused.push(`${text} ${url}`.slice(0, 600));
      } else if (m.method === "Page.loadEventFired") onLoad?.();
      else if (m.method === "Page.javascriptDialogOpening") void send("Page.handleJavaScriptDialog", { accept: true, ...(m.params.type === "prompt" && api.answer !== undefined ? { promptText: api.answer } : {}) });
    };
    const send = (method, params = {}) => new Promise((ok, no) => { waiting.set(++id, [ok, no]); sock.send(JSON.stringify({ id, method, params })); });
    const pause = (ms) => new Promise((r) => setTimeout(r, ms));
    await send("Page.enable"); await send("Runtime.enable"); await send("Log.enable");
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
    if (mobile) await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });

    /** Run a function in the page and return its value. Arguments must be JSON. */
    const run = async (fn, ...args) => {
      const expression = typeof fn === "string" ? fn : `(${fn})(...${JSON.stringify(args)})`;
      const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    };
    /** Poll the page until `fn` is truthy; the thrown error names what never happened. */
    const until = async (label, fn, args = [], timeout = 15000) => {
      const end = Date.now() + timeout;
      let last;
      while (Date.now() < end) {
        try { last = await run(fn, ...args); if (last) return last; } catch (e) { last = String(e.message ?? e).split("\n")[0]; }
        await pause(80);
      }
      throw new Error(`Never happened within ${timeout} ms: ${label}. Last value: ${JSON.stringify(last)}`);
    };
    const go = async (to) => {
      const ready = new Promise((r) => { onLoad = r; });
      await send("Page.navigate", { url: to });
      await ready; await pause(settle);
    };
    const mouse = (type, x, y, extra = {}) => send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1, ...extra });
    const click = async (x, y) => { await mouse("mouseMoved", x, y, { button: "none", clickCount: 0 }); await mouse("mousePressed", x, y); await mouse("mouseReleased", x, y); };
    const api = {
      send, run, until, go, pause, errors, click,
      /** Loads the page's Content-Security-Policy stopped, in Chrome's words. */
      refused,
      /** What a prompt() is answered with. Every dialog is accepted. */
      answer: undefined,
      /** Click the centre of the first match, with a real mouse event. */
      async clickOn(selector) {
        const at = await until(`${selector} to be on screen`, (s) => {
          const el = document.querySelector(s); if (!el) return null;
          el.scrollIntoView({ block: "center" });
          const r = el.getBoundingClientRect(); return r.width > 0 ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;
        }, [selector]);
        await click(at.x, at.y);
      },
      async drag(x1, y1, x2, y2) {
        await mouse("mouseMoved", x1, y1, { button: "none", clickCount: 0 });
        await mouse("mousePressed", x1, y1, { buttons: 1 });
        for (let i = 1; i <= 10; i++) await mouse("mouseMoved", x1 + ((x2 - x1) * i) / 10, y1 + ((y2 - y1) * i) / 10, { buttons: 1 });
        await mouse("mouseReleased", x2, y2, { buttons: 0 });
      },
      type: (text) => send("Input.insertText", { text }),
      /** key("s", "ctrl") or key("Enter"). */
      async key(name, ...mods) {
        const { key, code, vk, text } = keyEvent(name);
        const modifiers = mods.reduce((n, m) => n | MODS[m], 0);
        const plain = !(modifiers & (MODS.ctrl | MODS.meta | MODS.alt));
        for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key, code, modifiers, windowsVirtualKeyCode: vk, ...(type === "keyDown" && text && plain ? { text } : {}) });
      },
      async shot(name) {
        fs.mkdirSync(SHOTS, { recursive: true });
        const file = path.join(SHOTS, `${name}.png`);
        fs.writeFileSync(file, Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data, "base64"));
        return file;
      },
      reload: async () => { const ready = new Promise((r) => { onLoad = r; }); await send("Page.reload"); await ready; await pause(settle); },
      close: () => fetch(`http://127.0.0.1:${port}/json/close/${target.id}`).catch(() => {}),
    };
    if (url) await go(url);
    return api;
  }

  /** The desktop, booted and ready to drive through window.__aios. */
  async function desktop(opts) {
    const p = await page(opts);
    await p.until("the desktop to boot", () => !!window.__aios && window.__aios.apps.length > 0);
    return p;
  }

  return {
    page, desktop, dir,
    close: () => new Promise((done) => {
      // Chrome's helpers write for a moment after the main process is gone, so a leftover temp
      // folder is retried and then left to the system: it must never fail a check that passed.
      proc.once("exit", () => {
        if (profile) return done();
        fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }, () => done());
      });
      proc.kill("SIGKILL");
    }),
  };
}
