// Voids (volume, regions, largest and passing spheres) of every CIF of a folder.
// Usage: node validation/voids.mjs CIF_DIR OUT.json [part/parts]     (then compare_voids.py OUT.json ...)
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const [dir, out] = process.argv.slice(2, 4).map((path) => resolve(path));
const [part, parts] = (process.argv[4] ?? "1/1").split("/").map(Number);
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const server = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, ws: false, watch: null } });
const { parseCif } = await server.ssrLoadModule("/src/core/cif.ts");
const { findVoids } = await server.ssrLoadModule("/src/core/voids.ts");
const results = [];
for (const [n, file] of readdirSync(dir).filter((name) => name.endsWith(".cif")).entries()) {
  if (n % parts !== part - 1) continue;
  let s;
  try { s = parseCif(readFileSync(join(dir, file), "utf8"), file); } catch { continue; }
  if (!s.cell) continue;
  const start = performance.now();
  const found = findVoids(s, 1.2);
  results.push({ file, seconds: (performance.now() - start) / 1000, points: found.grid.values.length, vectors: s.cell.vectors, elements: s.sites.map((site) => site.element), positions: s.sites.map((site) => site.position), ...found, grid: undefined });
}
writeFileSync(out, JSON.stringify(results));
const slowest = results.reduce((a, b) => a.seconds > b.seconds ? a : b);
console.log(results.length, "crystals; slowest", slowest.file, slowest.seconds.toFixed(1), "s,", slowest.positions.length, "atoms,", slowest.points, "points;", results.filter((r) => r.regions.length).length, "with voids");
await server.close();
