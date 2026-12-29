/* Terminal: tokenising, pipes, completion and the text filters. */
import test from "node:test";
import assert from "node:assert/strict";
import {
  tokenize, splitPipeline, resolvePath, complete, parseFlags, grepText, wcText, headText, tailText, sortText, treeText, globMatch, parseShell,
} from "../.test-build/shellparse.js";

test("tokenize honours quotes and escapes", () => {
  assert.deepEqual(tokenize(`write "a b.md" 'it''s' x\\ y`), ["write", "a b.md", "its", "x y"]);
  assert.deepEqual(tokenize(`echo ""`), ["echo", ""]);
  assert.deepEqual(tokenize("  ls   /notes  "), ["ls", "/notes"]);
});

test("pipes split only outside quotes", () => {
  assert.deepEqual(splitPipeline(`cat a | grep "x|y" | wc -l`), { ok: true, stages: ["cat a", `grep "x|y"`, "wc -l"] });
  assert.equal(splitPipeline("cat a |").ok, false);
  assert.equal(splitPipeline("cat a || b").ok, false);
  assert.equal(splitPipeline(`echo "open`).ok, false);
});

test("resolvePath", () => {
  assert.equal(resolvePath("/notes", "../code/./x.ts"), "/code/x.ts");
  assert.equal(resolvePath("/notes", "/abs"), "/abs");
  assert.equal(resolvePath("/", ".."), "/");
});

const PATHS = ["/notes/alpha.md", "/notes/alpine.md", "/notes/sub/b.md", "/code/x.ts"];
const CMDS = ["cat", "cd", "clear", "grep", "ls"];

test("completion: commands first word, common prefix when ambiguous", () => {
  assert.deepEqual(complete("gr", CMDS, PATHS, "/"), { line: "grep ", options: [] });
  const c = complete("c", CMDS, PATHS, "/");
  assert.equal(c.line, "c");
  assert.deepEqual(c.options, ["cat", "cd", "clear"]);
});

test("completion: paths relative to cwd, folders keep the slash", () => {
  assert.deepEqual(complete("cat no", CMDS, PATHS, "/"), { line: "cat notes/", options: [] });
  const c = complete("cat al", CMDS, PATHS, "/notes");
  assert.equal(c.line, "cat alp");
  assert.deepEqual(c.options, ["alpha.md", "alpine.md"]);
  assert.deepEqual(complete("cat /notes/s", CMDS, PATHS, "/"), { line: "cat /notes/sub/", options: [] });
  assert.deepEqual(complete("cat ../code/", CMDS, PATHS, "/notes"), { line: "cat ../code/x.ts ", options: [] });
});

test("completion after a pipe is a command again", () => {
  assert.equal(complete("cat a | gr", CMDS, PATHS, "/").line, "cat a | grep ");
});

test("flags", () => {
  const f = parseFlags(["-iv", "-n", "5", "pat", "file"], ["n"]);
  assert.deepEqual([...f.flags].sort(), ["i", "v"]);
  assert.equal(f.values.n, "5");
  assert.deepEqual(f.rest, ["pat", "file"]);
  assert.equal(parseFlags(["-3"]).values.n, "3");
  assert.deepEqual(parseFlags(["--", "-x"]).rest, ["-x"]);
});

const TEXT = "alpha\nBeta\ngamma alpha\ndelta\n";

test("grep: regex, -i, -v, -c, -n, bad regex matched literally", () => {
  assert.equal(grepText(TEXT, "alpha"), "alpha\ngamma alpha");
  assert.equal(grepText(TEXT, "beta", { ignoreCase: true }), "Beta");
  assert.equal(grepText(TEXT, "a$", { invert: true }), "");
  assert.equal(grepText(TEXT, "alpha", { count: true }), "2");
  assert.equal(grepText(TEXT, "delta", { lineNumbers: true }), "4:delta");
  assert.equal(grepText("a(b\nc", "a(b"), "a(b");
});

test("wc, head, tail, sort", () => {
  assert.deepEqual(wcText(TEXT), { lines: 4, words: 5, chars: TEXT.length });
  assert.deepEqual(wcText(""), { lines: 0, words: 0, chars: 0 });
  assert.equal(headText(TEXT, 2), "alpha\nBeta");
  assert.equal(tailText(TEXT, 1), "delta");
  assert.equal(tailText(TEXT, 0), "");
  assert.equal(sortText("b\na\nb\n", { unique: true }), "a\nb");
  assert.equal(sortText("10\n9\n100", { numeric: true, reverse: true }), "100\n10\n9");
});

test("tree draws folders first and counts", () => {
  const t = treeText(PATHS, "/notes");
  assert.equal(t.text, "/notes\n|-- sub/\n|   `-- b.md\n|-- alpha.md\n`-- alpine.md");
  assert.equal(t.dirs, 1);
  assert.equal(t.files, 3);
});

test("glob", () => {
  assert.equal(globMatch("notes.md", "*.md"), true);
  assert.equal(globMatch("notes.md", "*.ts"), false);
  assert.equal(globMatch("Notes.md", "note"), true);
  assert.equal(globMatch("a1", "a?"), true);
});

test("Tab on a name with a space gives a line that runs", () => {
  const paths = ["/notes/my note.md", "/notes/other.md", "/my dir/a's.md"];
  const tab = (l) => complete(l, ["cat"], paths, "/").line;
  assert.equal(tokenize(tab("cat /notes/my"))[1], "/notes/my note.md");
  assert.equal(tab("cat /notes/my"), "cat /notes/my\\ note.md ");
  assert.equal(tab("cat /notes/my\\ no"), "cat /notes/my\\ note.md ");
  assert.equal(tab('cat "/notes/my no'), 'cat "/notes/my note.md" ');
  assert.equal(tab("cat '/notes/my no"), "cat '/notes/my note.md' ");
  assert.equal(tab('cat "/my'), 'cat "/my dir/', "a folder keeps its quote open");
  assert.equal(tokenize(tab("cat '/my dir/a"))[1], "/my dir/a's.md");
  assert.equal(tab("cat ~/no"), "cat ~/notes/");
});

test("Tab after a redirect or a joined command, and into an empty folder", () => {
  assert.equal(complete("cat a >no", CMDS, PATHS, "/").line, "cat a >notes/");
  assert.equal(complete("cat a && gr", CMDS, PATHS, "/").line, "cat a && grep ");
  assert.equal(complete("cd em", CMDS, ["/empty/"], "/").line, "cd empty/");
});

test("an escaped quote inside double quotes does not end them for the pipe splitter", () => {
  assert.deepEqual(splitPipeline('echo "say \\"a | b\\" now"'), { ok: true, stages: ['echo "say \\"a | b\\" now"'] });
});

test("a flag's value may be in the same word", () => {
  assert.equal(parseFlags(["-n5", "f"], ["n"]).values.n, "5");
  const f = parseFlags(["-d,", "-f1,3"], ["d", "f"]);
  assert.deepEqual(f.values, { d: ",", f: "1,3" });
});

test("tree shows an empty folder as a folder", () => {
  const t = treeText(["/a/", "/b.md"], "/");
  assert.equal(t.text, "/\n|-- a/\n`-- b.md");
  assert.deepEqual([t.dirs, t.files], [1, 1]);
});

const parsed = (l, script) => { const p = parseShell(l, script); assert.ok(p.ok, p.reason); return p.list; };
const why = (l, script) => { const p = parseShell(l, script); assert.equal(p.ok, false, `accepted: ${l}`); return p.reason; };

test("the grammar: joiners, pipes, redirects, and which text was quoted", () => {
  const l = parsed(`cat a | sort > "b c" && echo 'x'y || pwd; ls`);
  assert.deepEqual(l.map((x) => x.join), [";", "&&", "||", ";"]);
  assert.equal(l[0].node.commands.length, 2);
  assert.deepEqual(l[0].node.commands[1].redirects, [{ op: ">", word: { parts: [{ t: "lit", v: "b c", q: true }] } }]);
  assert.deepEqual(l[1].node.commands[0].words[1].parts, [{ t: "lit", v: "x", q: true }, { t: "lit", v: "y", q: false }]);
});

test("a line that cannot run says why", () => {
  assert.match(why("echo hi >"), /missing file name after >/);
  assert.match(why("echo hi > | wc"), /missing file name after >/);
  assert.match(why("a &&"), /missing command after &&/);
  assert.match(why("| a"), /missing command before \|/);
  assert.match(why("a |"), /missing command after \|/);
  assert.match(why("a | | b"), /missing command/);
  assert.match(why("; a"), /missing command before ;/);
  assert.match(why("a ;; b"), /;;/);
  assert.match(why("echo it's"), /closing quote/);
  assert.match(why('echo "x'), /closing quote/);
  assert.match(why("sleep 5 &"), /background/);
  assert.match(why("cat x 2> y"), /2>/);
  assert.match(why("cat x &> y"), /&>/);
  assert.match(why("cat << EOF"), /<</);
  assert.match(why("a > b > c"), /only one output/);
  assert.match(why("echo $(date"), /missing \)/);
  assert.match(why("echo $(echo $(date))"), /inside another/);
  assert.match(why("echo $((1+2))"), /arithmetic/);
  assert.match(why("echo ${X:-1}"), /only \$\{NAME\}/);
  assert.match(why("echo `date`"), /backticks/);
  assert.match(why("if true; then echo"), /missing fi/);
  assert.match(why("if true; echo x; fi"), /missing then|without if/);
  assert.match(why("fi"), /without if/);
  assert.match(why("for x in a do echo; done"), /missing ; do after the list/);
  assert.match(why("while true; do ls; done"), /while is not supported/);
  assert.match(why("for x in a; do ls; done | wc"), /cannot follow done/);
  assert.match(why("ls\nif true; then\necho x\n", true), /^line \d+: missing fi/);
});

test("ask takes the line as typed, up to a pipe", () => {
  const words = (l) => parsed(l)[0].node.commands[0].words.map((w) => w.parts.map((p) => p.v).join(""));
  assert.deepEqual(words("ask is 5 > 3 && why; *?"), ["ask", "is 5 > 3 && why; *?"]);
  assert.deepEqual(words("ask what's new | really"), ["ask", "what's new | really"]);
  assert.deepEqual(words('ask say "a | b"'), ["ask", 'say "a | b"']);
  assert.equal(parsed("ask hi | wc -l")[0].node.commands.length, 2);
  assert.equal(parsed("for x in 1; do ask hi; done").length, 1);
});

test("# is a comment at the start of a line, and mid-line only in a script", () => {
  assert.equal(parsed("# just a note").length, 0);
  assert.equal(parsed("write a.md # Title")[0].node.commands[0].words.length, 4);
  assert.equal(parsed("echo a # note", true)[0].node.commands[0].words.length, 2);
  assert.equal(parsed("echo a#b", true)[0].node.commands[0].words.length, 2);
});
