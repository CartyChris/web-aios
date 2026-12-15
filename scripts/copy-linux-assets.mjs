#!/usr/bin/env node
/* Copies the unkernel kernel (unkernel.wasm, 13 MB) from node_modules into public/linux/
   before dev and build, so it is served same-origin at /linux/unkernel.wasm without a
   second copy in git. The Alpine image (public/linux/alpine.erofs) is committed. */
import { copyFileSync, mkdirSync, existsSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);
let src;
try { src = require.resolve("unkernel/unkernel.wasm"); } catch { console.error("unkernel is not installed; Linux will not be available"); process.exit(0); }
const dest = ROOT + "public/linux/unkernel.wasm";
mkdirSync(ROOT + "public/linux", { recursive: true });
if (!existsSync(dest) || statSync(dest).size !== statSync(src).size) {
  copyFileSync(src, dest);
  console.error(`copied ${src} -> public/linux/unkernel.wasm`);
}
