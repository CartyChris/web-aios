/* "Nothing matched" and "could not be reached" are different facts. Four services say the first with a 404. */
import test from "node:test";
import assert from "node:assert/strict";
import { fetchServiceText } from "../.test-build/service-fetch.js";
import { SERVICES } from "../.test-build/services.js";

const service = (id) => SERVICES.find((s) => s.id === id);
const answer = (t, status, body) => t.mock.method(globalThis, "fetch", async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status }));

for (const [id, args, body] of [
  ["openfda", { drug: "zzz" }, { error: { code: "NOT_FOUND", message: "No matches found!" } }],
  ["dictionary", { word: "zzz" }, { title: "No Definitions Found" }],
  ["postcode", { code: "00000" }, {}],
  ["pageviews", { article: "zzz" }, { type: "about:blank", title: "Not found." }],
]) test(`${id}: a 404 that means "no matches" reads as empty`, async (t) => {
  answer(t, 404, body);
  assert.equal(service(id).parse((await fetchServiceText(service(id), args)).body).empty, true);
});

test("every other failure still throws, in words", async (t) => {
  const fda = () => fetchServiceText(service("openfda"), { drug: "x" });
  answer(t, 404, "<html>gone</html>"); await assert.rejects(fda, /^Error: HTTP 404$/);
  answer(t, 500, { error: { message: "Server is down" } }); await assert.rejects(fda, /^Error: Server is down$/);
  answer(t, 413, { error: "Response exceeds the 5 MB proxy limit." }); await assert.rejects(fda, /5 MB/);
  answer(t, 500, {}); await assert.rejects(() => fetchServiceText(service("postcode"), { code: "1" }), /answered HTTP 500/);
  const other = SERVICES.find((s) => !s.missIs404 && s.reach === "direct" && !s.params.some((p) => p.required));
  answer(t, 404, {}); await assert.rejects(() => fetchServiceText(other, {}), /HTTP 404/);
});
