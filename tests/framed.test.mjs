/* The bridge for whole framed apps. The shim is run for real, in its own JS context. */
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import * as F from "../.test-build/framed.js";

function frame(ls = {}, ai = true, reply = () => ({ ok: true })) {
  const listeners = [], sent = [], parent = { postMessage: (m, o) => { sent.push([m, o]); queueMicrotask(() => { const r = reply(m); for (const x of [r].flat()) for (const l of listeners) l({ source: parent, data: { [F.HOST_KEY]: m[F.HOST_KEY], id: m.id, ...x }, stopImmediatePropagation() {} }); }); } };
  const html = F.injectHost("<!doctype html><html><head><title>x</title></head><body></body></html>", { token: "T", origin: "https://os", ls, ai });
  const ctx = { parent, addEventListener: (_t, l) => listeners.push(l), Blob, DOMException, queueMicrotask, console: { error() {} } };
  ctx.window = ctx; vm.createContext(ctx); vm.runInContext(/<script>([\s\S]*?)<\/script>/.exec(html)[1], ctx);
  return { w: ctx, sent, html, listeners, parent };
}
test("the bridge is the first thing in the document, and saved text cannot break out of it", () => {
  const evil = { a: "</script><script>alert(1)</script> $&" }, { w, html } = frame(evil);
  assert.ok(html.indexOf("<script>") < html.indexOf("<title>"));
  assert.equal(html.match(/<\/script>/g).length, 1); assert.equal(w.localStorage.getItem("a"), evil.a);
});
test("an app with no head, a <header>, or a script before its head still finds localStorage ready", () => {
  const first = "<script>localStorage.getItem('n')</script>";
  for (const app of [`<title>Notes</title>${first}<header>Notes</header>`, `<!-- <head> -->${first}`, `<!doctype html>${first}<html><head></head></html>`]) {
    const out = F.injectHost(app, { token: "T", origin: "https://os", ls: {}, ai: false });
    assert.ok(out.startsWith("<!doctype html><script>(function(){") && out.endsWith(app), app);
  }
});
test("localStorage behaves like the real one, and every change is sent home", () => {
  const { w, sent } = frame({ seen: "1" }), s = w.localStorage;
  s.setItem("n", 5); s.plain = "x"; assert.equal(s.getItem("n"), "5"); assert.equal(s.plain, "x"); assert.equal(s.getItem("nope"), null); assert.equal(s.nope, undefined);
  assert.equal(s.length, 3); assert.equal(s.key(0), "seen"); assert.deepEqual([...Object.keys(s)], ["seen", "n", "plain"]); delete s.plain; s.removeItem("seen"); assert.equal(s.length, 1);
  // Names that are also methods are still ordinary keys.
  s.setItem("getItem", "g"); assert.equal(s.getItem("getItem"), "g"); s.clear(); assert.equal(s.length, 0);
  assert.throws(() => s.setItem("big", "x".repeat(F.LS_LIMIT)), { name: "QuotaExceededError" });
  assert.deepEqual(sent.map(([m]) => m.op), ["ls.put", "ls.put", "ls.del", "ls.del", "ls.put", "ls.clear"]); assert.ok(sent.every(([, o]) => o === "https://os"));
  const n = sent.length; w.sessionStorage.setItem("a", "b"); assert.equal(sent.length, n);
});
test("files cross as bytes and arrive as files", async () => {
  const { w, sent } = frame(); await w.aiosHost.db.put("f", "1", { id: "1", name: "a.txt", blob: new Blob(["hello"], { type: "text/plain" }) });
  const rec = F.unpackRecord(sent[0][0].a.v); assert.ok(rec.blob instanceof Blob); assert.equal(await rec.blob.text(), "hello"); assert.equal(rec.blob.type, "text/plain"); assert.equal(rec.name, "a.txt");
});
test("a model only where allowed; parts stream, errors are errors", async () => {
  await assert.rejects(frame({}, false).w.aiosHost.ask({}), /may not/);
  const parts = [], r = await frame({}, true, () => [{ part: { text: "he" } }, { ok: { text: "hello" } }]).w.aiosHost.ask({ messages: [] }, { onPart: (p) => parts.push(p.text) });
  assert.equal(r.text, "hello"); assert.deepEqual(parts, ["he"]);
  await assert.rejects(frame({}, true, () => ({ err: "No key", name: "AbortError" })).w.aiosHost.ask({}), { message: "No key", name: "AbortError" });
});
test("messages without this run's token are nothing, on both sides", async () => {
  assert.equal(F.readHostCall({ [F.HOST_KEY]: "other", id: 1, op: "db.all" }, "T"), null); assert.equal(F.readHostCall({ [F.HOST_KEY]: "", id: 1, op: "x" }, ""), null); assert.equal(F.readHostCall(null, "T"), null);
  assert.deepEqual(F.readHostCall({ [F.HOST_KEY]: "T", id: 1, op: "db.all", a: 5 }, "T"), { id: 1, op: "db.all", a: {} });
  const f = frame({}, true, () => []); let done = false; void f.w.aiosHost.db.get("f", "1").then(() => { done = true; });
  for (const l of f.listeners) { l({ source: {}, data: { [F.HOST_KEY]: "T", id: 1, ok: 1 }, stopImmediatePropagation() {} }); l({ source: f.parent, data: { [F.HOST_KEY]: "X", id: 1, ok: 1 }, stopImmediatePropagation() {} }); }
  await new Promise((r) => setTimeout(r, 5)); assert.equal(done, false);
});
test("a tool conversation survives the trip", () => {
  const { system, messages } = F.readWire([{ role: "system", content: "S" }, { role: "user", content: [{ type: "text", text: "see" }, { type: "image_url", image_url: { url: "data:image/png;base64,AA" } }, { type: "image_url", image_url: { url: "https://evil/x.png" } }] },
    { role: "assistant", content: "", reasoning: "hm", tool_calls: [{ id: "c1", signature: "sig", function: { name: "find", arguments: "{\"q\":1}" } }] }, { role: "tool", tool_call_id: "c1", content: "r" }, { role: "root", content: "no" }, null]);
  assert.equal(system, "S");
  assert.deepEqual(messages, [{ role: "user", content: [{ type: "text", text: "see" }, { type: "image", dataUrl: "data:image/png;base64,AA" }] }, { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "find", args: "{\"q\":1}", signature: "sig" }], reasoning: "hm" }, { role: "tool", content: "r", toolCallId: "c1", toolName: "find" }]);
  assert.deepEqual(F.readTools([{ function: { name: "ok", parameters: 4 } }, { function: { name: "bad name" } }]), [{ name: "ok", description: "", parameters: { type: "object", properties: {} } }]);
});

/* ---- The ported Claude Drive page (public/ported/drive.html), made by `python3 scripts/port-html.py --drive <HTML-Drive.html>` ---- */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
const rd = (p) => fs.readFileSync(new URL(p, import.meta.url), "utf8");
const DRIVE = rd("../public/ported/drive.html"), FRAMED = rd("../src/apps/_framed.tsx"), PORT = rd("../scripts/port-html.py");
const PICTURES = /\p{Extended_Pictographic}|[\u{1F000}-\u{1FAFF}\u2600-\u27BF\u2B00-\u2BFF\uFE0F]/u;
const scripts = [...DRIVE.matchAll(/<script(?![^>]*\ssrc=)([^>]*)>([\s\S]*?)<\/script>/g)].filter((m) => !/octet-stream|json/.test(m[1]));

test("Drive port: every inline script compiles (a bad edit in a string literal breaks the whole page)", () => {
  assert.ok(scripts.length >= 2);
  scripts.forEach((m, i) => assert.doesNotThrow(() => new vm.Script(m[2], { filename: `drive-script-${i}` }), `script ${i}`));
});
test("Drive port: files go to the desktop's database through the host, never to a store of the frame's own", () => {
  for (const s of ["async init(){if(window.aiosHost){mode='host';return mode}", "aiosHost.db.all(s)", "aiosHost.db.get(s,k)", "aiosHost.db.put(s,keyOf(s,v,k),v)", "aiosHost.db.del(s,k)", "aiosHost.db.clear(s)"]) assert.ok(DRIVE.includes(s), s);
  assert.equal(DRIVE.split("mode==='host'").length - 1, 6, "init, all, get, put, del, clear, and nothing stray");
  // the same three stores the old port used, so every file already saved is still read
  for (const re of [/Store\.all\('f'\)/, /Store\.get\('kv','bytes2'\)/, /Store\.\w+\('idx'/]) assert.match(DRIVE, re);
});
test("Drive port: no pictures (emoji) anywhere, in the page or in its copy of its own shell", () => {
  const m = PICTURES.exec(DRIVE.replace(/<script type="application\/octet-stream" id="src-engine">[^<]*<\/script>/, ""));
  assert.equal(m, null, m && `found ${m[0]} (U+${m[0].codePointAt(0).toString(16)}) near ${JSON.stringify(DRIVE.slice(m.index - 40, m.index + 40))}`);
  const PAGE = JSON.parse(/^const PAGE=(\{.*\});$/m.exec(DRIVE)[1]);
  assert.equal(PICTURES.test(PAGE.page), false);
  assert.ok(PAGE.page.includes("{{JS}}") && PAGE.build.length >= 8, "the self-edit shell is intact");
});
test("Drive port: the frame never gets allow-same-origin, no script is fetched statically, no key is inside", () => {
  assert.ok(!/allow-same-origin/.test(DRIVE) && !/allow-same-origin/.test(FRAMED));
  assert.match(FRAMED, /sandbox="allow-scripts /);
  assert.deepEqual([...DRIVE.matchAll(/<script[^>]*\ssrc=[^>]*>/g)], []);
  assert.deepEqual([...DRIVE.matchAll(/<link[^>]*href="https?:/g)], []);
  assert.equal(/sk-[A-Za-z0-9_-]{16,}/.test(DRIVE), false);
});
test("Drive port: the model comes from Web-AIOS Settings, Local only is respected, nothing knocks on this computer's model servers", () => {
  assert.ok(DRIVE.includes("IMPL.aios=async o=>{") && DRIVE.includes("aiosHost.ask({messages:o.wire"));
  assert.ok(DRIVE.includes("{id:'aios',label:'Web-AIOS (the model set in Settings)',ok:!Cfg.d.ai.localOnly"), "the desktop's model is treated as online while Local only is on");
  assert.ok(DRIVE.includes("async probe(){if(IN_ARTIFACT()||window.aiosHost){this.up=false"), "no Ollama probe from inside the desktop");
  assert.ok(DRIVE.includes("['showDirectoryPicker','showOpenFilePicker','showSaveFilePicker'].forEach"), "the browser's own pickers throw in a frame, so the page uses its upload and download paths");
});
test("Drive port: phone sizes and names are in the page", () => {
  assert.match(DRIVE, /<style id="aios-port">[\s\S]*@media \(pointer:coarse\),\(max-width:620px\)\{\s*button,select,summary,\[role=button\]\{min-width:40px;min-height:40px\}/);
  assert.ok(DRIVE.includes("input.rowchk{-webkit-appearance:none;appearance:none;position:relative;width:40px;height:40px"), "the row checkbox is a 40 pixel target");
  assert.ok(DRIVE.includes('aria-label="Select ${esc(f.name)}"'), "row checkbox has a name");
  assert.ok(DRIVE.includes('id="aiclose" title="Close" aria-label="Close"'));
  assert.equal(DRIVE.split('<textarea id="ta" aria-label="File contents"').length - 1, 2, "both text editors have a named text box");
});
test("Drive port: the port script says how to run it, and fails loudly on a build it does not understand", (t) => {
  assert.match(PORT, /python3 scripts\/port-html\.py --drive \/path\/to\/HTML-Drive\.html/);
  if (spawnSync("python3", ["--version"]).status !== 0) return t.skip("python3 is not installed");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "drive-port-")), src = path.join(dir, "x.html");
  fs.writeFileSync(src, "<!doctype html><html><head></head><body>not drive</body></html>");
  const r = spawnSync("python3", ["scripts/port-html.py", "--drive", src, path.join(dir, "out.html")], { cwd: new URL("..", import.meta.url).pathname, encoding: "utf8" });
  fs.rmSync(dir, { recursive: true });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /AssertionError/);
});
test("Drive port: set DRIVE_SOURCE=/path/to/HTML-Drive.html to prove the committed page is exactly what the script makes", (t) => {
  if (!process.env.DRIVE_SOURCE) return t.skip("DRIVE_SOURCE is not set");
  const out = path.join(os.tmpdir(), `drive-regen-${process.pid}.html`);
  const r = spawnSync("python3", ["scripts/port-html.py", "--drive", process.env.DRIVE_SOURCE, out], { cwd: new URL("..", import.meta.url).pathname, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const made = fs.readFileSync(out, "utf8"); fs.rmSync(out);
  assert.ok(made === DRIVE, "public/ported/drive.html differs from what scripts/port-html.py makes");
});

/* The page's own Store, run for real against a fake desktop host: old rows are read, new ones are written in the form that survives iOS. */
const STORE_SRC = (() => { const a = DRIVE.indexOf("/*@file 20-store.js*/"), b = DRIVE.indexOf("/*@file 25-safety.js*/"); return DRIVE.slice(a, b); })();
function pageStore() {
  const rows = { f: new Map(), kv: new Map(), idx: new Map() };
  const host = { ai: false, db: { all: async (s) => [...rows[s].values()], get: async (s, k) => rows[s].get(k), put: async (s, k, v) => { rows[s].set(k, v); return true; }, del: async (s, k) => { rows[s].delete(k); return true; }, clear: async (s) => { rows[s].clear(); return true; } } };
  const ctx = { aiosHost: host, Blob, ArrayBuffer, Uint8Array, console, indexedDB: undefined, setTimeout, clearTimeout, ENV: {}, navigator: {}, Engine: { onRestart: [] }, APP: { name: "Claude Drive", label: "Drive", standalone: true } }; ctx.window = ctx; vm.createContext(ctx);
  return { rows, Store: vm.runInContext(STORE_SRC + "\n;Store", ctx) };
}
const bytes = (n) => Uint8Array.from({ length: n }, (_, i) => (i * 7 + 3) % 256);
const same = async (blob, want) => { const got = new Uint8Array(await blob.arrayBuffer()); return got.length === want.length && got.every((b, i) => b === want[i]); };
test("Drive port migration: a file saved by the old port (a Blob in the row) is read with the same bytes", async () => {
  const { rows, Store } = pageStore(), data = bytes(300);
  rows.f.set("old1", { id: "old1", name: "old.bin", type: "file", mime: "application/octet-stream", blob: new Blob([data]), size: 300 });
  assert.equal(await Store.init(), "host");
  const all = await Store.all("f"); assert.equal(all.length, 1);
  assert.equal(all[0].name, "old.bin"); assert.ok(await same(all[0].blob, data));
});
test("Drive port migration: new writes keep their bytes, in the packed form the desktop database can store on a phone", async () => {
  const { rows, Store } = pageStore(), data = bytes(4096);
  await Store.init();
  await Store.put("f", { id: "n1", name: "new.bin", type: "file", blob: new Blob([data], { type: "image/png" }), size: 4096 });
  const raw = rows.f.get("n1"); assert.ok(raw.buf instanceof ArrayBuffer && raw.blob === undefined, "stored as bytes, not as a Blob");
  const back = await Store.get("f", "n1"); assert.ok(await same(back.blob, data)); assert.equal(back.blob.type, "image/png");
  await Store.put("kv", { a: 1 }, "k1"); assert.deepEqual(await Store.get("kv", "k1"), { a: 1 });
  await Store.put("idx", { id: "i1", t: "x" }); assert.equal((await Store.all("idx")).length, 1);
  await Store.del("f", "n1"); assert.equal(await Store.get("f", "n1"), undefined);
  await Store.clear("idx"); assert.equal((await Store.all("idx")).length, 0);
});
