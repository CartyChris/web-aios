/* A write does not throw when storage is full, so whatever says "saved" has to ask.
 * Reproduced on a production build, 2026-12-24: Restore from backup said it succeeded, reloaded,
 * and the restored files were gone. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("restore checks that the files and settings were stored before it reloads", () => {
  const src = read("src/apps/Settings.tsx");
  const from = src.indexOf("const prof = r.settings ? s.importProfile");
  const check = src.indexOf("flushStorage().some(", from), reload = src.indexOf("location.reload()", from);
  assert.ok(from > 0 && check > from && check < reload, "the check sits between the import and the reload");
  assert.match(src.slice(check, reload), /Backup not saved[\s\S]*return;/);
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
