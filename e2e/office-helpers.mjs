// Shared by office.e2e.mjs: windows, real keys, files in and files out.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inflateRawSync } from "node:zlib";
import { launch } from "./browser.mjs";

/** A booted desktop in its own browser. Motion is off so that nothing is measured half way through an animation. */
export async function start(t, view = {}) {
  const b = await launch({ width: 1500, height: 1000, ...view });
  t.after(() => b.close());
  const p = await b.desktop();
  await drawn(p);
  await p.run(() => window.__aios.stores.settings.getState().set("motion", false));
  return p;
}

const drawn = (p) => p.until("the desktop to be drawn", () => !!document.querySelector(".os-root"));
export async function reload(p) { await p.reload(); await drawn(p); }

/** The front window of an app, as a selector, once the app has drawn. */
export async function windowOf(p, app) {
  const found = await p.until(`${app} to open`, (id) => {
    const w = window.__aios.stores.wm.getState().windows.filter((x) => x.appId === id).sort((a, b) => b.z - a.z)[0];
    const sel = w && `[data-window-id="${w.id}"]`;
    return sel && document.querySelector(`${sel} [data-office]`) ? sel : null;
  }, [app]);
  await p.pause(150); // Writer puts its text on the page, and Sheets measures its grid, just after the first drawing.
  return found;
}

/** Close everything, then open one app: on a new document, or on `doc` written to a file first. */
export async function open(p, app, doc) {
  await p.run((id, file, content) => {
    const { wm, vfs } = window.__aios.stores;
    wm.getState().closeAll();
    if (file) { vfs.getState().mkdir("/documents"); vfs.getState().write(file, content); }
    window.__aios.open(id, file ? { path: file } : undefined);
  }, app, doc?.path ?? null, doc ? JSON.stringify(doc.data) : null);
  return windowOf(p, app);
}

/** Wait until a file of this kind in the OS holds `text`. */
export const saved = (p, ext, text) => p.until(`a .${ext} file holding ${text}`, (e, s) =>
  Object.values(window.__aios.stores.vfs.getState().nodes).find((n) => n.path.endsWith(`.${e}`) && n.content?.includes(s))?.path, [ext, text]);

let marks = 0;
/** A selector for the element whose text starts with `text`, for controls told apart by their words. */
export async function saying(p, selector, text) {
  const n = String(++marks);
  await p.until(`${selector} saying "${text}"`, (s, says, id) => {
    const el = [...document.querySelectorAll(s)].find((e) => e.textContent.trim().startsWith(says));
    if (el) el.dataset.e2e = id;
    return !!el;
  }, [selector, text, n]);
  return `[data-e2e="${n}"]`;
}
export const clickText = async (p, selector, text) => p.clickOn(await saying(p, selector, text));
/** The field inside the label that starts with `text`. */
export const field = async (p, root, text) => `${await saying(p, `${root} label`, text)} .os-input`;

const VK = { " ": 32, "=": 187, ".": 190, ",": 188, "-": 189, "(": 57, ")": 48, ":": 186 };
/** Type one real key at a time. (browser.mjs's key() takes a character's own code for the key's:
 *  "." would arrive as Delete and "(" as the down arrow.) */
export async function keys(p, text, gap = 0) {
  for (const ch of text) {
    const windowsVirtualKeyCode = VK[ch] ?? (/[a-z0-9]/i.test(ch) ? ch.toUpperCase().charCodeAt(0) : 0);
    await p.send("Input.dispatchKeyEvent", { type: "keyDown", key: ch, text: ch, windowsVirtualKeyCode });
    await p.send("Input.dispatchKeyEvent", { type: "keyUp", key: ch, windowsVirtualKeyCode });
    if (gap) await p.pause(gap);
  }
}

export const rect = (p, selector) => p.until(`${selector} to be drawn`, (s) => {
  const r = document.querySelector(s)?.getBoundingClientRect();
  return r?.width ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height } : null;
}, [selector]);

/** Three clicks: select the whole field or paragraph. */
export async function selectAll(p, selector) {
  await p.clickOn(selector);
  const r = await rect(p, selector), at = { x: r.left + r.width / 2, y: r.top + r.height / 2, button: "left" };
  for (let clickCount = 1; clickCount <= 3; clickCount++) for (const type of ["mousePressed", "mouseReleased"]) await p.send("Input.dispatchMouseEvent", { type, ...at, clickCount });
}

/** Move a menu to its last choice. The menu is given the focus as Tab would; the choice is a real key. */
export async function lastChoice(p, selector) {
  await p.run((s) => document.querySelector(s).focus(), selector);
  await p.key("End");
}

export function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-office-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Give a file to the chooser that `click` opens. The input is never in the page, so it is caught as the app clicks it. */
export async function chooseFile(p, file, click) {
  await p.send("Page.setInterceptFileChooserDialog", { enabled: true });
  await p.run(() => {
    window.__fileInput = null;
    window.__inputClick ??= HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click = function () { if (this.type === "file") window.__fileInput = this; return window.__inputClick.call(this); };
  });
  await click();
  await p.until("the app to ask for a file", () => !!window.__fileInput);
  const { result } = await p.send("Runtime.evaluate", { expression: "window.__fileInput" });
  await p.send("DOM.setFileInputFiles", { files: [file], objectId: result.objectId });
}

/** Wait for a finished download and return its bytes. */
export async function downloaded(dir, name) {
  const file = path.join(dir, name);
  for (const end = Date.now() + 15000; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) {
    if (fs.existsSync(file) && fs.statSync(file).size) return fs.readFileSync(file);
  }
  throw new Error(`${name} was never downloaded. There: ${fs.readdirSync(dir).join(", ") || "nothing"}`);
}

/** A zip's parts, name -> text, read by its central directory as an office program would. */
export function unzip(buf) {
  const end = buf.lastIndexOf(Buffer.from("PK\x05\x06", "latin1"));
  if (end < 0) throw new Error("not a complete zip file");
  const parts = new Map();
  for (let at = buf.readUInt32LE(end + 16), left = buf.readUInt16LE(end + 10); left > 0; left--) {
    const method = buf.readUInt16LE(at + 10), size = buf.readUInt32LE(at + 20), nameLen = buf.readUInt16LE(at + 28), local = buf.readUInt32LE(at + 42);
    const from = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28), raw = buf.subarray(from, from + size);
    parts.set(buf.toString("utf8", at + 46, at + 46 + nameLen), (method ? inflateRawSync(raw) : raw).toString("utf8"));
    at += 46 + nameLen + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  return parts;
}
