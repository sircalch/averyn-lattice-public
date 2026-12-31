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
const { orderedChoice, readDisorder } = await load("disorder");
const { keepMainAlternative } = await load("editing");
const { electronCount, writeMolecularInput } = await load("inputWriter");
const { compositionText, isolated, moleculesOf } = await load("singleMolecule");
for (const file of chosen.size ? chosen.keys() : readdirSync(dir).filter((name) => name.endsWith(".cif"))) {
  const s = parseCif(readFileSync(join(dir, file), "utf8"), file);
  const disorder = readDisorder(s);
  const choice = disorder && orderedChoice(s, disorder);
  if (!choice || choice.undeclared) continue;
  const ordered = keepMainAlternative(s, choice.removedIds, choice.completedIds);
  const moleculeOf = moleculesOf(ordered);
  const completed = new Set(choice.completedIds);
  const done = new Set();
  const seen = new Set();
  for (const { id } of ordered.sites) {
    const sites = done.has(id) ? undefined : moleculeOf(id);
    if (!sites) continue;
    for (const site of sites) done.add(site.id);
    const formula = compositionText(sites);
    const alone = isolated(ordered, sites);
    if (!chosen.size) {
      if (!seen.has(formula)) console.log(file, formula, `· ${sites.length} atoms, ${electronCount(alone, 0)} electrons, ${sites.filter((site) => completed.has(site.id)).length} from alternatives · ${sites[0].label}`);
      seen.add(formula);
    } else if (sites.some((site) => site.label === chosen.get(file))) {
      const folder = join(out, file.replace(".cif", ""));
      mkdirSync(folder, { recursive: true });
      const input = writeMolecularInput(alone, "orca", { task: "optimize", method: "r2SCAN-3c", basis: "", charge: 0, multiplicity: 1, processors: 4, memoryGb: 6 });
      writeFileSync(join(folder, "mol.inp"), input.content);
      writeFileSync(join(folder, "atoms.json"), JSON.stringify(sites.map(({ id, label, element, position }) => ({ label, element, position, alternative: completed.has(id) }))));
      console.log(file, formula, "written");
    }
  }
}
await server.close();
