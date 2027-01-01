// Spacing, angles, reflections, distances and polygons of lattice planes in every CIF of a folder.
// Usage: node validation/lattice_planes.mjs CIF_DIR OUT.json     (then compare_lattice_planes.py CIF_DIR OUT.json)
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const [dir, out] = process.argv.slice(2).map((path) => resolve(path));
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const server = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null } });
const { parseCif } = await server.ssrLoadModule("/src/core/cif.ts");
const p = await server.ssrLoadModule("/src/core/latticePlanes.ts");
// The same pseudo-random indices every time.
let seed = 20261231;
const random = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
const miller = (top) => { for (;;) { const hkl = [0, 0, 0].map(() => Math.floor(random() * (2 * top + 1)) - top); if (hkl.some(Boolean)) return hkl; } };
const files = [];
for (const file of readdirSync(dir).filter((name) => name.endsWith(".cif"))) {
  let s;
  try { s = parseCif(readFileSync(join(dir, file), "utf8"), file); } catch { continue; }
  if (!s.cell) continue;
  const cases = Array.from({ length: 20 }, (_, i) => {
    const hkl = miller(i < 14 ? 3 : 16), other = miller(4), site = s.sites[Math.floor(random() * s.sites.length)];
    const span = hkl.reduce((sum, value) => sum + Math.abs(value), 0), low = hkl.reduce((sum, value) => sum + Math.min(0, value), 0);
    const plane = i % 2 ? { hkl } : { hkl, at: low + span * random() };
    const d = p.planeSpacing(s.cell, hkl);
    return { ...plane, other, d, angle: p.planeAngle(s.cell, hkl, other), twoTheta: p.braggAngle(d, 1.54056) ?? null, site: site.position, distance: p.distanceToPlane(s.cell, plane, site.position), polygons: p.planePolygons(s.cell, plane), row: p.directionInPlane(s.cell, hkl) };
  });
  files.push({ file, vectors: s.cell.vectors, cases });
}
writeFileSync(out, JSON.stringify(files));
console.log(files.length, "crystals,", files.length * 20, "planes");
await server.close();
