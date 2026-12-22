/**
 * The whole SSRF gate that /api/read (and the proxy routes) stand behind: which URLs are refused
 * by their text, which hostnames are refused by what they resolve to, and that a redirect is judged
 * at every hop. The resolver and the fetch are injected, so nothing here touches a network.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { isPrivateAddress, judgeUrl, judgeAddresses, assertPublicWith, followPublic } from "../.test-build/ssrf.js";

const resolver = (table) => async (host) => {
  if (!(host in table)) throw new Error("ENOTFOUND");
  return table[host];
};

test("IPv4 written inside IPv6 is judged as that IPv4 address, in both spellings", () => {
  // new URL turns [::ffff:127.0.0.1] into [::ffff:7f00:1]; the hex form used to slip through.
  for (const ip of ["::ffff:7f00:1", "::ffff:a9fe:a9fe", "::ffff:0a00:0001", "::ffff:c0a8:101", "::ffff:ac10:1", "::127.0.0.1", "::7f00:1", "64:ff9b::a9fe:a9fe", "64:ff9b::7f00:1", "2002:7f00:1::", "2002:a9fe:a9fe::1", "0:0:0:0:0:ffff:7f00:1"]) {
    assert.equal(isPrivateAddress(ip), true, `${ip} must be blocked`);
  }
  for (const ip of ["::ffff:808:808", "::ffff:8.8.8.8", "64:ff9b::808:808", "2002:808:808::1", "2606:4700:4700::1111", "2a00:1450:4001::200e"]) {
    assert.equal(isPrivateAddress(ip), false, `${ip} must be allowed`);
  }
});

test("the other IPv6 and IPv4 reserved ranges are refused too", () => {
  for (const ip of ["fec0::1", "ff02::1", "2001:db8::1", "2001:0:4136:e378:8000:63bf:3fff:fdd2", "fe80::1%en0", "192.0.0.8", "198.18.0.1", "198.19.255.255", "0.0.0.0", "255.255.255.255"]) {
    assert.equal(isPrivateAddress(ip), true, `${ip} must be blocked`);
  }
  for (const ip of ["198.17.0.1", "198.20.0.1", "192.0.1.1", "100.63.255.255", "100.128.0.1", "172.15.255.255", "172.32.0.0"]) {
    assert.equal(isPrivateAddress(ip), false, `${ip} must be allowed`);
  }
  for (const junk of ["1:2:3:4:5:6:7:8:9", "::1::2", "gggg::1", "12345::1", ":::", "1.2.3.4.5"]) assert.equal(isPrivateAddress(junk), true, `${junk} must fail closed`);
});

test("by its text alone a URL to this machine or the metadata service is refused, in every spelling", () => {
  const refused = [
    "http://localhost/", "http://localhost:3000/admin", "http://LOCALHOST./", "http://foo.localhost/", "http://127.0.0.1/", "http://127.1/", "http://[::1]/", "http://[::]/",
    "http://169.254.169.254/latest/meta-data/", "http://metadata.google.internal/", "http://instance-data/", "http://printer.local/", "http://db.internal/",
    "http://10.0.0.5/", "http://172.16.0.1/", "http://172.31.255.254/", "http://192.168.1.1/",
    "http://2130706433/", "http://0x7f000001/", "http://0x7f.0.0.1/", "http://0177.0.0.1/", "http://017700000001/", "http://2852039166/", "http://0xa9fea9fe/",
    "http://[::ffff:127.0.0.1]/", "http://[::ffff:169.254.169.254]/", "http://[0:0:0:0:0:ffff:7f00:1]/", "http://[fd00::1]/", "http://[fe80::1]/",
  ];
  for (const u of refused) assert.equal(judgeUrl(u).ok, false, `${u} must be refused`);
});

test("a URL that is not plain http(s), or carries a password, or does not parse, is refused with a reason", () => {
  assert.deepEqual(judgeUrl("ftp://example.com/"), { ok: false, reason: "Only http and https are allowed." });
  assert.deepEqual(judgeUrl("file:///etc/passwd"), { ok: false, reason: "Only http and https are allowed." });
  assert.deepEqual(judgeUrl("javascript:alert(1)"), { ok: false, reason: "Only http and https are allowed." });
  assert.deepEqual(judgeUrl("not a url"), { ok: false, reason: "Not a valid URL." });
  assert.equal(judgeUrl("http://user:pw@example.com/").ok, false);
  assert.equal(judgeUrl("http://localhost@example.com/").ok, false, "a user name in front of the host is refused outright");
  assert.equal(judgeUrl("http://localhost/").reason, "That host is not reachable through the proxy.");
  assert.equal(judgeUrl("http://10.0.0.1/").reason, "That address range is not reachable through the proxy.");
});

test("public addresses and names pass the text check, and a name still has to resolve to public addresses", () => {
  assert.deepEqual([judgeUrl("https://example.com/a?b=1").ok, judgeUrl("https://example.com/").literal], [true, false]);
  assert.deepEqual([judgeUrl("http://93.184.216.34/").ok, judgeUrl("http://93.184.216.34/").literal], [true, true]);
  assert.equal(judgeUrl("http://[2606:4700:4700::1111]/").ok, true);
  assert.equal(judgeUrl("https://en.wikipedia.org/wiki/Transformer_(deep_learning)").ok, true);
});

test("a hostname that resolves to a private address is refused, even if only one of its addresses is", async () => {
  const dns = resolver({
    "localtest.me": ["127.0.0.1"], "rebind.test": ["93.184.216.34", "10.0.0.7"], "meta.test": ["169.254.169.254"], "six.test": ["::ffff:7f00:1"],
    "ok.test": ["93.184.216.34", "2606:4700:4700::1111"], "empty.test": [],
  });
  for (const host of ["localtest.me", "rebind.test", "meta.test", "six.test"]) {
    await assert.rejects(assertPublicWith(`https://${host}/`, dns), { message: "That host resolves to a private address." }, host);
  }
  await assert.rejects(assertPublicWith("https://nowhere.test/", dns), { message: "Could not resolve that host." });
  await assert.rejects(assertPublicWith("https://empty.test/", dns), { message: "Could not resolve that host." });
  assert.equal((await assertPublicWith("https://ok.test/x", dns)).href, "https://ok.test/x");
  await assert.rejects(assertPublicWith("http://127.0.0.1/", dns), { message: "That address range is not reachable through the proxy." });
  assert.equal(judgeAddresses(["8.8.8.8"]), null);
  assert.equal(judgeAddresses([]), "Could not resolve that host.");
});

test("a literal address never reaches the resolver, and a refused one never reaches the fetch", async () => {
  let looked = 0;
  const dns = async () => { looked++; return ["93.184.216.34"]; };
  await assertPublicWith("http://93.184.216.34/", dns);
  assert.equal(looked, 0);
  let fetched = 0;
  const gate = { assert: (u) => assertPublicWith(u, dns), fetchOne: async () => { fetched++; return { status: 200, headers: { get: () => null } }; } };
  await assert.rejects(followPublic("http://169.254.169.254/", gate));
  assert.equal(fetched, 0);
});

const page = (status, location) => ({ status, headers: { get: (n) => (n.toLowerCase() === "location" ? location ?? null : null) } });
const web = (routes, dns) => {
  const seen = [];
  return {
    seen,
    deps: {
      assert: (u) => assertPublicWith(u, dns),
      fetchOne: async (url) => { seen.push(url.href); return routes[url.href] ?? page(404); },
    },
  };
};
const DNS = resolver({ "a.test": ["93.184.216.34"], "b.test": ["93.184.216.35"], "evil.test": ["10.1.2.3"] });

test("a redirect is followed hop by hop, relative locations included, and the final address is reported", async () => {
  const w = web({ "https://a.test/start": page(301, "/next"), "https://a.test/next": page(302, "https://b.test/end?x=1"), "https://b.test/end?x=1": page(200) }, DNS);
  const r = await followPublic("https://a.test/start", w.deps);
  assert.equal(r.finalUrl, "https://b.test/end?x=1");
  assert.equal(r.res.status, 200);
  assert.deepEqual(w.seen, ["https://a.test/start", "https://a.test/next", "https://b.test/end?x=1"]);
});

test("a public page that redirects to the metadata service, localhost, a private name or an IPv6 spelling is stopped at that hop", async () => {
  for (const to of ["http://169.254.169.254/latest/meta-data/", "http://localhost:8080/", "http://127.0.0.1/", "https://evil.test/inside", "http://[::ffff:7f00:1]/", "http://2130706433/", "http://10.0.0.1/", "ftp://a.test/"]) {
    const w = web({ "https://a.test/": page(302, to) }, DNS);
    await assert.rejects(followPublic("https://a.test/", w.deps), `redirect to ${to} must be refused`);
    assert.deepEqual(w.seen, ["https://a.test/"], `${to} must never be fetched`);
  }
});

test("a redirect with no place to go, or too many of them, is an error", async () => {
  await assert.rejects(followPublic("https://a.test/", web({ "https://a.test/": page(302) }, DNS).deps), { message: "Redirect without a location." });
  const loop = { "https://a.test/": page(302, "/") };
  const w = web(loop, DNS);
  await assert.rejects(followPublic("https://a.test/", w.deps), { message: "Too many redirects." });
  assert.equal(w.seen.length, 5, "the original request and four redirects");
  await assert.rejects(followPublic("https://a.test/", { ...web(loop, DNS).deps, maxRedirects: 1 }), { message: "Too many redirects." });
});
