#!/usr/bin/env node
/* Runs the browser checks in e2e/ against a production build.

   Usage:  npm run build && npm run e2e            every file
           npm run e2e -- e2e/apps.e2e.mjs         one file

   It starts `next start` on its own port and the scripted model stub beside it, and stops both
   afterwards. Set E2E_URL to test a server that is already running. */
import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const port = process.env.E2E_PORT ?? "3190", stubPort = process.env.E2E_STUB_PORT ?? "3199";
const picked = process.argv.slice(2);
const files = picked.length ? picked : readdirSync(ROOT + "e2e").filter((f) => f.endsWith(".e2e.mjs")).map((f) => `e2e/${f}`);
const kids = [];
const start = (cmd, args) => { const k = spawn(cmd, args, { cwd: ROOT, stdio: ["ignore", "ignore", "inherit"] }); kids.push(k); return k; };
const stop = () => { for (const k of kids) k.kill("SIGTERM"); };
const answers = async (url) => { try { return (await fetch(url)).ok; } catch { return false; } };

const url = process.env.E2E_URL ?? `http://localhost:${port}/`;
if (!process.env.E2E_URL) {
  if (await answers(url)) { console.error(`Something already answers on port ${port}. Stop it, or set E2E_URL to use it.`); process.exit(1); }
  start(process.execPath, [ROOT + "node_modules/next/dist/bin/next", "start", "-p", port]);
}
for (let i = 0; !(await answers(url)); i++) {
  if (i > 120) { console.error("The server never answered."); stop(); process.exit(1); }
  await new Promise((r) => setTimeout(r, 500));
}
// Two files at once: each has its own browser and profile, so they share nothing but the server.
const run = spawn(process.execPath, ["--test", "--test-concurrency=2", "--test-reporter=spec", ...files], {
  cwd: ROOT, stdio: "inherit", env: { ...process.env, E2E_URL: url, E2E_STUB_PORT: stubPort },
});
run.on("exit", (code) => { stop(); process.exit(code ?? 1); });
