// Least-squares planes through groups of neighbouring atoms in every CIF of a folder.
// Usage: node validation/mean_planes.mjs CIF_DIR OUT.json     (then compare_mean_planes.py CIF_DIR OUT.json)
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const [dir, out] = process.argv.slice(2, 4).map((path) => resolve(path));
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const server = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, ws: false, watch: null } });
const load = (path) => server.ssrLoadModule(path);
const { parseCif } = await load("/src/core/cif.ts");
const { flatRings } = await load("/src/core/rings.ts");
const { readUncertainties } = await load("/src/core/uncertainties.ts");
const { listedAtoms } = await load("/src/core/listedCrystal.ts");
const m = await load("/src/core/meanPlanes.ts");
const results = [];
let seed = 20270101;
const random = (n) => { seed = (seed * 48271) % 2147483647; return Math.floor(seed / 2147483647 * n); };
for (const file of readdirSync(dir).filter((name) => name.endsWith(".cif"))) {
  let s;
  try { s = parseCif(readFileSync(join(dir, file), "utf8"), file); } catch { continue; }
  if (!s.cell) continue;
  const rings = flatRings(s), listed = listedAtoms(s), uncertainty = readUncertainties(s);
  const groups = [];
  for (let n = 0; n < 4 && rings.length; n += 1) groups.push(rings[random(rings.length)].sites.map((site) => site.id));
  for (let n = 0; n < 4; n += 1) groups.push([...new Set(Array.from({ length: 3 + random(8) }, () => s.sites[random(s.sites.length)].id))]);
  const planes = groups.flatMap((ids) => m.meanPlane(s, ids) ?? []);
  const label = (site) => ({ label: site.label.replace(/@\d+$/, ""), rotation: listed?.sites.get(site.id)?.rotation ?? null });
  results.push({ file, vectors: s.cell.vectors, planes: planes.map((plane, n) => ({
    atoms: plane.sites.map(label), listed: plane.sites.map((site) => site.position), points: plane.points.map((point) => point.position), rms: plane.rms,
    deviations: m.deviationTexts(plane, uncertainty), exact: plane.deviations, angle: m.planesAngleText(planes[0], plane, uncertainty), first: n === 0,
  })) });
}
writeFileSync(out, JSON.stringify(results));
console.log(results.length, "crystals,", results.reduce((sum, r) => sum + r.planes.length, 0), "planes");
await server.close();
