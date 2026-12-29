// What the desktop checks share: a test wrapper, and presses a person could really make.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launch } from "./browser.mjs";

/** One check in a browser of its own. A failure leaves a picture; a page error is a failure. */
export function check(name, view, body) {
  test(name, { timeout: 90_000 }, async (t) => {
    const b = await launch(view);
    t.after(() => b.close());
    const p = await b.desktop();
    try {
      await body(p, t);
      assert.deepEqual(p.errors, [], "no page errors");
    } catch (e) {
      await p.shot(`failed-${name.replace(/\W+/g, "-").slice(0, 60)}`).catch(() => {});
      throw e;
    }
  });
}

/** The middle of the first match that is on screen, uncovered and holding still. `text` picks by
 *  accessible name: the whole name first, else how it starts. */
const middle = (css, text) => {
  const name = (el) => (el.getAttribute("aria-label") ?? el.textContent).trim();
  const all = [...document.querySelectorAll(css)];
  const el = text === null ? all[0] : all.find((e) => name(e) === text) ?? all.find((e) => name(e).startsWith(text));
  if (!el) return null;
  const at = () => { const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; };
  const open = ({ x, y }) => { const hit = document.elementFromPoint(x, y); return Boolean(hit && el.contains(hit)); };
  if (!open(at())) el.scrollIntoView({ block: "center" });
  const a = at();
  return new Promise((done) => setTimeout(() => {
    const b = at();
    done(open(b) && Math.hypot(a.x - b.x, a.y - b.y) < 0.5 ? b : null);
  }, 60));
};

/** Wait until something is on screen where a person could press it. Returns the place. */
export const seen = (p, css, text = null, timeout = 15_000) =>
  p.until(`${css}${text === null ? "" : ` "${text}"`} to be on screen and uncovered`, middle, [css, text], timeout);

export async function tap(p, css, text = null) {
  const at = await seen(p, css, text);
  await p.click(at.x, at.y);
}

async function press(p, { x, y }, extra) {
  for (const type of ["mousePressed", "mouseReleased"]) await p.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1, ...extra });
}
/** Shift and click: selects a desktop icon without opening it. */
export const shiftTap = async (p, css) => press(p, await seen(p, css), { modifiers: 8 });
export async function doubleTap(p, css, text = null) {
  const at = await seen(p, css, text);
  await p.click(at.x, at.y);
  await press(p, at, { clickCount: 2 });
}

/** Open an app as set-up. Returns the selector of its window. */
export async function openApp(p, id) {
  const win = await p.run((app) => window.__aios.open(app), id);
  assert.ok(win, `there is an app called ${id}`);
  return `[data-window-id="${win}"]`;
}

/** Where a window is, once it has stopped moving; null when it is not on screen. */
export const place = (p, win) => p.until(`${win} to hold still`, async (css) => {
  const read = () => { const r = document.querySelector(css)?.getBoundingClientRect(); return r ? [r.x, r.y, r.width, r.height].map(Math.round) : "gone"; };
  const a = JSON.stringify(read());
  await new Promise((r) => setTimeout(r, 150));
  return a === JSON.stringify(read()) ? { at: JSON.parse(a) } : null;
}, [win]).then(({ at }) => (at === "gone" ? null : at));

/** Wait until a window's size and place are, or are no longer, `rect`. Returns where it is. */
export async function placeWhere(p, win, label, ok) {
  let now;
  for (const end = Date.now() + 8000; Date.now() < end;) if (ok(now = await place(p, win))) return now;
  throw new Error(`Never happened: ${label}. The window is at ${JSON.stringify(now)}`);
}

export const file = (p, at) => p.run((x) => window.__aios.stores.vfs.getState().read(x)?.content ?? null, at);
export const saveFiles = (p, files) => p.run((all) => { for (const [at, text] of Object.entries(all)) window.__aios.stores.vfs.getState().write(at, text); }, files);

/** Give a file input real files from this computer, as its dialog would. */
export async function chooseFiles(p, css, files) {
  const { result } = await p.send("Runtime.evaluate", { expression: `document.querySelector(${JSON.stringify(css)})` });
  assert.ok(result.objectId, `${css} exists`);
  await p.send("DOM.setFileInputFiles", { objectId: result.objectId, files });
}

export function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-files-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const listen = (server) => new Promise((ok, no) => { server.once("error", no); server.listen(0, () => ok(server.address().port)); });

/** scripts/stub-model.mjs behind a door: a request waits until `answer()`, however slow the
 *  machine is. Points the page's LM Studio provider at it. */
export async function slowModel(p, t, rules) {
  const probe = http.createServer();
  const stubPort = await listen(probe);
  await new Promise((r) => probe.close(r));
  const rulesFile = path.join(tempDir(t), "rules.json");
  fs.writeFileSync(rulesFile, JSON.stringify(rules));
  const stub = spawn(process.execPath, [fileURLToPath(new URL("../scripts/stub-model.mjs", import.meta.url)), rulesFile, String(stubPort)], { stdio: ["ignore", "ignore", "pipe"] });
  t.after(() => stub.kill());
  await new Promise((ok, no) => { stub.stderr.on("data", (d) => /listening/.test(d) && ok()); stub.once("exit", () => no(new Error("The stub model stopped."))); });

  let answer, asked;
  const open = new Promise((r) => { answer = r; }), arrived = new Promise((r) => { asked = r; });
  const door = http.createServer(async (req, res) => {
    const parts = [];
    for await (const c of req) parts.push(c);
    if (req.method === "POST") { asked(); await open; }
    const r = await fetch(`http://localhost:${stubPort}${req.url}`, { method: req.method, ...(parts.length ? { body: Buffer.concat(parts) } : {}) });
    const body = Buffer.from(await r.arrayBuffer());
    res.writeHead(r.status, Object.fromEntries([...r.headers].filter(([k]) => k === "content-type" || k.startsWith("access-control-"))));
    res.end(body);
  });
  const port = await listen(door);
  t.after(() => { answer(); door.closeAllConnections(); door.close(); });
  await p.run((base) => {
    const s = window.__aios.stores.settings.getState();
    s.setAI("baseUrls", { lmstudio: base }); s.setAI("provider", "lmstudio"); s.setAI("model", "stub-model");
  }, `http://localhost:${port}/v1`);
  const late = () => new Promise((_, no) => { setTimeout(() => no(new Error("The app never asked the model.")), 15_000).unref(); });
  return { asked: () => Promise.race([arrived, late()]), answer };
}
