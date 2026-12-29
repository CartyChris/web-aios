/* Folder sync against the real daemon in a temporary folder: bytes are compared on both sides. */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { syncFolder, keepAs, listingCut, SyncStop } from "../.test-build/folder-sync.js";
import { bytesToDataUrl, dataUrlToBytes } from "../.test-build/data-url.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "foldersync-")), ws = path.join(dir, "ws");
const TOKEN = "folder-sync-token", PORT = 21000 + Math.floor(Math.random() * 2000);
let daemon;
before(async () => {
  daemon = spawn(process.execPath, [new URL("../public/web-aios-bridge.mjs", import.meta.url).pathname], { env: { PATH: process.env.PATH, HOME: dir, WEB_AIOS_BRIDGE_PORTS: String(PORT), WEB_AIOS_BRIDGE_TOKEN: TOKEN, WEB_AIOS_BRIDGE_ROOT: ws }, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((ok, no) => { daemon.stdout.on("data", (d) => String(d).includes("Pairing token") && ok()); daemon.on("exit", (c) => no(new Error(`daemon exited ${c}`))); });
});
after(() => { daemon.kill(); fs.rmSync(dir, { recursive: true, force: true }); });

const real = (p, init = {}) => fetch(`http://127.0.0.1:${PORT}${p}`, { ...init, headers: { ...init.headers, "x-aurora-token": TOKEN } });
/** The daemon as it was before 2.2: text only, and it neither says it can do better nor marks depth. */
const old = async (p, init) => {
  const u = new URL(p, "http://x");
  if (u.pathname === "/read") return Response.json({ content: fs.readFileSync(path.join(ws, u.searchParams.get("path")), "utf8") });
  if (u.pathname === "/write") { const q = JSON.parse(init.body); fs.writeFileSync(path.join(ws, q.path), String(q.content)); return Response.json({ ok: true }); }
  const { entries, truncated, cut } = await (await real(p, init)).json();
  return Response.json({ entries, truncated: truncated && cut !== "depth" });
};

/** A synced folder: `vfs` is this side, `disk` the computer's. */
function folder(name) {
  const at = (f) => path.join(ws, "sync", name, f), vfs = new Map(), log = [], writes = [];
  const put = (f, bytes) => { fs.mkdirSync(path.dirname(at(f)), { recursive: true }); fs.writeFileSync(at(f), bytes); };
  let base = {};
  const run = async (bridge = real) => {
    log.length = 0;
    const r = await syncFolder({
      fetch: (p, init) => { if (p === "/write") writes.push(JSON.parse(init.body).path); return bridge(p, init); },
      local: Object.fromEntries(vfs), read: (f) => vfs.get(f), write: (f, c) => { vfs.set(f, c); }, log: (l) => { log.push(l); },
    }, name, base);
    base = r.base;
    return r;
  };
  return { vfs, log, writes, put, run, disk: (f) => fs.readFileSync(at(f)), exists: (f) => fs.existsSync(at(f)), at, setBase: (b) => { base = b; }, base: () => base };
}
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452ff00fe80", "hex");
const same = (a, b) => assert.equal(Buffer.from(a).toString("hex"), Buffer.from(b).toString("hex"));

test("a picture made on the computer arrives as a data URL and survives any number of runs", async () => {
  const f = folder("pull");
  f.put("photo.png", PNG);
  assert.equal((await f.run()).changed, 1);
  assert.match(f.vfs.get("photo.png"), /^data:image\/png;base64,/);
  same(dataUrlToBytes(f.vfs.get("photo.png")).bytes, PNG);
  for (let i = 0; i < 2; i++) { const r = await f.run(); assert.deepEqual([r.changed, r.inSync], [0, 1]); }
  assert.deepEqual(f.writes, []);
  same(f.disk("photo.png"), PNG);
});

test("a picture kept here reaches the computer as its own bytes, and an edit on either side crosses", async () => {
  const f = folder("push"), every = Uint8Array.from({ length: 70_000 }, (_, i) => i * 7);
  f.vfs.set("a/all bytes.pdf", bytesToDataUrl("x.pdf", every));
  await f.run();
  same(f.disk("a/all bytes.pdf"), every);
  f.vfs.set("a/all bytes.pdf", bytesToDataUrl("x.pdf", PNG));
  await f.run(); same(f.disk("a/all bytes.pdf"), PNG);
  f.put("a/all bytes.pdf", every);
  await f.run(); same(dataUrlToBytes(f.vfs.get("a/all bytes.pdf")).bytes, every);
});

test("a binary changed on both sides keeps both", async () => {
  const f = folder("both"), other = Buffer.concat([PNG, PNG]);
  f.put("p.png", PNG); await f.run();
  f.put("p.png", other); f.vfs.set("p.png", bytesToDataUrl("p.png", Buffer.from("ff00", "hex")));
  await f.run();
  same(f.disk("p.png"), Buffer.from("ff00", "hex"));
  same(dataUrlToBytes(f.vfs.get("p (from computer).png")).bytes, other);
});

test("text keeps its byte order mark, its line ends and a data: URL written in it", async () => {
  const f = folder("text"), files = { "bom.csv": "\uFEFFa;b\r\n1;2\r\n", "note.txt": "data:image/png;base64,iVBORw0KGgo=", "empty.md": "", "e.md": "caf\u00e9 \u{1F600}" };
  for (const [n, c] of Object.entries(files)) f.put(n, c);
  await f.run(); await f.run();
  for (const [n, c] of Object.entries(files)) { assert.equal(f.vfs.get(n), c, n); assert.equal(f.disk(n).toString(), c, n); }
  assert.deepEqual(f.writes, []);
});

test("a file that cannot be kept here exactly is left alone and named", async () => {
  const f = folder("odd"), latin = Buffer.from("caf\xe9;1", "latin1");
  f.put("old.csv", latin); f.put("link", "data:image/png;base64,iVBORw0KGgo="); f.put("big.bin", Buffer.alloc(1_600_000, 255));
  for (let i = 0; i < 2; i++) {
    assert.equal((await f.run()).changed, 0);
    assert.equal(f.vfs.size, 0);
    assert.equal(f.log.filter((l) => l.startsWith("skipped")).length, 3, f.log.join("\n"));
  }
  assert.deepEqual(f.writes, []);
  same(f.disk("old.csv"), latin);
});

test("a picture the old app already spoilt here is fetched again, not sent over the original", async () => {
  const f = folder("healed");
  f.put("photo.png", PNG);
  const listed = (await (await real("/tree?path=sync/healed")).json()).entries[0].sha;
  f.vfs.set("photo.png", PNG.toString("utf8")); f.setBase({ "photo.png": { l: listed, r: listed } });
  await f.run();
  same(f.disk("photo.png"), PNG);
  same(dataUrlToBytes(f.vfs.get("photo.png")).bytes, PNG);
});

test("a file that changes between the listing and the read is not kept, and comes with the next run", async () => {
  const f = folder("race"); f.put("a.md", "one");
  await f.run((p, init) => { if (p.startsWith("/read")) f.put("a.md", "two"); return real(p, init); });
  assert.equal(f.vfs.has("a.md"), false);
  assert.match(f.log[0], /changed while/);
  assert.deepEqual(f.base(), {});
  await f.run(); assert.equal(f.vfs.get("a.md"), "two");
});

test("an edit made here while the computer's version is on its way is kept", async () => {
  const f = folder("edit"); f.put("a.md", "one"); await f.run(); f.put("a.md", "two");
  await f.run((p, init) => { if (p.startsWith("/read")) f.vfs.set("a.md", "typed meanwhile"); return real(p, init); });
  assert.equal(f.vfs.get("a.md"), "typed meanwhile");
  await f.run();
  assert.deepEqual([f.vfs.get("a.md"), f.vfs.get("a (from computer).md")], ["typed meanwhile", "two"]);
});

test("a listing cut at 5,000 entries stops the run: nothing is written on either side", async () => {
  const f = folder("big"); f.vfs.set("zz-notes.md", "v1"); await f.run(); f.writes.length = 0;
  for (let i = 0; i < 5001; i++) f.put(`node_modules/f${i}.js`, "");
  f.put("zz-notes.md", "an hour of edits made on the computer"); f.vfs.set("zz-notes.md", "v2"); f.vfs.set("new.md", "new");
  for (const bridge of [real, old]) await assert.rejects(f.run(bridge), (e) => e instanceof SyncStop && /5,000 files and folders/.test(e.message));
  assert.deepEqual([...f.vfs], [["zz-notes.md", "v2"], ["new.md", "new"]]);
  assert.deepEqual(f.writes, []);
  assert.equal(f.disk("zz-notes.md").toString(), "an hour of edits made on the computer");
});

test("a folder deeper than the bridge looks stops the run too, with an old bridge as well", async () => {
  const f = folder("deep"), ok = Array(12).fill("d").join("/");
  f.put(`${ok}/last.md`, "seen"); await f.run(); assert.equal(f.vfs.get(`${ok}/last.md`), "seen");
  f.put(`${ok}/d/below.md`, "not seen");
  for (const bridge of [real, old]) await assert.rejects(f.run(bridge), /12 folders deep/);
  assert.equal(listingCut({ entries: [], truncated: false }), null);
});

test("an old bridge: text syncs, binary files on both sides are left alone and counted", async () => {
  const f = folder("oldbridge"), url = bytesToDataUrl("here.png", PNG);
  f.put("there.png", PNG); f.put("a.md", "text"); f.vfs.set("here.png", url);
  for (let i = 0; i < 2; i++) {
    await f.run(old);
    assert.deepEqual([...f.vfs.keys()].sort(), ["a.md", "here.png"]);
    assert.match(f.log.at(-1), /^2 pictures, PDFs and other binary files need Bridge 2\.2 to sync/);
  }
  same(f.disk("there.png"), PNG);
  assert.equal(f.exists("here.png"), false);
  // The day the bridge is updated, both cross.
  await f.run();
  same(f.disk("here.png"), PNG); same(dataUrlToBytes(f.vfs.get("there.png")).bytes, PNG);
});

test("an old app that does not ask for bytes is refused a binary file rather than handed base64", async () => {
  const f = folder("oldapp"); f.put("p.png", PNG);
  const r = await real("/read?path=sync/oldapp/p.png");
  assert.equal(r.status, 400); assert.equal((await r.json()).content, undefined);
  assert.equal((await real("/write", { method: "POST", body: JSON.stringify({ path: "sync/oldapp/p.png", content: "x", encoding: "hex" }) })).status, 400);
  same(f.disk("p.png"), PNG);
});

test("a link on the computer is named, and nothing is written through it", async () => {
  const f = folder("links"), outside = path.join(dir, "outside.md");
  fs.writeFileSync(outside, "mine"); f.put("a.md", "a"); fs.symlinkSync(outside, f.at("notes.md")); f.vfs.set("notes.md", "from here");
  await f.run();
  assert.equal(fs.readFileSync(outside, "utf8"), "mine");
  assert.ok(f.log.some((l) => /notes\.md {2}\(a link/.test(l)));
});

test("keepAs: an all-ASCII PDF is a binary file, a script with a control character is text", () => {
  const b = (s) => new TextEncoder().encode(s);
  assert.match(keepAs("a.pdf", b("%PDF-1.4 plain")), /^data:application\/pdf/);
  assert.equal(keepAs("a.js", b("x\u0001")), "x\u0001");
});
