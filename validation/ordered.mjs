// Ordered structures made from the disordered crystals of a folder, and whether they can be calculated.
// Usage: node validation/ordered.mjs CIF_DIR OUT.json     (then compare_ordered.py OUT.json CIF_DIR)
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const [dir, out] = process.argv.slice(2).map((path) => resolve(path));
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const server = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null } });
const load = (name) => server.ssrLoadModule(`/src/core/${name}.ts`);
const { parseCif } = await load("cif");
const { orderedChoice, readDisorder } = await load("disorder");
const { applyStructureOperation, keepMainAlternative } = await load("editing");
const { writePeriodicInput } = await load("inputWriter");
const { parseProject, serializeProject } = await load("project");
const { writeCif } = await load("cifWriter");
const attempt = (work) => { try { work(); return ""; } catch (error) { return error.message; } };
const result = [];
for (const file of readdirSync(dir).filter((name) => name.endsWith(".cif"))) {
  const s = parseCif(readFileSync(join(dir, file), "utf8"), file);
  if (!s.sites.some((site) => (site.occupancy ?? 1) < 1 - 1e-6)) continue;
  const disorder = readDisorder(s);
  const choice = disorder && orderedChoice(s, disorder);
  if (!choice) { result.push({ file, declared: false }); continue; }
  const ordered = keepMainAlternative(s, choice.removedIds, choice.completedIds);
  const undone = applyStructureOperation(ordered, ordered.operations[0], "reverse");
  const plain = (sites) => sites.map(({ label, element, position, fractional, occupancy = 1 }) => ({ label, element, position, fractional, occupancy }));
  result.push({
    file, declared: true, ...choice,
    undone: isDeepStrictEqual(undone.sites, s.sites),
    reopened: isDeepStrictEqual(parseProject(serializeProject(ordered)).sites, ordered.sites),
    before: plain(s.sites), after: plain(ordered.sites), cell: ordered.cell.vectors,
    refused: attempt(() => writePeriodicInput(ordered, "vasp", { task: "energy", cutoff: 520, spacing: 0.5, metal: false, spin: false })),
    cif: writeCif(ordered),
  });
}
writeFileSync(out, JSON.stringify(result));
await server.close();
