// Displacement tensors, principal axes and whole molecules calculated by Lattice for every CIF and PDB of a folder.
// Usage: node validation/displacements.mjs DIR OUT.json     (then compare_displacements.py OUT.json DIR)
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const [dir, out] = process.argv.slice(2).map((path) => resolve(path));
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const server = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null } });
const load = (name) => server.ssrLoadModule(`/src/core/${name}.ts`);
const { parseCif } = await load("cif");
const { parsePdb } = await load("pdb");
const { principalAxes, probabilityScale, readDisplacements } = await load("displacements");
const { wholeMolecules } = await load("molecules");
const { bondsByDistance } = await load("bonds");
const { withoutMetalContacts } = await load("polyhedra");
const files = [];
for (const file of readdirSync(dir).filter((name) => /\.(cif|pdb)$/.test(name))) {
  const text = readFileSync(join(dir, file), "utf8");
  let s;
  try { s = file.endsWith(".pdb") ? parsePdb(text, file) : parseCif(text, file); } catch { continue; }
  const found = readDisplacements(s);
  const item = { file, sites: s.sites.map((site) => ({ id: site.id, label: site.label, element: site.element, position: site.position, fractional: site.fractional })), cell: s.cell?.vectors };
  if (found) item.displacements = [...found].map(([id, { tensor, isotropic }]) => ({ id, tensor, isotropic, principal: principalAxes(tensor) }));
  if (s.cell && s.sites.length <= 2000) {
    const bonds = withoutMetalContacts(bondsByDistance(s.sites, s.cell, s.pbc));
    const whole = wholeMolecules(s, bonds);
    const index = new Map(s.sites.map((site, i) => [site.id, i]));
    item.molecules = { positions: whole.sites.map((site) => site.position), of: s.sites.map((site) => whole.moleculeOf.get(site.id)), endless: [...whole.endless], bonds: bonds.map(([a, b, shift]) => [index.get(a.id), index.get(b.id), shift ?? [0, 0, 0]]) };
  }
  files.push(item);
}
writeFileSync(out, JSON.stringify({ scales: Array.from({ length: 99 }, (_, i) => probabilityScale((i + 1) / 100)), files }));
await server.close();
