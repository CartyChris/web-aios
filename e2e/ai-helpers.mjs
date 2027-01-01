// What the AI checks share: a scripted model to talk to, and a few ways to act on a window by
// the words a person reads there.
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BASE } from "./browser.mjs";
import { settled } from "./report.mjs";

const STUB = fileURLToPath(new URL("../scripts/stub-model.mjs", import.meta.url));

const listen = (server) => new Promise((ok, no) => { server.once("error", no); server.listen(0, () => ok(server.address().port)); });
async function freePort() {
  const s = http.createServer();
  const port = await listen(s);
  await new Promise((ok) => s.close(ok));
  return port;
}

export async function eventually(label, fn, timeout = 15_000) {
  for (const end = Date.now() + timeout; ; await new Promise((r) => setTimeout(r, 50))) {
    if (fn()) return;
    if (Date.now() > end) throw new Error(`Never happened within ${timeout} ms: ${label}`);
  }
}

/** Start scripts/stub-model.mjs with these rules. The page talks to it through a small relay,
 *  which can keep an answer back: that is how a check gets a model that is still working.
 *  "{{model}}" in a reply becomes the name of the model that was asked. */
export async function startModel(t, rules) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-model-"));
  const file = path.join(dir, "rules.json");
  fs.writeFileSync(file, JSON.stringify(rules));
  const port = await freePort();
  const proc = spawn(process.execPath, [STUB, file, String(port)], { stdio: ["ignore", "pipe", "pipe"] });
  const model = {
    url: "",
    /** The requests the stub answered, from its own log. */
    asked: [],
    /** The model each request named, as it arrived here. */
    names: [],
    /** What each request said, whole. */
    bodies: [],
    /** Given a request, a [status, words] to refuse it with, or nothing to let it through. */
    refuse: null,
    delay: 0,
    /** Given the last message, whether to keep the answer back until release(). */
    hold: null,
    held: [],
    release() { for (const go of model.held.splice(0)) go(); },
  };
  let out = "";
  proc.stdout.on("data", (d) => {
    const lines = (out += d).split("\n");
    out = lines.pop();
    for (const l of lines) model.asked.push(JSON.parse(l));
  });
  await new Promise((ok, no) => {
    let said = "";
    proc.stderr.on("data", (d) => { said += d; if (said.includes("listening")) ok(); });
    proc.once("exit", () => no(new Error(`The stub model stopped: ${said}`)));
  });

  const answer = async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    const asks = req.method === "POST" ? JSON.parse(body) : null;
    if (asks) {
      model.names.push(asks.model); model.bodies.push(asks);
      const no = model.refuse?.(asks);
      if (no) { res.writeHead(no[0], { "content-type": "application/json", "access-control-allow-origin": "*" }); res.end(JSON.stringify({ error: { message: no[1] } })); return; }
      if (model.delay) await new Promise((r) => setTimeout(r, model.delay));
      if (!res.destroyed && model.hold?.(asks.messages.at(-1).content)) {
        await new Promise((go) => {
          model.held.push(go);
          res.once("close", () => { model.held = model.held.filter((x) => x !== go); go(); });
        });
      }
      // The page went away while it waited: a real server would stop too.
      if (res.destroyed) return;
    }
    const r = await fetch(`http://localhost:${port}${req.url}`, { method: req.method, ...(asks ? { body, headers: { "content-type": "application/json" } } : {}) });
    const text = (await r.text()).replaceAll("{{model}}", asks?.model ?? "");
    res.writeHead(r.status, Object.fromEntries([...r.headers].filter(([k]) => k === "content-type" || k.startsWith("access-control-"))));
    res.end(text);
  };
  // An answer that breaks off (the test is over, the stub is gone) is a closed connection.
  const relay = http.createServer((req, res) => { answer(req, res).catch(() => res.destroy()); });
  model.url = `http://localhost:${await listen(relay)}/v1`;
  t.after(() => {
    model.release();
    relay.close();
    relay.closeAllConnections();
    proc.kill("SIGKILL");
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return model;
}

/** Choose the scripted model in Settings, as the "LM Studio (local)" provider. */
export const chooseModel = (p, model) => p.run((url) => {
  const { setAI } = window.__aios.stores.settings.getState();
  setAI("provider", "lmstudio"); setAI("model", "stub-model"); setAI("baseUrls", { lmstudio: url });
}, model.url);

/** Open an app, or bring forward the window it already has. Returns the window's selector. */
export async function openApp(p, appId, args) {
  const id = await p.run((app, given) => {
    const wm = window.__aios.stores.wm.getState();
    const have = wm.windows.find((w) => w.appId === app);
    if (have) { wm.focus(have.id); return have.id; }
    return window.__aios.open(app, given ?? undefined);
  }, appId, args ?? null);
  const win = `[data-window-id="${id}"]`;
  await p.until(`${appId} to draw`, (s) => document.querySelectorAll(`${s} .app-surface button`).length > 0, [win]);
  return win;
}

export async function reload(p) {
  await p.reload();
  await p.until("the desktop to boot again", () => !!window.__aios && window.__aios.apps.length > 0);
}

/** Press, with a real mouse event, the first thing `selector` finds that is on screen and has
 *  this name (its text or its label; a RegExp matches part of one). Waits until it is enabled
 *  and nothing lies over it, so a covered control fails here instead of being clicked through. */
export async function press(p, selector, name = null) {
  const want = name instanceof RegExp ? { source: name.source, flags: name.flags } : name;
  const place = () => p.until(`${name ?? selector} to be ready to press in ${selector}`, (sel, w) => {
    const re = w?.source ? new RegExp(w.source, w.flags) : null;
    const named = (el) => w === null || [el.textContent.trim(), el.getAttribute("aria-label")].some((n) => n !== null && (re ? re.test(n) : n === w));
    const el = [...document.querySelectorAll(sel)].find((x) => x.getBoundingClientRect().width > 0 && named(x));
    if (!el) throw new Error("It is not on screen.");
    if (el.disabled) throw new Error("It is disabled.");
    el.scrollIntoView({ block: "nearest" });
    const r = el.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
    const top = document.elementFromPoint(x, y);
    if (!el.contains(top)) throw new Error(`It is covered by ${top?.outerHTML.slice(0, 160)}`);
    return { x, y };
  }, [selector, want]);
  await place();
  await settled(p);
  const at = await place();
  await p.click(at.x, at.y);
}

/** Type into a box with real input, in place of what it holds. */
export async function write(p, selector, text) {
  await press(p, selector);
  await p.until(`${selector} to take the keyboard`, (s) => {
    const el = document.querySelector(s);
    if (document.activeElement !== el) return false;
    el.select();
    return true;
  }, [selector]);
  await p.type(text);
  await p.until(`${selector} to hold what was typed`, (s, v) => document.querySelector(s)?.value === v, [selector, text]);
}

/** Wait until the words on screen inside `selector` match. */
export const says = (p, selector, re, timeout) => p.until(`${selector} to say ${re}`, (s, source, flags) => {
  const text = document.querySelector(s)?.innerText;
  if (text === undefined) throw new Error("It is not on screen.");
  if (!new RegExp(source, flags).test(text)) throw new Error(`It says: ${text.replace(/\s*\n\s*/g, " | ").slice(0, 700)}`);
  return true;
}, [selector, re.source, re.flags], timeout);

export const wordsIn = (p, selector) => p.run((s) => document.querySelector(s)?.innerText ?? "", selector);
export const count = (p, selector) => p.run((s) => document.querySelectorAll(s).length, selector);

/** Every request the page sends from now on, over a second connection to the same page. */
export async function recordRequests(b) {
  const port = fs.readFileSync(path.join(b.dir, "DevToolsActivePort"), "utf8").split("\n")[0];
  const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const sock = new WebSocket(pages.find((x) => x.type === "page" && x.url.startsWith(BASE)).webSocketDebuggerUrl);
  await new Promise((ok, no) => { sock.onopen = ok; sock.onerror = no; });
  const sent = [];
  await new Promise((ok) => {
    sock.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id === 1) ok();
      else if (m.method === "Network.requestWillBeSent") sent.push({ url: m.params.request.url, body: m.params.request.postData ?? "" });
    };
    sock.send(JSON.stringify({ id: 1, method: "Network.enable" }));
  });
  return sent;
}
