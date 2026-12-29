// Archives like GitHub's, and answers for the page's requests to /api/proxy.
import fs from "node:fs";
import path from "node:path";
import { crc32 } from "node:zlib";
import { BASE } from "./browser.mjs";

/** A zip with every file, uncompressed, inside one folder. */
export function archive(top, files) {
  const parts = [], directory = [];
  let at = 0;
  for (const [name, content] of Object.entries(files)) {
    const file = Buffer.from(`${top}/${name}`), data = Buffer.from(content);
    const head = (length, sign) => { const h = Buffer.alloc(length); h.writeUInt32LE(sign, 0); return h; };
    const local = head(30, 0x04034b50), central = head(46, 0x02014b50);
    for (const [h, o] of [[local, 4], [central, 6]]) {
      h.writeUInt16LE(20, o); h.writeUInt32LE(crc32(data), o + 10); h.writeUInt32LE(data.length, o + 14); h.writeUInt32LE(data.length, o + 18); h.writeUInt16LE(file.length, o + 22);
    }
    central.writeUInt32LE(at, 42);
    parts.push(local, file, data); directory.push(central, file);
    at += 30 + file.length + data.length;
  }
  const cd = Buffer.concat(directory), end = Buffer.alloc(22), n = Object.keys(files).length;
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(n, 8); end.writeUInt16LE(n, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, cd, end]);
}

/** Answer /api/proxy for these addresses, over a second connection to the page: the bytes, or
 *  { status, json }. Any other address is a 404. Returns the addresses that were asked for. */
export async function githubFor(t, b, answers) {
  const port = fs.readFileSync(path.join(b.dir, "DevToolsActivePort"), "utf8").split("\n")[0];
  const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const sock = new WebSocket(pages.find((x) => x.type === "page" && x.url.startsWith(BASE)).webSocketDebuggerUrl);
  await new Promise((ok, no) => { sock.onopen = ok; sock.onerror = no; });
  t.after(() => sock.close());
  const asked = [];
  let id = 1;
  await new Promise((ok) => {
    sock.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id === 1) ok();
      if (m.method !== "Fetch.requestPaused") return;
      const url = new URL(m.params.request.url).searchParams.get("url") ?? "";
      asked.push(url);
      const a = answers[url] ?? { status: 404, json: { error: "404" } }, zip = Buffer.isBuffer(a);
      sock.send(JSON.stringify({ id: ++id, method: "Fetch.fulfillRequest", params: {
        requestId: m.params.requestId, responseCode: zip ? 200 : a.status,
        responseHeaders: [{ name: "content-type", value: zip ? "application/zip" : "application/json" }],
        body: (zip ? a : Buffer.from(JSON.stringify(a.json))).toString("base64"),
      } }));
    };
    sock.send(JSON.stringify({ id: 1, method: "Fetch.enable", params: { patterns: [{ urlPattern: "*/api/proxy*" }] } }));
  });
  return asked;
}
