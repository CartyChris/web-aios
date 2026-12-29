// What the checks in library.e2e.mjs share: opening the desktop with something already saved,
// pressing controls by name, taking what a Download button saves, giving a file to a file input,
// and a second DevTools connection that sees every request and every error, framed apps included.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BASE } from "./browser.mjs";
import { launch, settled } from "./report.mjs";

export const ORIGIN = new URL(BASE).origin;
/** A page of this origin with no app in it: storage can be read and written with nobody saving over it. */
const QUIET = `${ORIGIN}/icon-192.png`;
const THREE = fileURLToPath(new URL("../node_modules/three", import.meta.url));

/** Watch one page from outside the driver, which knows only the page's own frame: a sandboxed frame can
 *  live in a process of its own. Nothing here may reach another host, so those requests are refused,
 *  except the 3D library of the framed games, which is answered with the copy the project installs. */
let marks = 0;
async function watch(b, p) {
  const port = fs.readFileSync(path.join(b.dir, "DevToolsActivePort"), "utf8").split("\n")[0];
  // The driver keeps the page's address to itself, so the page says which one it is.
  const mark = `watch-${++marks}`;
  await p.run((x) => { location.hash = x; }, mark);
  let target;
  for (let i = 0; !target && i < 50; i++, await p.pause(60)) target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((x) => x.url.endsWith(`#${mark}`));
  if (!target) throw new Error("The page to watch is not in the browser's list.");
  const sock = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, no) => { sock.onopen = ok; sock.onerror = no; });
  let last = 0;
  const waiting = new Map(), documents = new Map(), requests = [], errors = [];
  const send = (sessionId, method, params = {}) => new Promise((ok, no) => {
    waiting.set(++last, [ok, no]);
    sock.send(JSON.stringify({ id: last, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  const answer = ({ requestId, request }) => {
    const url = new URL(request.url);
    if (url.origin === ORIGIN || !/^https?:$/.test(url.protocol)) return ["Fetch.continueRequest", { requestId }];
    const lib = /^\/(?:npm\/)?three@[\d.]+(\/.+)$/.exec(url.pathname), file = lib && path.join(THREE, lib[1]);
    if (!file || !fs.existsSync(file)) return ["Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }];
    return ["Fetch.fulfillRequest", {
      requestId, responseCode: 200, body: fs.readFileSync(file).toString("base64"),
      responseHeaders: [{ name: "content-type", value: "text/javascript" }, { name: "access-control-allow-origin", value: "*" }],
    }];
  };
  const listen = (session) => Promise.all([
    ["Network.enable"], ["Runtime.enable"], ["Fetch.enable", { patterns: [{ urlPattern: "*" }] }],
    // The service worker would answer for the page, and its own requests are not seen here.
    ["Network.setBypassServiceWorker", { bypass: true }],
    ["Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }],
    ["Runtime.runIfWaitingForDebugger"],
    // A worker knows only some of these.
  ].map(([method, params]) => send(session, method, params).catch(() => {})));
  sock.onmessage = (e) => {
    const m = JSON.parse(e.data), at = m.sessionId ?? "", x = m.params;
    if (m.id) {
      const [ok, no] = waiting.get(m.id) ?? []; waiting.delete(m.id);
      if (m.error) no?.(new Error(m.error.message)); else ok?.(m.result);
    } else if (m.method === "Target.attachedToTarget") void listen(x.sessionId);
    else if (m.method === "Fetch.requestPaused") void send(at, ...answer(x)).catch(() => {});
    else if (m.method === "Network.requestWillBeSent") requests.push(x.request.url);
    else if (m.method === "Runtime.exceptionThrown") errors.push((x.exceptionDetails.exception?.description ?? x.exceptionDetails.text).slice(0, 600));
    else if (m.method === "Runtime.executionContextCreated" && x.context.auxData?.isDefault) documents.set(`${at}|${x.context.id}`, [at, x.context.id]);
    else if (m.method === "Runtime.executionContextDestroyed") documents.delete(`${at}|${x.executionContextId}`);
    else if (m.method === "Runtime.executionContextsCleared") { for (const [k, [s]] of documents) if (s === at) documents.delete(k); }
  };
  await listen("");
  /** Run a function in the document whose title starts with `title`, whichever frame holds it. */
  const inside = async (title, fn, ...args) => {
    for (const [session, contextId] of [...documents.values()]) {
      const go = (expression) => send(session, "Runtime.evaluate", { expression, contextId, returnByValue: true, awaitPromise: true }).then((r) => r.result.value, () => undefined);
      if (await go(`document.title.startsWith(${JSON.stringify(title)})`) === true) return go(`(${fn})(...${JSON.stringify(args)})`);
    }
    return undefined;
  };
  return { requests, errors, inside };
}

const booted = () => !!window.__aios && window.__aios.apps.length > 0;

/** A tab with the desktop in it. `saved` is what an earlier visit left in localStorage. */
export async function openTab(b, { saved, focus = true } = {}) {
  const p = await b.page({ url: null });
  p.net = await watch(b, p);
  // A game pauses when its page loses the focus, which a headless page may never have had.
  if (focus) await p.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  if (saved) await leaveBehind(p, saved); else await p.go(BASE);
  await p.until("the desktop to boot", booted);
  return p;
}
export async function start(t, opts) {
  const b = await launch({ width: 1440, height: 960 });
  t.after(() => b.close());
  return { b, p: await openTab(b, opts) };
}

/** Change what is saved while no desktop is open, then open it. `fn` runs in the page, or give the values to save. */
export async function leaveBehind(p, change, ...args) {
  await p.go(QUIET);
  if (typeof change === "function") await p.run(change, ...args);
  else await p.run((all) => { for (const [k, v] of Object.entries(all)) localStorage.setItem(k, JSON.stringify(v)); }, change);
  await p.go(BASE);
  await p.until("the desktop to boot", booted);
}
export async function reload(p) {
  await p.reload();
  await p.until("the desktop to boot again", booted);
}
/** Do something that makes the page load itself again, and wait for the new one. */
export async function reloading(p, act) {
  await p.run(() => { window.__before = true; });
  await act();
  await p.until("the page to load again", () => !window.__before && !!window.__aios && window.__aios.apps.length > 0);
}

/** Open an app as large as the desktop allows. Returns the selector of its window. */
export async function openApp(p, app, args = {}) {
  const id = await p.run((a, x) => {
    const wm = window.__aios.stores.wm.getState(), win = window.__aios.open(a, x);
    if (window.__aios.stores.wm.getState().windows.find((w) => w.id === win).state !== "maximized") wm.toggleMaximize(win);
    return win;
  }, app, args);
  return `[data-window-id="${id}"]`;
}
export const closeAll = (p) => p.run(() => window.__aios.stores.wm.getState().closeAll());

/** Press a control with a real click. `name` is its accessible name (a "*" at the end: starts with). It has to
 *  stand still and be on top where it is pressed, so a covered control fails here instead of being missed. */
export async function tap(p, scope, selector, name = null) {
  const spot = (scope, selector, name) => {
    const called = (e) => (e.getAttribute("aria-label") ?? e.textContent).replace(/\s+/g, " ").trim();
    const fits = (e) => name === null || (name.endsWith("*") ? called(e).startsWith(name.slice(0, -1)) : called(e) === name);
    const el = [...(document.querySelector(scope)?.querySelectorAll(selector) ?? [])].find(fits);
    if (!el || el.disabled) return el ? "disabled" : null;
    el.scrollIntoView({ block: "nearest", inline: "nearest" });
    const r = el.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2, top = document.elementFromPoint(x, y);
    return r.width > 0 && top && el.contains(top) ? { x, y } : `covered by ${top?.tagName} ${top?.getAttribute("aria-label") ?? ""}`;
  };
  const end = Date.now() + 15_000;
  let was;
  for (;;) {
    const at = await p.run(spot, scope, selector, name).catch((e) => e.message);
    if (at?.x !== undefined && was?.x === at.x && was.y === at.y) { await p.click(at.x, at.y); return; }
    if (Date.now() > end) throw new Error(`Could not press ${name ?? selector} in ${scope}: ${JSON.stringify(at) ?? "it is not there"}`);
    was = at;
    if (at?.x !== undefined) await settled(p);
    await p.pause(60);
  }
}

/** Everything a person can read in a window, what is typed in its fields included. */
export const shows = (p, scope, text) => p.until(`${scope} to show "${text}"`, (s, x) => {
  const w = document.querySelector(s);
  return !!w && [w.innerText, ...[...w.querySelectorAll("input, textarea")].map((e) => e.value)].join("\n").includes(x);
}, [scope, text]);
/** Open one app with nothing else on the desktop and wait until it shows `text`. */
export async function reads(p, app, args, text) {
  await closeAll(p);
  const w = await openApp(p, app, args);
  await shows(p, w, text);
  return w;
}

/** The file a Download or Export button makes: its name and its text. Headless Chrome has nowhere to save it. */
export async function savedBy(p, act) {
  await p.run(() => {
    if (window.__saved) { window.__saved.length = 0; return; }
    const saved = window.__saved = [], blobs = new Map(), make = URL.createObjectURL, click = HTMLAnchorElement.prototype.click;
    URL.createObjectURL = (o) => { const u = make.call(URL, o); blobs.set(u, o); return u; };
    HTMLAnchorElement.prototype.click = function () {
      const blob = this.download && blobs.get(this.href), name = this.download;
      if (blob) void blob.text().then((text) => saved.push({ name, text })); else click.call(this);
    };
  });
  await act();
  return p.until("a file to be saved", () => window.__saved[0]);
}

/** Give a file with this text to a file input, as the browser's own dialog would. */
export async function giveFile(t, p, selector, name, text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-file-")), file = path.join(dir, name);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(file, text);
  await p.until(`${selector} to be there`, (s) => !!document.querySelector(s), [selector]);
  const { result } = await p.send("Runtime.evaluate", { expression: `document.querySelector(${JSON.stringify(selector)})` });
  await p.send("DOM.setFileInputFiles", { files: [file], objectId: result.objectId });
}
