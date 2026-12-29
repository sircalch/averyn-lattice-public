// Two worked examples run through Lattice's own functions. Usage: node validation/examples.mjs OUTDIR [ORCA_OR_GAUSSIAN_OUTPUT]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const out = resolve(process.argv[2]); mkdirSync(out, { recursive: true });
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const server = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null } });
const load = (name) => server.ssrLoadModule(`/src/core/${name}.ts`);
const [{ parseCif }, editing, { writePoscar }, { bondsByDistance }, measure, { parseQcOutput }] = await Promise.all(["cif", "editing", "poscarWriter", "bonds", "measurements", "qcOutput"].map(load));

const halite = parseCif(readFileSync(join(root, "fixtures", "cod-9008678.cif"), "utf8"), "cod-9008678.cif");
const supercell = editing.makeSupercell(halite, [2, 2, 2]);
const slab = editing.makeSlab(halite, [1, 0, 0], 2, 7.5);
const poscar = writePoscar(slab);
writeFileSync(join(out, "slab.POSCAR"), typeof poscar === "string" ? poscar : poscar.text ?? poscar.content);
const summary = (s) => ({ atoms: s.sites.length, a: s.cell.lengths.map((v) => Number(v.toFixed(4))), volume: Number(s.cell.volume.toFixed(3)) });
const normal = slab.sites.map((site) => site.position);
console.log("halite", summary(halite), "\nsupercell", summary(supercell), "\nslab", summary(slab), slab.metadata.generatedSurface, "d(hkl)", slab.metadata.surfaceInterplanarSpacingAngstrom, "warnings", JSON.stringify(halite.warnings));

if (process.argv[3]) {
  const molecule = parseQcOutput(readFileSync(resolve(process.argv[3]), "utf8"), "job.out");
  const found = {};
  for (const [a, b] of bondsByDistance(molecule.sites)) {
    const key = [a.element, b.element].sort().join("-");
    (found[key] ??= []).push(measure.distanceAngstrom(a.position, b.position));
  }
  for (const [key, values] of Object.entries(found)) console.log(key, values.length, Math.min(...values).toFixed(4), "to", Math.max(...values).toFixed(4));
  console.log("C-C sorted", (found["C-C"] ?? []).sort((x, y) => x - y).map((v) => v.toFixed(3)).join(" "));
}
await server.close();
