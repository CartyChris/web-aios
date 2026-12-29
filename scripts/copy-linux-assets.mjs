#!/usr/bin/env node
/* Copies the unkernel kernel (unkernel.wasm, 13 MB) from node_modules into public/linux/
   before dev and build, so it is served same-origin at /linux/unkernel.wasm without a
   second copy in git. The Alpine image (public/linux/alpine.erofs) is committed. */
import { copyFileSync, mkdirSync, existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);
let src;
try { src = require.resolve("unkernel/unkernel.wasm"); } catch { console.error("unkernel is not installed; Linux will not be available"); process.exit(0); }
const dest = ROOT + "public/linux/unkernel.wasm";
mkdirSync(ROOT + "public/linux", { recursive: true });
// By content: an upgrade can keep the size, wasm and all.
const stale = (from, to) => !existsSync(to) || !readFileSync(to).equals(readFileSync(from));
if (stale(src, dest)) {
  copyFileSync(src, dest);
  console.error(`copied ${src} -> public/linux/unkernel.wasm`);
}

/* The llama.cpp WebAssembly engine behind "Your own model file (GGUF)": the main build and
   the "compat" build iPhone Safari needs. Served from /wllama/, fetched only when a GGUF model
   is imported or used. Not in git (the files are 11 and 18 MB). */
for (const [pkg, from, to] of [
  ["@wllama/wllama", "esm/wasm/wllama.wasm", "public/wllama/main/wllama.wasm"],
  ["@wllama/wllama-compat", "wasm/wllama.wasm", "public/wllama/compat/wllama.wasm"],
]) {
  const file = ROOT + "node_modules/" + pkg + "/" + from;
  if (!existsSync(file)) { console.error(`${pkg} is not installed; GGUF models will not be available`); continue; }
  mkdirSync(ROOT + to.replace(/\/[^/]+$/, ""), { recursive: true });
  if (stale(file, ROOT + to)) { copyFileSync(file, ROOT + to); console.error(`copied ${pkg} -> ${to}`); }
}
