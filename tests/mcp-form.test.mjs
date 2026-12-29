/* An MCP tool's schema to a form, and the form back to typed arguments. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { toolFields, startArgs, toolArguments, NOT_A_NUMBER } from "../.test-build/mcp-form.js";

const schema = {
  type: "object",
  properties: {
    path: { type: "string", description: "Where" }, deep: { type: "boolean" }, count: { type: "integer", default: 5 }, ratio: { type: "number" },
    mode: { enum: ["fast", "slow", 3, null], default: "slow" }, tags: { type: "array", items: { type: "string" } }, opts: { type: "object" },
  },
  required: ["path", "count"],
};
const fields = toolFields(schema);
const kinds = (s) => Object.fromEntries(toolFields(s).map((f) => [f.name, f.kind]));

test("each type gets its own control, with required marks and defaults", () => {
  assert.deepEqual(kinds(schema), { path: "text", deep: "boolean", count: "integer", ratio: "number", mode: "choice", tags: "json", opts: "json" });
  assert.deepEqual(fields.filter((f) => f.required).map((f) => f.name), ["path", "count"]);
  assert.deepEqual(startArgs(fields), { count: "5", mode: "1" });
});

test("arguments reach the server with their real types", () => {
  const r = toolArguments(fields, { path: " a b ", deep: true, count: "5", ratio: "0.5", mode: "2", tags: '["x","y"]', opts: '{"k":[1]}' });
  assert.deepEqual(r, { ok: true, args: { path: " a b ", deep: true, count: 5, ratio: 0.5, mode: 3, tags: ["x", "y"], opts: { k: [1] } } });
});

test("empty optional fields are left out, and an unticked optional box says nothing until touched", () => {
  assert.deepEqual(toolArguments(fields, { path: "p", count: "1", tags: " " }).args, { path: "p", count: 1 });
  assert.deepEqual(toolArguments(fields, { path: "p", count: "1", deep: false }).args, { path: "p", count: 1, deep: false });
  assert.deepEqual(toolArguments(toolFields({ properties: { sure: { type: "boolean" } }, required: ["sure"] }), {}).args, { sure: false });
});

test("wrong input is explained per field and nothing is sent", () => {
  const r = toolArguments(fields, { count: "1.5", ratio: NOT_A_NUMBER, mode: "9", tags: '{"a":1}', opts: "{oops" });
  assert.equal(r.ok, false);
  assert.deepEqual(Object.keys(r.errors), ["path", "count", "ratio", "mode", "tags", "opts"]);
  assert.match(r.errors.tags, /list/);
  assert.match(r.errors.opts, /not valid JSON/);
});

test("generated schemas: optional unions, references and titled constants", () => {
  assert.deepEqual(kinds({
    $defs: { Color: { enum: ["red"] }, Box: { type: "object" }, Loop: { $ref: "#/$defs/Loop" } },
    properties: {
      a: { anyOf: [{ type: "integer" }, { type: "null" }] }, b: { type: ["boolean", "null"] }, c: { $ref: "#/$defs/Color" }, d: { $ref: "#/$defs/Box" },
      e: { oneOf: [{ const: "x", title: "X" }, { const: "y" }] }, f: { anyOf: [{ type: "string" }, { type: "array" }] }, g: { $ref: "#/$defs/Loop" }, h: true, i: { type: ["string", "integer"] },
    },
  }), { a: "integer", b: "boolean", c: "choice", d: "json", e: "choice", f: "json", g: "text", h: "text", i: "text" });
});

test("a broken schema or a hostile name gives a harmless form", () => {
  for (const s of [undefined, null, 5, [], { properties: 3 }, { properties: {}, required: "x" }]) assert.deepEqual(toolFields(s), []);
  const f = toolFields(JSON.parse('{"properties":{"__proto__":{"type":"string"}}}'));
  const r = toolArguments(f, Object.fromEntries([["__proto__", "v"]]));
  assert.equal(JSON.stringify(r.args), '{"__proto__":"v"}');
  assert.equal(({}).v, undefined);
});
