/** The page's side of the bridge, run as it is: a stopped bridge must not take local models down
 *  with it, and a pairing link must not replace a working pairing unasked. */
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { canLoadKernel, loadKernel } from "./kernel-harness.mjs";

const opts = { skip: !canLoadKernel };
const { useBridge, localModelFetch, installBridgePairing } = canLoadKernel ? await loadKernel("bridge") : {};
const { bus } = canLoadKernel ? await loadKernel("bus") : {};
const HOME = "http://127.0.0.1:8787";
let calls, hashchange, notes, asked, answer;
/** base -> the token that bridge takes. Any other address refuses the connection. */
const bridges = (up) => { globalThis.fetch = async (url, init) => {
  calls.push(String(url));
  const base = Object.keys(up).find((b) => String(url).startsWith(b));
  if (!base) throw new TypeError("connection refused");
  const known = up[base] === "" || new Headers(init?.headers).get("x-aurora-token") === up[base];
  if (String(url).endsWith("/health")) return Response.json({ version: "2.2.0", ...(known ? { root: "/home/me/ws" } : {}) });
  return Response.json({}, { status: known ? 200 : 401 });
}; };
const settle = () => new Promise((r) => setTimeout(r, 20));
async function follow(hash) {
  globalThis.location = { protocol: "https:", pathname: "/", search: "", hash };
  hashchange();
  await settle();
  const { base, token } = useBridge.getState();
  return { base, token };
}
if (canLoadKernel) {
  globalThis.history = { replaceState() {} };
  globalThis.location = { protocol: "https:", pathname: "/", search: "", hash: "" };
  window.addEventListener = (t, f) => { if (t === "hashchange") hashchange = f; };
  window.confirm = (q) => { asked.push(q); return answer; };
  bus.on("notify", (n) => notes.push(n.title));
  installBridgePairing();
  beforeEach(() => { calls = []; notes = []; asked = []; answer = false; useBridge.setState({ base: HOME, token: "goodtoken1", status: "online", info: null }); });
}

test("Ollama is asked directly when the paired bridge is stopped or has a new token", opts, async () => {
  bridges({});
  assert.equal(await useBridge.getState().check(), false);
  assert.equal(useBridge.getState().status, "offline");
  assert.equal(localModelFetch("ollama", "http://localhost:11434/v1"), undefined);
  bridges({ [HOME]: "another-token" });
  await useBridge.getState().check();
  assert.equal(useBridge.getState().status, "stale-token");
  assert.equal(localModelFetch("lmstudio", "http://localhost:1234/v1"), undefined);
});

test("a bridge that stopped since the last check is stepped over, and a request the person stopped is not sent again", opts, async () => {
  const url = "http://localhost:11434/v1/chat/completions";
  bridges({ "http://localhost:11434": "" });
  assert.equal((await localModelFetch("ollama", "http://localhost:11434/v1")(url, { method: "POST" })).status, 200);
  assert.deepEqual(calls.filter((c) => c.includes("completions")), [`${HOME}/ollama/v1/chat/completions`, url]);
  await settle();
  useBridge.setState({ status: "online" }); calls.length = 0;
  await assert.rejects(localModelFetch("ollama", "http://localhost:11434/v1")(url, { signal: AbortSignal.abort() }));
  assert.equal(calls.length, 1);
});

test("a link to a bridge that does not answer, or refuses the token, leaves the saved pairing", opts, async () => {
  bridges({ [HOME]: "goodtoken1", "http://127.0.0.1:9000": "its-own-token" });
  for (const base of ["http://127.0.0.1:9", "http://127.0.0.1:9000", HOME]) {
    assert.deepEqual(await follow(`#bridge=${encodeURIComponent(base)}&token=anything-at-all`), { base: HOME, token: "goodtoken1" }, base);
  }
  assert.equal(notes.length, 3); assert.equal(asked.length, 0);
  assert.equal(useBridge.getState().status, "online");
});

test("the same bridge after a restart pairs without a question; another address asks first", opts, async () => {
  bridges({ [HOME]: "new-token-1", "http://127.0.0.1:9000": "its-own-token" });
  assert.equal((await follow(`#bridge=${HOME}&token=new-token-1`)).token, "new-token-1");
  assert.equal(asked.length, 0);
  const other = "#bridge=http://127.0.0.1:9000&token=its-own-token";
  assert.equal((await follow(other)).base, HOME);
  assert.match(asked[0], /127\.0\.0\.1:9000 \(folder \/home\/me\/ws\) instead of the one at http:\/\/127\.0\.0\.1:8787/);
  answer = true;
  assert.deepEqual(await follow(other), { base: "http://127.0.0.1:9000", token: "its-own-token" });
});

test("with nothing paired yet a link pairs at once", opts, async () => {
  useBridge.setState({ base: "", token: "" });
  bridges({ [HOME]: "first-token" });
  assert.equal((await follow(`#bridge=${HOME}&token=first-token`)).token, "first-token");
  assert.equal(asked.length, 0);
});
