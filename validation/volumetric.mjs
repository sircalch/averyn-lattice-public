// Read grid files with Lattice and compute one isosurface of each.
// Usage: node validation/volumetric.mjs DIR   (DIR/cases.json comes from compare_volumetric.py generate)
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const dir = resolve(process.argv[2]);
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const server = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null } });
const { parseVolumetric } = await server.ssrLoadModule("/src/core/volumetric.ts");
const { isosurface } = await server.ssrLoadModule("/src/core/isosurface.ts");
const results = [];
for (const { file, name, isovalue, set = 0 } of JSON.parse(readFileSync(join(dir, "cases.json"), "utf8"))) {
  const start = performance.now();
  const { structure, grids } = parseVolumetric(new Uint8Array(readFileSync(join(dir, file))), name ?? file);
  const read = performance.now();
  const grid = grids[set];
  const surface = isosurface(grid, isovalue);
  const done = performance.now();
  writeFileSync(join(dir, `${file}.${set}.values.f32`), new Uint8Array(grid.values.buffer));
  writeFileSync(join(dir, `${file}.${set}.positions.f32`), new Uint8Array(surface.positions.buffer));
  writeFileSync(join(dir, `${file}.${set}.indices.u32`), new Uint8Array(surface.indices.buffer));
  results.push({ file, set, isovalue, dims: grid.dims, origin: grid.origin, steps: grid.steps, integral: grid.integral, squareIntegral: grid.squareIntegral, elements: structure.sites.map((s) => s.element), positions: structure.sites.map((s) => s.position), readMs: Math.round(read - start), surfaceMs: Math.round(done - read) });
}
writeFileSync(join(dir, "volumetric.json"), JSON.stringify(results));
console.log(results.length, "grids");
await server.close();
