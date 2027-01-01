/* What an agent's steps are called on screen. */
import test from "node:test";
import assert from "node:assert/strict";
import { toolWords } from "../.test-build/tool-words.js";

test("a step says what it looks at, in words, and never a raw argument it cannot show", () => {
  assert.equal(toolWords("read_file", { path: "/notes/a.md" }), "Reading /notes/a.md");
  assert.equal(toolWords("web_search", { query: "tea  prices\n2027" }), 'Searching the web for "tea prices 2027"');
  assert.equal(toolWords("web_read", { url: "https://www.example.com/a?b=c" }), "Reading example.com");
  assert.equal(toolWords("web_read", {}), "Reading a page");
  assert.equal(toolWords("search_os", { query: 7 }), "Searching your files and apps");
  assert.equal(toolWords("some_new_tool", {}), "Running some new tool");
  assert.ok(toolWords("timeline", { query: "x".repeat(500) }).length < 90);
});
