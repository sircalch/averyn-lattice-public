// Neighbours, dihedrals and shape indices calculated by Lattice for every CIF of a folder.
// Usage: node validation/geometry.mjs CIF_DIR OUT.json     (then compare_geometry.py OUT.json)
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const [dir, out] = process.argv.slice(2).map((path) => resolve(path));
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const server = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null } });
const load = (name) => server.ssrLoadModule(`/src/core/${name}.ts`);
const { parseCif } = await load("cif");
const { distancesCsv, neighbourFinder, neighbourAngles, coordinationShape } = await load("coordination");
const { dihedralDegrees, minimumImageDihedralDegrees } = await load("measurements");
let seed = 7;
const random = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
const result = [];
for (const file of readdirSync(dir).filter((name) => name.endsWith(".cif"))) {
  const s = parseCif(readFileSync(join(dir, file), "utf8"), file);
  if (!s.cell) continue;
  const n = s.sites.length;
  // Every atom in small cells, 40 atoms spread over the large ones.
  const centres = n <= 40 ? s.sites.map((_, i) => i) : Array.from({ length: 40 }, (_, i) => Math.floor(i * n / 40));
  const shells = {};
  for (const [name, reach] of [["automatic", undefined], ["3.5", 3.5]]) {
    const find = neighbourFinder(s, reach);
    shells[name] = centres.map((i) => {
      const around = find(i), angles = neighbourAngles(s.sites[i], around);
      return { neighbours: around.map((item) => [item.index, ...item.cell, item.distance]), angles: angles.length <= 400 ? angles.map((item) => item.degrees) : null, shape: coordinationShape(around, angles) };
    });
  }
  const dihedrals = [];
  for (let k = 0; k < 200 && n >= 4 && dihedrals.length < 20; k += 1) {
    const four = Array.from({ length: 4 }, () => random(n));
    if (new Set(four).size < 4) continue;
    const points = four.map((i) => s.sites[i].position);
    try { dihedrals.push([...four, dihedralDegrees(...points), minimumImageDihedralDegrees(...points, s.cell, s.pbc)]); } catch { /* atoms on a line */ }
  }
  result.push({ file, elements: s.sites.map((a) => a.element), positions: s.sites.map((a) => a.position), distances: distancesCsv(s, s.sites.map((_, i) => i), 3.2), cell: s.cell.vectors, pbc: s.pbc, centres, shells, dihedrals });
}
writeFileSync(out, JSON.stringify(result));
await server.close();
