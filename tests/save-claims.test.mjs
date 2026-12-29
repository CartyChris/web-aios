/* A write does not throw when storage is full, so whatever says "saved" has to ask.
 * Reproduced on a production build, 2026-12-24: Restore from backup said it succeeded, reloaded,
 * and the restored files were gone. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("restore checks that the files and settings were stored before it reloads", () => {
  // Since the second backup format the restore is in kernel/backup.ts, and the page is reloaded by hand.
  const src = read("src/kernel/backup.ts"), panel = read("src/apps/_backup.tsx");
  const from = src.indexOf("export async function restoreBackup");
  const check = src.indexOf("if (flushStorage().length) return no(", from), write = src.indexOf("await replace(db, stores, rows)", from);
  assert.ok(from > 0 && check > from && check < write, "what is only on screen is saved before anything is replaced");
  assert.match(src.slice(write), /return \{ ok: true[\s\S]*catch \{\s*return no\("There is not enough space/);
  // writeAll throws when a value does not fit and puts the rest back: tests/backup-v2.test.mjs.
  assert.match(src, /before = writeAll\(local, stores\)/);
  assert.match(panel, /result\.ok \? "Backup restored" : "Not restored"/);
});

test("Files import and the agent write tools report a failed save", () => {
  for (const [file, claims] of [["src/apps/Files.tsx", 2], ["src/shell/AiosChat.tsx", 3], ["src/lib/dsh/runtime.ts", 1], ["src/lib/harness-runtime.ts", 1]]) {
    const n = read(file).split("vfsSaved()").length - 1;
    assert.ok(n >= claims, `${file}: ${n} of ${claims} claims check vfsSaved()`);
  }
});

test("no notice claims a file was saved without checking", () => {
  for (const file of ["AIStudio", "Atlas", "Browser", "Chat", "DeepWork", "Forge3D", "Intel", "Labs", "Loop", "OpenData", "Profiler", "Swarm", "WidgetBuilder"].map((a) => `src/apps/${a}.tsx`).concat("src/lib/s1-os.ts")) {
    assert.match(read(file), /notifySaved\(/, file);
    assert.doesNotMatch(read(file), /bus\.emit\("notify", \{ title: (["`][^"`]*[Ss]aved|"Harness Router finished")/, file);
  }
});
