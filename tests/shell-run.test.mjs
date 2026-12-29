/* Terminal: expansion, redirects, the file and text commands, scripts, stopping. */
import test from "node:test";
import assert from "node:assert/strict";
import {
  runLine, newShell, matchSegment, expandGlob, parseBudget, searchHistory, COMMANDS, BUILTIN_NAMES, MAX_STEPS,
} from "../.test-build/shell-run.js";
import { planTrash } from "../.test-build/vfsops.js";

/** Files in memory, a screen that is a list, and a few commands standing in for the app's. */
function shell(files = {}, dirs = []) {
  const m = new Map(Object.entries(files));
  const folders = new Set(dirs);
  let stamp = 1_700_000_000_000;
  const screen = [], calls = [];
  const ctl = new AbortController();
  const state = newShell();
  const host = {
    entries: () => [...[...m].map(([path, c]) => ({ path, dir: false, size: c.length })), ...[...folders].map((path) => ({ path, dir: true, size: 0 }))],
    read: (p) => (m.has(p) ? m.get(p) : null),
    write: (p, c) => { m.set(p, c); },
    mkdir: (p) => { folders.add(p); },
    move: (a, b) => { if (folders.delete(a)) folders.add(b); else { m.set(b, m.get(a)); m.delete(a); } },
    copy: (a, b) => { m.set(b, m.get(a)); },
    trash: (p) => {
      const plan = planTrash([...m.keys(), ...folders], p, stamp++);
      if (!plan.ok) return plan.reason;
      for (const [a, b] of plan.pairs) host.move(a, b);
      return null;
    },
    run: async (name, argv, stdin, signal, info) => {
      calls.push({ name, argv, stdin, ...info });
      if (name === "ai") return { out: `answer to ${argv.join(" ")}\n`, err: "", code: 0 };
      if (name === "ask") return { out: "ok\n", err: "", code: 0 };
      if (name === "reset") return info.typed && argv[0] === "--yes" ? { out: "reset\n", err: "", code: 0 } : { out: "", err: "type reset --yes", code: 1 };
      if (name === "hang") return new Promise(() => {});
      return null;
    },
    print: (text, kind) => { screen.push(kind === "out" ? text : `${kind}:${text}`); },
    now: () => new Date(2026, 0, 5, 9, 7, 3).getTime(),
    sleep: (ms) => new Promise((r) => { setTimeout(r, ms); }),
  };
  return {
    m, folders, screen, calls, state, ctl, host,
    /** Run a line and give back what it put on the screen. */
    async $(line, signal = ctl.signal) { screen.length = 0; await runLine(line, state, host, signal); return screen.join("\n"); },
    live: () => [...m.keys()].filter((p) => !p.startsWith("/.trash")).sort(),
    trashed: () => [...m.keys()].filter((p) => p.startsWith("/.trash")).map((p) => m.get(p)),
  };
}

test("redirects write, append and read", async () => {
  const s = shell();
  assert.equal(await s.$("echo hi > a.txt"), "");
  await s.$("echo there >> a.txt");
  assert.equal(s.m.get("/a.txt"), "hi\nthere\n");
  assert.equal(await s.$("wc -l < a.txt"), "2");
  assert.equal(await s.$("> b.txt cat a.txt; cat b.txt"), "hi\nthere");
  assert.equal(await s.$("echo gone > /dev/null; ls -1"), "a.txt\nb.txt");
});

test("a redirect never costs a file its content", async () => {
  const s = shell({ "/a": "b\na\n", "/keep": "keep" }, ["/dir"]);
  await s.$("sort < a > a");
  assert.equal(s.m.get("/a"), "a\nb\n");
  await s.$("cat a | sort -r | write a");
  assert.equal(s.m.get("/a"), "b\na\n");
  for (const l of ["cat missing > keep", "nosuch > keep", "cat < missing > keep", "cat missing | sort > keep", "echo x >", "echo 'x > keep", "cat missing | write keep"]) {
    assert.match(await s.$(l), /err:/, l);
    assert.equal(s.m.get("/keep"), "keep", l);
  }
  assert.match(await s.$("ai hi > dir"), /is a folder/);
  assert.match(await s.$("ai hi > nowhere/x"), /no such folder/);
  assert.match(await s.$("ai hi > /.trash/x"), /trash/);
  assert.match(await s.$("echo x > k*"), /one exact file/);
  assert.equal(s.calls.filter((c) => c.name === "ai").length, 0, "nothing ran for a target that cannot be written");
});

test("write with no text saves what is piped in; with text it is as before", async () => {
  const s = shell({ "/a.md": "b\na" });
  assert.equal(await s.$("cat a.md | sort | write a.md"), "wrote /a.md");
  assert.equal(s.m.get("/a.md"), "a\nb\n");
  await s.$("write new/b.md two  words * {a,b} # x");
  assert.equal(s.m.get("/new/b.md"), "two words * {a,b} # x");
  await s.$("write empty.md");
  assert.equal(s.m.get("/empty.md"), "");
});

test("&&, || and ; follow the exit code", async () => {
  const s = shell({ "/a": "x\n" });
  assert.equal(await s.$("true && echo yes || echo no"), "yes");
  assert.equal(await s.$("false && echo yes || echo no"), "no");
  assert.equal(await s.$("false || false; echo $?"), "1");
  assert.equal(await s.$("grep x a > /dev/null && echo found"), "found");
  assert.equal(await s.$("grep -q zz a || echo none"), "none");
  assert.equal(await s.$("! false && echo ok"), "ok");
  assert.match(await s.$("nosuch; echo $?"), /err:nosuch: command not found.*\n127/);
});

test("errors go to the screen, not down the pipe", async () => {
  const s = shell({ "/a": "one\n" });
  assert.equal(await s.$("cat a missing | wc -l"), "err:cat: missing: no such file\n1");
  assert.equal(await s.$("cat missing | ai sum up"), "err:cat: missing: no such file");
  assert.equal(s.calls.length, 0);
});

test("variables: set, split, quoted, exported, unset, kept between lines", async () => {
  const s = shell({ "/my note.md": "hello\n" });
  await s.$("F='my note.md'");
  assert.equal(await s.$('cat "$F"'), "hello");
  assert.equal(await s.$("cat ${F}"), "err:cat: my: no such file\ncat: note.md: no such file");
  assert.equal(await s.$("echo '$F' \"${F}x\" $NOPE. $5"), "$F my note.mdx . $5");
  await s.$('export G="a  b"; H=$G');
  assert.equal(await s.$('echo "$H" $G'), "a  b a b");
  assert.match(await s.$("env"), /^F=my note\.md\nG=a  b\n/);
  assert.equal(await s.$("unset F; echo [$F]"), "[]");
  assert.match(await s.$("X=1 echo hi"), /on its own first/);
  assert.equal(await s.$("X=$(false); echo $?"), "1");
  await s.$("__proto__=1");
  assert.equal(await s.$("echo $__proto__ $constructor."), "1 .");
});

test("$(command): trailing newlines go, quotes keep the rest, and it cannot change the shell", async () => {
  const s = shell({ "/d/a": "", "/d/b": "" });
  assert.equal(await s.$('echo "$(ls d)"'), "a\nb");
  assert.equal(await s.$("echo $(ls d)"), "a b");
  assert.equal(await s.$('echo "x $(cd d; pwd) y"; pwd'), "x /d y\n/");
  assert.equal(await s.$("echo $(cat nope) end"), "err:cat: nope: no such file\nend");
});

test("patterns: *, ?, [..], {..}, quoted, unmatched, hidden, folders", async () => {
  const s = shell({ "/a.md": "", "/b.md": "", "/c.txt": "", "/-r": "", "/d/x.md": "", "/d/.hid": "", "/e/x.md": "", "/.trash/k~%2Fz.md": "" });
  assert.equal(await s.$("echo *.md"), "a.md b.md");
  assert.equal(await s.$("echo ?.txt [ab].md [!a].md [a-c].*"), "c.txt a.md b.md b.md a.md b.md c.txt");
  assert.equal(await s.$("echo '*.md' \"*.md\" \\*.md *.zip"), "*.md *.md *.md *.zip");
  assert.equal(await s.$("echo */x.md /d/* d/.h*"), "d/x.md e/x.md /d/x.md d/.hid");
  assert.equal(await s.$("echo {a,b}.md x{1,{2,3}}y {} {a} \"{a,b}\""), "a.md b.md x1y x2y x3y {} {a} {a,b}");
  assert.equal(await s.$("echo -[r]"), "./-r", "a file name is never read as an option");
  assert.equal(await s.$("cd d; echo ../*.txt"), "../c.txt");
  assert.equal(await s.$("echo ~ ~/d ~/{x,y} a~"), "/ /d /x /y a~");
});

test("pattern matching is exact and never slow", () => {
  assert.equal(matchSegment("a*b*c", "aXbYbZc"), true);
  assert.equal(matchSegment("a\\*", "a*"), true);
  assert.equal(matchSegment("a\\*", "ab"), false);
  assert.equal(matchSegment("[]x]", "]"), true);
  assert.equal(matchSegment("[x", "[x"), true);
  const t = performance.now();
  assert.equal(matchSegment("*a".repeat(30) + "b", "a".repeat(5000)), false);
  assert.ok(performance.now() - t < 1000);
  assert.deepEqual(expandGlob("*/", "/", [{ path: "/a", dir: false, size: 0 }, { path: "/d", dir: true, size: 0 }]), ["d/"]);
});

test("a confirmation has to be typed", async () => {
  const s = shell({ "/--yes": "", "/r.sh": "reset --yes\n" });
  for (const l of ["reset *", "reset $(echo --yes)", "X=--yes; reset $X", "echo --yes | xargs reset", "sh r.sh", "source r.sh", "echo $(reset --yes)", "reset --{yes,no}"]) {
    assert.match(await s.$(l), /type reset --yes/, l);
  }
  assert.equal(await s.$("reset --yes"), "reset");
});

test("ask gets the line as typed; ai gets its words, stdin and a redirect", async () => {
  const s = shell({ "/n.md": "note", "/why": "" });
  await s.$("ask is 5 > 3; or *?");
  assert.deepEqual(s.calls.at(-1), { name: "ask", argv: ["is 5 > 3; or *?"], stdin: null, screen: true, typed: true });
  await s.$("cat n.md | ai what is * > out.md");
  assert.deepEqual([s.calls.at(-1).argv, s.calls.at(-1).stdin, s.calls.at(-1).screen], [["what", "is", "*"], "note", false]);
  assert.equal(s.m.get("/out.md"), "answer to what is *\n");
});

test("cp and mv: files, folders, and what they replace goes to the trash", async () => {
  const s = shell({ "/a": "A", "/b": "B", "/d/x": "X", "/d/s/y": "Y" }, ["/e"]);
  assert.match(await s.$("cp a b"), /moved the old \/b to the trash/);
  assert.equal(s.m.get("/b"), "A");
  assert.deepEqual(s.trashed(), ["B"]);
  assert.equal(await s.$("cp a b e && ls -1 e"), "a\nb");
  assert.match(await s.$("cp d e"), /use cp -r/);
  await s.$("cp -r d e");
  assert.equal(s.m.get("/e/d/s/y"), "Y");
  assert.match(await s.$("cp -r d e"), /already exists/);
  assert.match(await s.$("mv d d/s"), /inside itself/);
  assert.match(await s.$("cp a a"), /the same/);
  assert.match(await s.$("mv a b nowhere"), /no such folder/);
  assert.match(await s.$("mv a nowhere/"), /no such folder/);
  assert.match(await s.$("mv d/x d/s/y e"), /^$/);
  assert.match(await s.$("ls d"), /^s\/$/, "an emptied folder stays");
  await s.$("mv d dd");
  assert.equal(await s.$("ls -1; ls dd"), "a\nb\ndd/\ne/\ns/");
  const same = shell({ "/p/x": "1", "/q/x": "2" }, ["/t"]);
  assert.match(await same.$("mv p/x q/x t"), /another file was just put/);
  assert.equal(same.m.get("/q/x"), "2");
});

test("mkdir, rmdir, touch and rm", async () => {
  const s = shell({ "/f": "x", "/n/a.md": "1", "/n/b.md": "2" });
  await s.$("mkdir new && cd new && touch t && pwd");
  assert.deepEqual([s.state.cwd, s.m.get("/new/t")], ["/new", ""]);
  await s.$("cd ..");
  assert.match(await s.$("mkdir new"), /already exists/);
  assert.match(await s.$("mkdir p/q"), /mkdir -p/);
  assert.equal(await s.$("mkdir -p p/q new && cd p/q && cd - && cd"), "/");
  assert.match(await s.$("mkdir f/x"), /is a file/);
  await s.$("touch f");
  assert.equal(s.m.get("/f"), "x");
  assert.match(await s.$("rmdir new"), /not empty/);
  assert.equal(await s.$("rmdir p/q; ls p"), "(empty)");
  assert.match(await s.$("rm n"), /use rm -r/);
  await s.$("rm n/*.md");
  assert.deepEqual(s.trashed().sort(), ["1", "2"]);
  assert.equal(await s.$("ls n"), "(empty)");
  assert.match(await s.$("rm nope f"), /moved \/f to the trash[^]*err:rm: nope/);
  assert.match(await s.$("rm -r /"), /err:/);
  assert.equal(await s.$("rm -f nope; echo $?"), "0");
  assert.match(await s.$("cd new/t"), /is a file/);
});

test("ls: sizes on screen, bare names down a pipe, an error for what is not there", async () => {
  const s = shell({ "/a b.md": "hey", "/d/x": "" });
  assert.match(await s.$("ls"), /^a b\.md +3 B\nd\/$/);
  assert.equal(await s.$("ls | cat"), "a b.md\nd/");
  assert.match(await s.$("ls nope"), /no such file or folder/);
  assert.equal(await s.$("ls -1 a* d"), "a b.md\n\nd:\nx");
  assert.match(await s.$("ls -z"), /unknown option -z/);
  assert.match(await s.$("ls --help"), /unknown option --help/);
  assert.equal(await s.$("sort -k2 'a b.md'"), "err:sort: unknown option -k2");
  assert.equal(await s.$("rm"), "err:usage: rm [-r] <file ...>");
});

test("grep over several files and folders", async () => {
  const s = shell({ "/n/a.md": "todo one\nx\n", "/n/s/b.md": "TODO two\n", "/.trash/k~%2Fq": "todo old" });
  assert.equal(await s.$("grep -rin todo"), "n/a.md:1:todo one\nn/s/b.md:1:TODO two");
  assert.equal(await s.$("grep -c todo n/a.md n/s/b.md"), "n/a.md:1\nn/s/b.md:0");
  assert.equal(await s.$("grep -rl two n"), "n/s/b.md");
  assert.equal(await s.$("cat n/a.md | grep -v todo"), "x");
  assert.equal(await s.$("grep -n x n/a.md"), "2:x");
  assert.match(await s.$("grep -iZ x n/a.md"), /unknown option -Z/);
});

test("text commands", async () => {
  const s = shell({ "/c.csv": "a,b,c\n1,2,3\nplain\n", "/l": "b\nb\na\nb\n", "/o": "1\n2\n3\n", "/p": "1\nx\n3\n" });
  const $ = (l) => s.$(l);
  assert.equal(await $("cut -d, -f1,3 c.csv"), "a,c\n1,3\nplain");
  assert.equal(await $("cut -c 2- l; cut -d , -f 2 -s c.csv"), "\n\n\n\nb\n2");
  assert.equal(await $("uniq -c l"), "   2 b\n   1 a\n   1 b");
  assert.equal(await $("sort l | uniq -d"), "b");
  assert.equal(await $("echo Hello | tr a-z A-Z"), "HELLO");
  assert.equal(await $("echo 'a  b' | tr -s ' '; echo a1b2 | tr -d '[:digit:]'"), "a b\nab");
  assert.equal(await $("head -n1 o; tail -1 o; tail -n +2 o"), "1\n3\n2\n3");
  assert.equal(await $("wc -l o p"), "3  o\n3  p\n6  total");
  assert.equal(await $("echo a b | wc"), "1 lines  2 words  4 chars");
  assert.equal(await $("diff o p"), "--- o\n+++ p\n@@ -1,3 +1,3 @@\n 1\n-2\n+x\n 3");
  assert.equal(await $("diff o o; echo $?; diff o p > /dev/null; echo $?"), "0\n1");
  assert.equal(await $("seq 3; seq 2 -1 1; seq 0 0.1 0.3 | tail -1; seq 5 1"), "1\n2\n3\n2\n1\n0.3");
  assert.match(await $("seq 1 1e12"), /too many numbers/);
  assert.equal(await $("basename /a/b.md .md; dirname /a/b.md; dirname x; dirname /x"), "b\n/a\n.\n/");
  assert.equal(await $("printf '%s=%03d\\n' a 5 b 12"), "a=005\nb=012");
  assert.equal(await $("printf '%.2f %5s|%-3s|%%' 3.14159 ab c"), "3.14    ab|c  |%");
  assert.equal(await $("echo -n a; echo -e 'x\\ty'; echo \"a\\nb\""), "a\nx\ty\na\\nb");
  assert.equal(await $("date '+%Y-%m-%d %H:%M'"), "2026-01-05 09:07");
  assert.equal(await $("echo x | tee t1 t2 | wc -c; echo y | tee -a t1; cat t1"), "2\ny\nx\ny");
  assert.equal(await $("which ls nope"), "ls: built into this shell\nerr:which: nope: not found");
});

test("xargs", async () => {
  const s = shell({ "/a": "", "/b": "", "/my file": "" });
  assert.equal(await s.$("echo a b c | xargs -n 2 echo +"), "+ a b\n+ c");
  assert.equal(await s.$("ls | xargs -I {} echo '<{}>'"), "<a>\n<b>\n<my file>");
  assert.equal(await s.$("cat /dev/null | xargs echo never"), "");
  await s.$("echo a b | xargs rm");
  assert.deepEqual(s.live(), ["/my file"]);
});

test("test and [", async () => {
  const s = shell({ "/f": "x", "/d/e": "" });
  const ok = async (l) => (await s.$(`${l} && echo y || echo n`));
  for (const l of ["[ -f f ]", "[ -d d ]", "[ ! -e no ]", "[ a = a ]", "[ 2 -lt 10 ]", "test -n x", '[ -z "" ]', "[ -s f ]"]) assert.equal(await ok(l), "y", l);
  for (const l of ["[ -f d ]", "[ a = b ]", "[ -s d/e ]", "[ ]", "[ 3 -gt 10 ]"]) assert.equal(await ok(l), "n", l);
  assert.match(await ok("[ a = a"), /missing \]/);
  assert.match(await ok("[ x -eq 1 ]"), /not a whole number/);
});

test("scripts: if, for, comments; sh keeps to itself, source does not", async () => {
  const s = shell({
    "/s.sh": "#!/bin/sh\n# a note\nX=in\nfor f in *.md; do\n  if [ $f = a.md ]; then\n    echo first $f # trailing\n  elif grep -q hi $f; then echo hi in $f\n  else\n    echo other $f\n  fi\ndone\n",
    "/a.md": "", "/b.md": "hi", "/c.md": "", "/bad.sh": "echo ran\nif true; then echo x\n",
  });
  assert.equal(await s.$("sh s.sh"), "first a.md\nhi in b.md\nother c.md");
  assert.equal(await s.$("echo [$X]"), "[]");
  assert.equal(await s.$("source s.sh > log; echo $X; wc -l log"), "in\n3");
  assert.equal(await s.$("sh s.sh | tail -1"), "other c.md");
  assert.equal(await s.$("sh bad.sh"), "err:sh: bad.sh: line 2: missing fi after if");
  assert.equal(await s.$("for x in a 'b c' ; do echo $x; done"), "a\nb c");
});

test("a runaway line stops at the cap, however it nests", async () => {
  const s = shell({ "/loop.sh": "sh loop.sh\n", "/n.sh": "for i in $(seq 200); do for j in $(seq 200); do true; done; done\necho after\n" });
  assert.match(await s.$("sh n.sh"), /^err:Stopped after 10,000 commands\.$/);
  assert.match(await s.$("seq 20000 | xargs -n1 true"), /Stopped after/);
  assert.match(await s.$("sh loop.sh"), /too deeply/);
  assert.match(await s.$("X=xxxxxxxxxx; for i in $(seq 100); do X=$X$X; done"), /too large/);
  assert.equal(MAX_STEPS, 10_000);
});

test("Ctrl+C stops a command that is waiting, and everything after it", async () => {
  for (const l of ["sleep 1; echo after", "hang && echo after", "hang | wc -l", "for i in $(seq 9000); do echo $i > /dev/null; done; echo after"]) {
    const s = shell();
    const c = new AbortController();
    setTimeout(() => c.abort(), 15);
    assert.equal(await s.$(l, c.signal), "sys:^C", l);
    assert.equal(s.state.status, 130);
  }
});

test("help, Tab and which know every command that exists", async () => {
  for (const b of BUILTIN_NAMES) assert.ok(COMMANDS.includes(b), `${b} is missing from help`);
  assert.equal(new Set(COMMANDS).size, COMMANDS.length);
  const s = shell();
  const text = await s.$("help");
  for (const c of COMMANDS) assert.ok(text.split("\n").some((l) => l.startsWith(`  ${c}`)), c);
  assert.match(await s.$("help cp"), /^cp \[-r\]/);
  assert.match(await s.$("constructor"), /command not found/);
});

test("budget takes dollars and nothing else", () => {
  assert.deepEqual(["5", "$5", "2.50", "$.5", "0"].map(parseBudget), [5, 5, 2.5, 0.5, 0]);
  for (const bad of ["", "$", "five", "NaN", "Infinity", "-1", "5 dollars", "1e9", "5,000"]) assert.equal(parseBudget(bad), null, bad);
});

test("history search walks from newest to oldest", () => {
  const h = ["ls /notes", "cat a.md", "ls /code"];
  assert.equal(searchHistory(h, "LS"), 0);
  assert.equal(searchHistory(h, "ls", 1), 2);
  assert.equal(searchHistory(h, "zzz"), -1);
  assert.equal(searchHistory(h, ""), -1);
});
