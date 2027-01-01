import fs from "node:fs";
console.log(fs.readFileSync(new URL("./jobs.json", import.meta.url), "utf8").replace(/\s*\n\s*/g, ""));
