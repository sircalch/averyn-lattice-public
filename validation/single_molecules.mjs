// The ORCA input of every molecule of the crystals of a folder, as the window writes it for its selected atom.
// Usage: node validation/single_molecules.mjs CIF_DIR OUT.json     (then compare_single_molecules.py OUT.json)
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const [dir, out] = process.argv.slice(2).map((path) => resolve(path));
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const server = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null } });
const load = (name) => server.ssrLoadModule(`/src/core/${name}.ts`);
const { parseCif } = await load("cif");
const { orderedChoice, readDisorder } = await load("disorder");
const { keepMainAlternative } = await load("editing");
const { electronCount, writeMolecularInput } = await load("inputWriter");
const { isolated, moleculesOf } = await load("singleMolecule");
const settings = (structure) => ({ task: "energy", method: "r2SCAN-3c", basis: "", charge: 0, multiplicity: electronCount(structure, 0) % 2 ? 2 : 1, processors: 1, memoryGb: 2 });
const attempt = (structure) => { try { return { input: writeMolecularInput(structure, "orca", settings(structure)).content }; } catch (error) { return { refused: error.message }; } };
const result = [];
for (const file of readdirSync(dir).filter((name) => name.endsWith(".cif"))) {
  let s = parseCif(readFileSync(join(dir, file), "utf8"), file);
  const disorder = readDisorder(s);
  const choice = disorder && orderedChoice(s, disorder);
  if (choice) s = keepMainAlternative(s, choice.removedIds, choice.completedIds);
  const moleculeOf = moleculesOf(s);
  const index = new Map(s.sites.map((site, k) => [site.id, k]));
  const seen = new Set();
  const molecules = [];
  let endless = 0;
  for (const { id } of s.sites) {
    if (seen.has(id)) continue;
    const sites = moleculeOf(id);
    if (!sites) { endless += 1; continue; }
    for (const site of sites) seen.add(site.id);
    molecules.push({ members: sites.map((site) => index.get(site.id)), ...attempt(isolated(s, sites)) });
  }
  result.push({ file, cell: s.cell.vectors, sites: s.sites.map(({ element, position, occupancy = 1 }) => ({ element, position, occupancy })), molecules, endless, whole: attempt(s).refused ?? "" });
}
writeFileSync(out, JSON.stringify(result));
await server.close();
