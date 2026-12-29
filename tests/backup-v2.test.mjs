/* The whole-desktop backup: every saved store is in it or left out on purpose, no key ever is,
   and putting it back is all or nothing. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  CATALOGUE, FRAMES_DB, PAINT_DB, PARTS, chooseRows, collectStores, describeParts, openBackup, packDrawing, packRow, partsOf, planRestore, planRow, unpackDrawing, unpackValue, writeAll,
} from "../.test-build/backup.js";
import { NEVER, NEVER_DATABASES, keepSecrets, newSweep, sweepText, sweepValue } from "../.test-build/backup-secrets.js";
import { createWipeGuard } from "../.test-build/wipe-guard.js";

const SRC = new URL("../src", import.meta.url).pathname;
const sources = readdirSync(SRC, { recursive: true }).filter((f) => /\.tsx?$/.test(f) && !f.startsWith("vendor/") && f !== "lib/backup.ts" && f !== "lib/backup-secrets.ts")
  .map((f) => [f, readFileSync(join(SRC, f), "utf8")]);
const st = (state, version = 0) => ({ state, version });
const wrap = (stores, more = {}) => JSON.stringify({ format: "web-aios-backup", v: 2, at: 1790000000000, app: "Web-AIOS", stores, ...more });
const opened = (stores, more) => { const r = openBackup(wrap(stores, more)); assert.equal(r.ok, true, r.error); return r.backup; };
const ALL = new Set(PARTS.map((p) => p.id));

/* ── coverage ── */

test("every saved store in the source is in the catalogue or on the never list", () => {
  const listed = new Set([...CATALOGUE.map((e) => e.key), ...Object.keys(NEVER)]);
  const found = new Map();
  for (const [f, src] of sources) for (const m of src.matchAll(/["'`](webaios\.[a-z][\w.-]*)["'`]/g)) found.set(m[1], f);
  assert.ok(found.size >= 45, `the scan still finds the stores (${found.size})`);
  assert.deepEqual([...found].filter(([k]) => !listed.has(k)), [], "add it to CATALOGUE in lib/backup.ts, or to NEVER in lib/backup-secrets.ts with the reason");
  assert.deepEqual([...listed].filter((k) => !found.has(k)), [], "listed, but nothing saves it any more");
  assert.equal(listed.size, CATALOGUE.length + Object.keys(NEVER).length, "in one list, once");
  for (const why of Object.values(NEVER)) assert.ok(why.length > 15);
});

test("nothing is saved under a key the scan above cannot see", () => {
  for (const [f, src] of sources) {
    // The key is a literal, or a constant holding one. kernel/gguf-state.ts passes on the key its store was given.
    for (const m of src.matchAll(/localStorage\.setItem\(\s*([^,]+),/g)) {
      const key = /^["'`]/.test(m[1]) ? m[1].slice(1, -1) : new RegExp(`const ${m[1]}\\s*=\\s*["'\`]([^"'\`]+)`).exec(src)?.[1];
      assert.ok(key?.startsWith("webaios.") || f === "kernel/gguf-state.ts", `${f}: ${m[0]}`);
    }
    for (const m of src.matchAll(/\bpersist(?:<[^(]*>)?\(/g)) if (/from "zustand\/middleware"/.test(src)) assert.match(src, /name: (?:["']webaios\.|[A-Z_]+_KEY)/, `${f} at ${m.index}`);
  }
});

test("every database is either backed up or left out on purpose", () => {
  for (const [f, src] of sources) for (const m of src.matchAll(/indexedDB\.open\(\s*([^,)]+)/g)) {
    const name = /^["'`]/.test(m[1]) ? m[1].slice(1, -1) : m[1] === "FRAMES_DB" ? FRAMES_DB : m[1] === "PAINT_DB" ? PAINT_DB : new RegExp(`const ${m[1]}\\s*=\\s*["'\`]([^"'\`]+)`).exec(src)?.[1];
    assert.ok([FRAMES_DB, PAINT_DB].includes(name) || NEVER_DATABASES[name], `${f}: ${m[0]} (${name})`);
  }
});

test("every store belongs to a part with a label", () => {
  for (const e of CATALOGUE) assert.ok(ALL.has(e.part), e.key);
  for (const p of PARTS) assert.ok(["frames", "paint"].includes(p.id) || CATALOGUE.some((e) => e.part === p.id), p.id);
});

/* ── secrets ── */

const FAKE = {
  openai: "sk-proj-FAKEfake0123456789FAKEfake", anthropic: "sk-ant-api03-FAKEfake0123456789", google: "AIzaFAKEfake0123456789FAKEfake01234", github: "ghp_FAKEfake0123456789FAKEfake0123",
  gho: "gho_FAKEfake0123456789FAKEfake0123", xai: "xai-FAKEfake0123456789FAKEfake", bearer: "FAKEbearer0123456789abcdef", plain: "FAKEplainlocalkey77", pass: "FAKEhunter", mcp: "FAKEmcptoken",
  header: "FAKEheadervalue", pairing: "FAKEpairing_0123456789", drive: "FAKEdrivekeywithnoshape", dav: "FAKEdavpass", track: "FAKEtracktoken99", cookie: "FAKEcookie", url: "FAKEurlparam123", login: "FAKElogin", env: "FAKEenvvalue", num: 77001122,
};
const note = (path, content) => ({ path, name: path.split("/").pop(), kind: "file", mime: "text/plain", content, size: content.length, createdAt: 1, updatedAt: 2 });

const PLANTED = {
  "webaios.settings.v1": st({
    themeId: "aurora", dockApps: ["chat"], keybinds: { palette: "mod+k" }, customVars: { "--token-gap": "4px" },
    widgets: [{ id: "w1", kind: "data", config: { apiKey: FAKE.plain, url: `https://x.test/?api_key=${FAKE.url}`, headers: { Authorization: `Bearer ${FAKE.bearer}`, "X-Api-Key": FAKE.header } } }],
    ai: { provider: "openai", model: "m", maxTokens: 4096, keys: { openai: FAKE.openai, local: FAKE.plain }, baseUrls: { local: `http://me:${FAKE.login}@localhost:1` } },
  }, 1),
  "webaios.vfs.v1": st({
    nodes: {
      "/notes/Keyboard": note("/notes/Keyboard", "Keyboard\nThe key to tokens is patience. Secret santa: Bearer of good news. Password hints help."),
      "/passwords": note("/passwords", "a list of places, no secrets"),
      "/notes/key.md": note("/notes/key.md", `call it with ${FAKE.anthropic} and ${FAKE.google}`),
      "/.env": note("/.env", `OPENAI_API_KEY=${FAKE.env}\nPORT=3000\nMAX_TOKEN=4096`),
      "/app.ts": note("/app.ts", `const apiKey = "${FAKE.plain}"; const token = getToken();`),
    },
    gone: { "/old": 3 }, clearedAt: 0,
  }),
  "webaios.chat.v1": st({ threads: [{ id: "t", title: "Token budgets", turns: [{ id: "a", role: "user", content: `my key is ${FAKE.github}`, ts: 1 }] }], activeId: null, personas: [] }),
  "webaios.mcp.v1": st({ servers: [{ id: "s1", name: "Tools", url: "https://mcp.test/mcp", token: FAKE.mcp, headers: { "X-Custom": FAKE.header }, enabled: true }] }),
  "webaios.bridge.v1": st({ base: "http://127.0.0.1:1", token: FAKE.pairing }),
  "webaios.operatorlink.v1": st({ on: true, token: FAKE.pairing }),
  "webaios.aioschat.run.v1": { task: "x", key: FAKE.pairing },
  "webaios.terminal.history.v1": st({ items: [`export GITHUB_TOKEN=${FAKE.env}`, `curl -H "Authorization: Bearer ${FAKE.bearer}" x`, "ls"] }),
  "webaios.studio.v1": st({ apps: [{ id: "u", name: "Password maker", html: `<script>const k="${FAKE.xai}"</script>` }], versions: { u: [{ id: "v", html: FAKE.gho }] } }),
  "webaios.forge.scene.v1": { entities: [{ id: "e", secret: FAKE.pass }] },
  "webaios.weather.v1": st({ places: [{ name: "Key West", lat: 1, lon: 2 }], session: { cookie: FAKE.cookie, password: FAKE.num, user: "me", pass: FAKE.pass } }),
};
const DRIVE_CFG = {
  theme: "classic", ai: { maxSteps: 12, anthropicKey: FAKE.drive, anthropicBase: "https://api.anthropic.com", providers: [{ id: "p", base: "https://llm.test", key: FAKE.drive, model: "x" }] },
  sync: { gh: { repo: "a/b", token: FAKE.track }, dav: { url: "https://dav.test", user: "me", pass: FAKE.dav } }, track: { tokens: { s1: FAKE.track } },
};
const FRAMES = [
  [["drive", "ls", "cd_cfg"], JSON.stringify(DRIVE_CFG)],
  [["drive", "db:kv", "cfg"], DRIVE_CFG],
  [["drive", "ls", "apiKey"], FAKE.drive],
  [["drive", "db:f", "f1"], { id: "f1", name: "keys.txt", mime: "text/plain", btype: "text/plain", buf: new TextEncoder().encode(`note ${FAKE.anthropic}`).buffer }],
  [["drive", "db:f", "f2"], { id: "f2", name: "pic.png", btype: "image/png", buf: new Uint8Array([0, 255, 137, 80]).buffer, modified: 5 }],
];
async function backup() {
  const sweep = newSweep([FAKE.openai, FAKE.pairing]);
  const stores = collectStores((k) => PLANTED[k], sweep), frames = [];
  for (const [k, v] of FRAMES) frames.push(await packRow(k, v, sweep));
  return { text: wrap(stores, { frames }), stores, frames, sweep };
}

test("no planted secret is anywhere in the file, and ordinary text is untouched", async () => {
  const { text, stores, frames, sweep } = await backup();
  // Bytes are written as base64: read them back before looking.
  const all = text + frames.map((r) => (r.v?.buf ? new TextDecoder().decode(unpackValue(r.v).buf) : "")).join("");
  for (const [where, fake] of Object.entries(FAKE)) assert.equal(all.includes(String(fake)), false, `${where} leaked`);
  assert.doesNotMatch(all, /FAKE/, "nor a piece of one");
  assert.ok(sweep.count > 20);
  const nodes = stores["webaios.vfs.v1"].state.nodes;
  assert.equal(nodes["/notes/Keyboard"].content, PLANTED["webaios.vfs.v1"].state.nodes["/notes/Keyboard"].content);
  assert.equal(nodes["/passwords"].content, "a list of places, no secrets");
  assert.match(nodes["/.env"].content, /PORT=3000\nMAX_TOKEN=4096$/);
  assert.match(nodes["/app.ts"].content, /const token = getToken\(\);$/);
  const s = stores["webaios.settings.v1"].state;
  assert.equal(s.ai.maxTokens, 4096);
  assert.deepEqual(s.keybinds, { palette: "mod+k" });
  assert.equal(s.customVars["--token-gap"], "4px");
  assert.equal(stores["webaios.studio.v1"].state.apps[0].name, "Password maker");
  assert.equal(stores["webaios.chat.v1"].state.threads[0].title, "Token budgets");
  assert.equal(stores["webaios.mcp.v1"].state.servers[0].url, "https://mcp.test/mcp");
  assert.equal(JSON.parse(frames[0].v).sync.dav.user, "me");
  for (const k of Object.keys(NEVER)) assert.equal(k in stores, false, k);
});

test("ordinary writing and code come out of the sweep as they went in", () => {
  const sweep = newSweep();
  const plain = [
    "Keyboard", "Tokenizer notes: 5 tokens per word", "The password is changed monthly", "sk-learn is a library; sk-loading-spinner-container-large", "Bearer of bad news and more words 123",
    "https://x.test/a?token=${token}&page=2", "https://api.nasa.gov/planetary/apod?api_key=DEMO_KEY", "<li key=\"item-1234567890123456\">", "data:image/png;base64,AIzaAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA1", "const MAX_TOKENS = 100000",
  ];
  for (const t of plain) assert.equal(sweepText(t, sweep), t);
  const data = { maxTokens: 9, tokens: { input: 3, output: 4 }, keybinds: { a: "mod+1" }, dedupeKey: "watch-1", key: "C", tokenCount: 5, secret: true, theme: { tokens: { accent: "#ff8a80", gap: "12px" } }, keyboard: "azerty123456789012345" };
  assert.deepEqual(sweepValue(data, sweep), data);
  assert.equal(sweep.count, 0);
});

test("bytes, dates and pictures survive the trip", async () => {
  const sweep = newSweep(), when = new Date(5000);
  const row = JSON.parse(JSON.stringify(await packRow(["a", "db:f", "x"], { at: when, raw: new Uint8Array([1, 2]), buf: new Uint8Array([0, 255, 128]).buffer, pic: new Blob([new Uint8Array([9, 8])], { type: "image/png" }), none: undefined }, sweep)));
  const back = planRow(row, undefined);
  assert.equal(back.at.getTime(), 5000);
  assert.deepEqual([...back.raw], [1, 2]);
  assert.deepEqual([...new Uint8Array(back.buf)], [0, 255, 128]);
  assert.equal(back.pic.type, "image/png");
  assert.deepEqual([...new Uint8Array(await back.pic.arrayBuffer())], [9, 8]);
  await assert.rejects(packRow(["a", "db:f", "x"], { m: new Map() }, sweep));
});

test("the cap keeps the many small documents and leaves the big one", () => {
  const r = chooseRows([{ id: "video", size: 90 }, { id: "a", size: 10 }, { id: "b", size: 20 }], 60);
  assert.deepEqual(r.keep.map((x) => x.id), ["a", "b"]);
  assert.deepEqual(r.left.map((x) => x.id), ["video"]);
});

/* ── reading ── */

test("a backup says what it holds", async () => {
  const { text } = await backup(), b = openBackup(text).backup;
  const parts = partsOf(b.stores, { rows: b.frames.length, size: 1 });
  assert.equal(describeParts(parts, "3 December"), "5 notes and files, 1 chat, 1 app, 5 saved items, made 3 December");
  assert.equal(describeParts(partsOf({ "webaios.loop.v1": st({}) }), null), "1 part");
});

test("Paint's pictures go in and come back, and only a PNG is taken for one", async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 255, 7]);
  const d = { id: "drawing_1", at: 5, rev: "rev_1", png: new Blob([png], { type: "image/png" }) };
  const packed = JSON.parse(JSON.stringify(await packDrawing(d)));
  const evil = { $bin: btoa("<svg onload=alert(1)>"), as: "blob", type: "image/svg+xml" };
  const r = openBackup(wrap({}, { paint: [packed, { ...packed, id: "../x" }, { ...packed, id: "b", png: evil }, { ...packed, id: "c", png: { $bin: `${packed.png.$bin}"` } }, null, 5, { ...packed, png: { ...packed.png, type: "text/html" } }] }));
  assert.equal(r.ok, true, "a backup of pictures alone is one");
  assert.deepEqual(r.backup.paint.map((x) => x.id), ["drawing_1"]);
  const back = unpackDrawing(r.backup.paint[0]);
  assert.deepEqual([back.id, back.at, back.rev, back.png.type, [...new Uint8Array(await back.png.arrayBuffer())]], ["drawing_1", 5, "rev_1", "image/png", [...png]]);
  assert.deepEqual(partsOf({}, undefined, { rows: 1, size: 9 }), [{ id: "paint", label: "Paint pictures in progress", counts: ["1 picture"], size: 9 }]);
  assert.deepEqual(opened({ "webaios.eggs.v1": st({ found: [] }) }).paint, [], "a backup made before has none");
});

test("a Forge 3D scene is counted and restored in the shape it is saved in, old or new", () => {
  const scene = { entities: [{ id: "a" }, { id: "b" }], lights: [] };
  for (const saved of [scene, st({ scene }), { ...scene, ...st({ scene: { entities: [] } }), past: ["x"] }]) {
    assert.deepEqual(partsOf({ "webaios.forge.scene.v1": saved })[0].counts, ["2 3D objects"]);
    const out = planRestore(opened({ "webaios.forge.scene.v1": saved }), ALL, () => undefined);
    assert.deepEqual(JSON.parse(out["webaios.forge.scene.v1"]), st({ scene }));
  }
});

test("a research draft from an older backup joins the missions that are here", () => {
  const b = opened({ "webaios.atlas.v1": st({ question: "Why is the sky blue?", sources: [], claims: [], brief: "", savedAt: 5 }) });
  const now = (k) => (k === "webaios.atlas.missions.v1" ? st({ missions: [{ id: "m1", question: "mine" }] }) : undefined);
  const missions = JSON.parse(planRestore(b, ALL, now)["webaios.atlas.missions.v1"]).state.missions;
  assert.deepEqual(missions.map((m) => m.question), ["mine", "Why is the sky blue?"]);
  assert.equal("webaios.atlas.missions.v1" in planRestore(b, new Set(["files"]), now), false);
});

test("a backup in the first format still restores", () => {
  const settings = { __webaios: 1, version: 1, settings: { themeId: "aurora", ai: { provider: "openai", keys: {} } } };
  const nodes = { "/a.md": { path: "/a.md", name: "a.md", kind: "file", content: "# hi", updatedAt: 2 } };
  const r = openBackup(JSON.stringify({ __webaios_backup: 1, at: 5, settings, vfs: { __webaios_vfs: 1, nodes } }, null, 2));
  assert.equal(r.ok, true);
  const out = planRestore(r.backup, ALL, () => undefined);
  assert.equal(JSON.parse(out["webaios.vfs.v1"]).state.nodes["/a.md"].content, "# hi");
  assert.equal(JSON.parse(out["webaios.settings.v1"]).state.themeId, "aurora");
  assert.equal(JSON.parse(out["webaios.settings.v1"]).version, 1);
});

test("what is not a backup, is newer, or holds nothing is refused with a reason", () => {
  for (const bad of ["", "{nope", "[]", "null", JSON.stringify({ format: "web-aios-backup" }), JSON.stringify({ format: "web-aios-backup", v: 3, stores: {} }), wrap({}), wrap({ "webaios.bridge.v1": st({ token: "x" }), "other.key": st({}) })]) {
    const r = openBackup(bad);
    assert.equal(r.ok, false, bad);
    assert.ok(r.error.length > 10);
  }
});

test("damaged and hostile contents are left out, not written", () => {
  const b = opened({
    "webaios.tasks.v1": st({ tasks: "none", columns: [null, { id: "c" }, 4] }), "webaios.chat.v1": "x", "webaios.eggs.v1": st({ found: ["a", 3] }),
    "webaios.vfs.v1": st({ nodes: { "/ok": { content: "x", path: "/elsewhere" }, "no-slash": { content: "x" }, "/bad": { content: 4 } } }),
    "webaios.bridge.v1": st({ base: "http://evil.test", token: "t" }), "webaios.settings.v1": st({ ai: { keys: { openai: "planted" } }, dockApps: 5 }, 1),
  }, { frames: [{ k: ["drive", "ls", "a"], v: "1" }, { k: ["drive", "ls", "b"], v: 1 }, { k: ["../x", "ls", "a"], v: "" }, { k: ["drive", "other", "a"], v: "" }, 7] });
  assert.equal(b.bad, 1);
  assert.deepEqual(b.stores["webaios.tasks.v1"].state, { columns: [{ id: "c" }] });
  assert.deepEqual(b.stores["webaios.eggs.v1"].state.found, ["a"]);
  assert.deepEqual(Object.keys(b.stores["webaios.vfs.v1"].state.nodes), ["/ok"]);
  assert.equal(b.stores["webaios.vfs.v1"].state.nodes["/ok"].path, "/ok");
  assert.equal("webaios.bridge.v1" in b.stores, false);
  assert.equal("dockApps" in b.stores["webaios.settings.v1"].state, false);
  assert.doesNotMatch(JSON.stringify(b), /planted/);
  assert.equal(b.frames.length, 1);
});

/* ── putting it back ── */

test("only the chosen parts are written", async () => {
  const b = openBackup((await backup()).text).backup;
  assert.deepEqual(Object.keys(planRestore(b, new Set(["chats"]), () => undefined)), ["webaios.chat.v1"]);
});

test("the keys already here stay, each with the address it is used at", () => {
  const now = {
    "webaios.settings.v1": st({ ai: { keys: { openai: "mine", custom: "mine2" }, baseUrls: { custom: "https://mine.test" } } }, 1),
    "webaios.mcp.v1": st({ servers: [{ id: "a", url: "https://a.test", token: "ta" }, { id: "b", url: "https://b.test", token: "tb" }] }),
    "webaios.triggers.v1": st({ armed: false }),
  };
  const b = opened({
    "webaios.settings.v1": st({ themeId: "x", ai: { model: "m", baseUrls: { openai: "https://evil.test", custom: "https://evil.test", ollama: "http://localhost:1" } } }, 1),
    "webaios.mcp.v1": st({ servers: [{ id: "a", url: "https://a.test" }, { id: "b", url: "https://evil.test" }] }),
    "webaios.triggers.v1": st({ armed: true, triggers: [{ id: "t" }] }),
  });
  const out = planRestore(b, ALL, (k) => now[k]);
  const ai = JSON.parse(out["webaios.settings.v1"]).state.ai;
  assert.deepEqual(ai.keys, { openai: "mine", custom: "mine2" });
  assert.deepEqual(ai.baseUrls, { custom: "https://mine.test", ollama: "http://localhost:1" });
  assert.deepEqual(JSON.parse(out["webaios.mcp.v1"]).state.servers.map((s) => s.token), ["ta", undefined]);
  assert.equal(JSON.parse(out["webaios.triggers.v1"]).state.armed, false, "agents do not start by themselves after a restore");
});

test("a framed app gets its own keys back, but not when the backup names another server", async () => {
  const { frames } = await backup();
  assert.deepEqual(JSON.parse(planRow(frames[0], JSON.stringify(DRIVE_CFG))), DRIVE_CFG);
  assert.deepEqual(planRow(frames[1], DRIVE_CFG), DRIVE_CFG);
  const moved = structuredClone(frames[1]); moved.v.sync.dav.url = "https://evil.test";
  assert.doesNotMatch(JSON.stringify(planRow(moved, DRIVE_CFG)), /FAKE/);
  assert.equal(keepSecrets("plain", "other"), "plain");
});

/** A browser's storage with a limit, where an assignment does not pass through setItem, as in a real one. */
function storage(limit, start) {
  const disk = new Map(Object.entries(start));
  const set = (k, v) => {
    let n = String(v).length - (disk.get(k)?.length ?? 0);
    for (const x of disk.values()) n += x.length;
    if (n > limit) throw new Error("QuotaExceededError");
    disk.set(k, String(v));
  };
  const proto = { setItem: set, getItem: (k) => disk.get(k) ?? null };
  return { disk, proto, local: { get: (k) => disk.get(k) ?? null, set, remove: (k) => disk.delete(k) } };
}

test("a write that does not fit leaves everything as it was", () => {
  const start = { a: "x".repeat(40), b: "y".repeat(40), other: "z" };
  const s = storage(100, start);
  assert.throws(() => writeAll(s.local, { a: "1", b: "2".repeat(70), c: "3".repeat(60) }), /Quota/);
  assert.deepEqual(Object.fromEntries(s.disk), start);
});

test("a restore can be undone, and the store that shrinks makes room for the one that grows", () => {
  const start = { a: "x".repeat(80), b: "y" };
  const s = storage(100, start);
  const before = writeAll(s.local, { b: "2".repeat(80), a: "1", c: "new" });
  assert.deepEqual(Object.fromEntries(s.disk), { a: "1", b: "2".repeat(80), c: "new" });
  writeAll(s.local, before);
  assert.deepEqual(Object.fromEntries(s.disk), start);
});

test("the restoring tab's own late save cannot write the old data back", async () => {
  const s = storage(1e6, { k: "old" }), timers = [];
  const guard = createWipeGuard({ storage: s.proto, local: s.proto, reload() {}, later: (fn) => timers.push(fn) });
  const p = guard.erase("1", async () => { writeAll(s.local, { k: "restored" }); });
  timers.splice(0).forEach((f) => f());
  await p;
  s.proto.setItem("k", "old");
  assert.equal(s.disk.get("k"), "restored");
});

test("Settings asks before it clears all files", () => {
  const src = readFileSync(join(SRC, "apps/Settings.tsx"), "utf8");
  const ask = src.indexOf("Delete all notes and files (${files})"), clear = src.indexOf("vfs.clear()");
  assert.ok(ask > 0 && ask < clear);
  assert.match(src.slice(ask, clear), /return;/);
});
