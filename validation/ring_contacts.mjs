// Flat rings, stacked rings and X–H···π contacts found by Lattice in every CIF of a folder.
// Usage: node validation/ring_contacts.mjs CIF_DIR OUT.json     (then compare_ring_contacts.py CIF_DIR OUT.json)
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const [dir, out] = process.argv.slice(2).map((path) => resolve(path));
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const server = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null } });
const load = (name) => server.ssrLoadModule(`/src/core/${name}.ts`);
const { parseCif } = await load("cif");
const { readDisorder } = await load("disorder");
const { readUncertainties } = await load("uncertainties");
const { ringContacts, ringTable, offsetOf } = await load("rings");
const files = [];
let slowest = 0;
for (const file of readdirSync(dir).filter((name) => name.endsWith(".cif"))) {
  let s;
  try { s = parseCif(readFileSync(join(dir, file), "utf8"), file); } catch { continue; }
  const started = performance.now();
  const contacts = ringContacts(s);
  const { rings, stacked, hydrogens, independent } = ringTable(s, contacts);
  slowest = Math.max(slowest, performance.now() - started);
  const atoms = (ring) => ring.sites.map((site) => site.id);
  files.push({
    file, independent, disordered: Boolean(readDisorder(s)) || s.sites.some((site) => (site.occupancy ?? 1) < 0.999), uncertain: Boolean(readUncertainties(s)),
    vectors: s.cell.vectors, sites: s.sites.map((site) => [site.id, site.element, ...site.position]),
    rings: contacts.rings.map(atoms), named: rings.map(({ name, atoms: labels, ring }) => ({ name, labels, points: ring.points })),
    all: {
      stacked: contacts.stacked.map((item) => [atoms(item.first), atoms(item.second), item.distance, item.degrees, ...item.separations, ...item.separations.map((value) => offsetOf(item.distance, value))]),
      hydrogens: contacts.hydrogens.map((item) => [item.hydrogen.id, atoms(item.ring), item.distance, item.separation, item.degrees]),
    },
    stacked: stacked.map((row) => ({ names: row.names, symmetry: row.symmetry, distance: row.distance, first: row.first.points, second: row.second.points })),
    hydrogens: hydrogens.map((row) => ({ labels: row.labels, symmetry: row.symmetry, distance: row.distance })),
  });
}
writeFileSync(out, JSON.stringify(files));
const total = (pick) => files.reduce((sum, item) => sum + pick(item), 0);
console.log(files.length, "crystals;", total((f) => f.rings.length), "rings;", total((f) => f.all.stacked.length), "stacked pairs and", total((f) => f.all.hydrogens.length), "X–H···π per cell;", total((f) => f.stacked.length), "and", total((f) => f.hydrogens.length), "independent; slowest", slowest.toFixed(0), "ms");
await server.close();
