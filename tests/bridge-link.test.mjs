/* Pairing links and local-model routing through the bridge. */
import test from "node:test";
import assert from "node:assert/strict";
import { parsePairingHash, stripPairing, normaliseBridgeBase, bridgeRouteFor, rewriteThroughBridge } from "../.test-build/bridge-link.js";

const TOKEN = "0123456789abcdef0123456789abcdef";

test("the link the daemon prints pairs", () => {
  const hash = `#bridge=${encodeURIComponent("http://127.0.0.1:8789")}&token=${TOKEN}`;
  assert.deepEqual(parsePairingHash(hash), { base: "http://127.0.0.1:8789", token: TOKEN });
  assert.deepEqual(parsePairingHash(`#token=${TOKEN}&bridge=localhost:8787`), { base: "http://localhost:8787", token: TOKEN }, "either order, scheme optional");
});

test("only a bridge on this machine, over http, with a sane token", () => {
  for (const bad of [
    `#bridge=http://evil.example:8787&token=${TOKEN}`,
    `#bridge=https://127.0.0.1:8787&token=${TOKEN}`,
    `#bridge=http://127.0.0.1.evil.example&token=${TOKEN}`,
    `#bridge=http://user:pw@127.0.0.1:8787&token=${TOKEN}`,
    `#bridge=http://127.0.0.1:8787/path&token=${TOKEN}`,
    "#bridge=http://127.0.0.1:8787&token=short",
    "#bridge=http://127.0.0.1:8787&token=has%20space%20in%20it",
    "#settings",
    "",
  ]) assert.equal(parsePairingHash(bad), null, bad);
  assert.equal(normaliseBridgeBase("[::1]:8787"), "http://[::1]:8787");
});

test("the pairing is removed from the hash, anything else kept", () => {
  assert.equal(stripPairing(`#bridge=x&token=${TOKEN}`), "");
  assert.equal(stripPairing(`#app=notes&bridge=x&token=${TOKEN}`), "#app=notes");
});

test("stock local model URLs go through the bridge; changed ones do not", () => {
  assert.equal(bridgeRouteFor("ollama", "http://localhost:11434/v1"), "/ollama");
  assert.equal(bridgeRouteFor("ollama", "http://127.0.0.1:11434/v1"), "/ollama");
  assert.equal(bridgeRouteFor("lmstudio", "http://localhost:1234/v1"), "/lmstudio");
  assert.equal(bridgeRouteFor("ollama", "http://192.168.1.20:11434/v1"), null, "another machine: the person set it, keep it");
  assert.equal(bridgeRouteFor("ollama", "http://localhost:9999/v1"), null);
  assert.equal(bridgeRouteFor("openai", "https://api.openai.com/v1"), null);
  assert.equal(bridgeRouteFor("ollama", "not a url"), null);
});

test("rewriting keeps the path and query", () => {
  assert.equal(rewriteThroughBridge("http://localhost:11434/v1/chat/completions?x=1", "http://127.0.0.1:8787/", "/ollama"), "http://127.0.0.1:8787/ollama/v1/chat/completions?x=1");
});
