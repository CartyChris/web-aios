/* Operator rules: what asks first, what is never readable, how keys parse, what changed. */
import test from "node:test";
import assert from "node:assert/strict";
import { parseKeys, isRiskyLabel, isSecretLabel, scrubSecrets, describeChange, createLoopGuard, OPERATOR_TOOLS, ASK_EVERY_TIME } from "../.test-build/operator.js";
import { layoutCommand } from "../.test-build/operator-window.js";
import { mcpTools } from "../.test-build/operator-mcp.js";
import { trimScreens, validateToolCall } from "../.test-build/aios-agent.js";

test("risky buttons ask; ordinary ones do not", () => {
  for (const l of ["Delete file", "Erase all local data", "Send", "Approve", "Allow all this session", "Sign out"]) assert.ok(isRiskyLabel(l), l);
  for (const l of ["New note", "Open", "Save", "Snake", "Sender"]) assert.ok(!isRiskyLabel(l), l);
  assert.ok(ASK_EVERY_TIME.has("console") && ASK_EVERY_TIME.has("bridge"));
});
test("secrets are recognised, token limits are not secrets", () => {
  for (const l of ["OpenAI API key", "api_key", "Pairing token", "Password"]) assert.ok(isSecretLabel(l), l);
  for (const l of ["Max tokens", "Token budget", "Keyboard"]) assert.ok(!isSecretLabel(l), l);
});
test("nothing shaped like a credential reaches an agent, nor a known secret of any shape", () => {
  const fake = "sk-" + "a1B2".repeat(6), gh = "ghp_" + "Zz9".repeat(8);
  assert.equal(scrubSecrets(`value "${fake}" and ${gh}.`), 'value "(secret)" and (secret).');
  assert.equal(scrubSecrets("token is hunter2hunter2!", ["hunter2hunter2!", "", "ab"]), "token is (secret)");
  for (const s of ["a sk-ill issue", "skeleton-key-for-the-old-castle-door", "task-management-board-for-everyone", "sk-learn-pipeline-for-classification"]) assert.equal(scrubSecrets(s), s);
});
test("key chords", () => {
  const k = parseKeys("cmd+shift+k ArrowLeft*3 space");
  assert.ok(k.ok);
  assert.deepEqual(k.presses.map((p) => [p.key, p.code, p.meta, p.times]), [["K", "KeyK", true, 1], ["ArrowLeft", "ArrowLeft", false, 3], [" ", "Space", false, 1]]);
  for (const bad of ["", "hyper+k", "Nope", "a*999"]) assert.equal(parseKeys(bad).ok, false, bad);
});
test("a change is reported by its words, not its refs", () => {
  assert.equal(describeChange(['[e1] button "Save"'], ['[e9] button "Save"']), "");
  assert.equal(describeChange(['[e1] button "Save"'], ['[e2] button "Saved"']), '+ [e2] button "Saved"\n- button "Save"');
});
test("repeating an action that does nothing is called out", () => {
  const g = createLoopGuard();
  assert.equal(g.note("a", false), null); assert.equal(g.note("a", false), null);
  assert.match(g.note("a", false), /changed nothing 3 times/);
  assert.equal(g.note("a", true), null); assert.equal(g.note("a", false), null);
});
test("window commands are checked before they run", () => {
  assert.deepEqual(layoutCommand({ action: "snap", zone: "left" }, true, 4), { ok: true, do: "snap", zone: "left" });
  for (const a of [{ action: "snap", zone: "up" }, { action: "move", x: 1 }, { action: "switch_workspace", number: 9 }, { action: "explode" }]) assert.equal(layoutCommand(a, true, 4).ok, false);
  assert.equal(layoutCommand({ action: "maximize" }, false, 4).ok, false);
});
test("every screen tool reaches MCP once and validates", () => {
  const names = mcpTools().map((t) => t.name);
  assert.equal(new Set(names).size, names.length);
  for (const t of OPERATOR_TOOLS) assert.ok(names.includes(t.name), t.name);
  assert.equal(validateToolCall("ui_click", {}).kind, "invalid");
});
test("a long run drops old screens, a short one is untouched", () => {
  const turn = (n) => Array.from({ length: n }, () => ({ role: "user", content: "Result of ui_snapshot:\n" + "x".repeat(9000) }));
  const short = turn(3); assert.equal(trimScreens(short), short);
  const long = trimScreens(turn(10));
  assert.equal(long.filter((m) => m.content.length > 5000).length, 4);
  assert.ok(long.at(-1).content.length > 5000);
});
