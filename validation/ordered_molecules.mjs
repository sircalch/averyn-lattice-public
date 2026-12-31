// ORCA inputs for one molecule of each crystal ordered by its main position.
// Usage: node validation/ordered_molecules.mjs CIF_DIR OUTDIR [FILE.cif:SITE_LABEL ...]     (without files, lists the molecules)
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const [dir, out] = process.argv.slice(2, 4).map((path) => resolve(path));
const chosen = new Map(process.argv.slice(4).map((item) => item.split(":")));
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const server = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null } });
const load = (name) => server.ssrLoadModule(`/src/core/${name}.ts`);
const { parseCif } = await load("cif");
const { orderedChoice, possibleBonds, readDisorder } = await load("disorder");
const { keepMainAlternative } = await load("editing");
const { electronCount, writeMolecularInput } = await load("inputWriter");
const { wholeMolecules } = await load("molecules");
for (const file of chosen.size ? chosen.keys() : readdirSync(dir).filter((name) => name.endsWith(".cif"))) {
  const s = parseCif(readFileSync(join(dir, file), "utf8"), file);
  const disorder = readDisorder(s);
  const choice = disorder && orderedChoice(s, disorder);
  if (!choice || choice.undeclared) continue;
  const ordered = keepMainAlternative(s, choice.removedIds, choice.completedIds);
  const whole = wholeMolecules(ordered, possibleBonds(ordered, undefined));
  const completed = new Set(choice.completedIds);
  const seen = new Set();
  for (let molecule = 0; molecule < whole.count; molecule += 1) {
    if (whole.endless.has(molecule)) continue;
    const sites = whole.sites.filter((site) => whole.moleculeOf.get(site.id) === molecule);
    const counts = {};
    for (const { element } of sites) counts[element] = (counts[element] ?? 0) + 1;
    const formula = Object.entries(counts).sort().map(([element, count]) => element + (count > 1 ? count : "")).join(" ");
    const isolated = { ...ordered, name: file, sites, cell: undefined, pbc: [false, false, false] };
    if (!chosen.size) {
      if (!seen.has(formula)) console.log(file, formula, `· ${sites.length} atoms, ${electronCount(isolated, 0)} electrons, ${sites.filter((site) => completed.has(site.id)).length} from alternatives · ${sites[0].label}`);
      seen.add(formula);
    } else if (sites.some((site) => site.label === chosen.get(file))) {
      const folder = join(out, file.replace(".cif", ""));
      mkdirSync(folder, { recursive: true });
      const input = writeMolecularInput(isolated, "orca", { task: "optimize", method: "r2SCAN-3c", basis: "", charge: 0, multiplicity: 1, processors: 4, memoryGb: 6 });
      writeFileSync(join(folder, "mol.inp"), input.content);
      writeFileSync(join(folder, "atoms.json"), JSON.stringify(sites.map(({ id, label, element, position }) => ({ label, element, position, alternative: completed.has(id) }))));
      console.log(file, formula, "written");
    }
  }
}
await server.close();
