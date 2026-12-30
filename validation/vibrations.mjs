// Vibrations read from ORCA outputs that have their .hess file next to them.
// Usage: node validation/vibrations.mjs OUT.json FILE.out...
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const [out, ...files] = process.argv.slice(2).map((path) => resolve(path));
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const server = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null } });
const { parseVibrations, vibrationsFit } = await server.ssrLoadModule("/src/core/vibrations.ts");
const { parseQcOutput } = await server.ssrLoadModule("/src/core/qcOutput.ts");
const results = [];
for (const file of files) {
  const hess = file.replace(/\.out$/, ".hess");
  if (!existsSync(hess)) continue;
  const text = readFileSync(file, "utf8");
  const vibrations = parseVibrations(text);
  results.push({ hess, fits: vibrations ? vibrationsFit(vibrations, parseQcOutput(text, "x.out").sites) : null, vibrations });
}
writeFileSync(out, JSON.stringify(results));
console.log(results.length, "outputs");
await server.close();
