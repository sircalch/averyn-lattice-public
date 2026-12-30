// Simulated powder patterns of the CIF files in a folder.
// Usage: node validation/powder.mjs CIF_DIR OUT.json
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const [dir, out] = process.argv.slice(2).map((path) => resolve(path));
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const server = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null } });
const { parseCif } = await server.ssrLoadModule("/src/core/cif.ts");
const { powderPeaks } = await server.ssrLoadModule("/src/core/powder.ts");
const settings = { wavelength: 1.54056, from: 5, to: 90, displacement: 0.5 };
const results = [];
for (const file of readdirSync(dir).filter((name) => name.endsWith(".cif")).sort()) {
  const structure = parseCif(readFileSync(join(dir, file), "utf8"), file);
  const start = performance.now();
  const peaks = powderPeaks(structure, settings);
  results.push({ file, ms: Math.round(performance.now() - start), vectors: structure.cell.vectors, sites: structure.sites.map((s) => [s.element, s.occupancy ?? 1, ...s.position]), peaks });
}
writeFileSync(out, JSON.stringify({ settings, results }));
console.log(results.length, "patterns");
await server.close();
