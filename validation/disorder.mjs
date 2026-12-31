// Bonds of the disordered crystals of a folder, with and without the declared alternatives, and the atoms of the main one.
// Usage: node validation/disorder.mjs CIF_DIR OUT.json     (then compare_disorder.py OUT.json CIF_DIR)
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const [dir, out] = process.argv.slice(2).map((path) => resolve(path));
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const server = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null } });
const load = (name) => server.ssrLoadModule(`/src/core/${name}.ts`);
const { parseCif } = await load("cif");
const { bondsByDistance } = await load("bonds");
const { mainAlternative, possibleBonds, readDisorder } = await load("disorder");
const result = [];
for (const file of readdirSync(dir).filter((name) => name.endsWith(".cif"))) {
  const s = parseCif(readFileSync(join(dir, file), "utf8"), file);
  const disorder = readDisorder(s);
  if (!disorder && !s.sites.some((site) => (site.occupancy ?? 1) < 0.999)) continue;
  const place = new Map(s.sites.map((site, index) => [site.id, index]));
  const list = (bonds) => bonds.map(([a, b, shift]) => [place.get(a.id), place.get(b.id), shift ?? [0, 0, 0]]);
  const started = performance.now();
  const main = disorder && [...mainAlternative(s, disorder)].map((id) => place.get(id));
  result.push({
    file, cell: s.cell.vectors, milliseconds: performance.now() - started,
    sites: s.sites.map((site) => ({ row: Number(site.id.split(":")[0]), label: site.label.split("@")[0], element: site.element, occupancy: site.occupancy ?? 1, position: site.position, part: disorder?.get(site.id) })),
    before: list(bondsByDistance(s.sites, s.cell, s.pbc)), after: list(possibleBonds(s, disorder)), main,
  });
}
writeFileSync(out, JSON.stringify(result));
await server.close();
