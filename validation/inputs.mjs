// Input files written by Lattice for ORCA, Gaussian, Quantum ESPRESSO and VASP.
// Usage: node validation/inputs.mjs OUTDIR [CIF_DIR]     (then compare_inputs.py)
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const out = resolve(process.argv[2]);
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const server = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null } });
const load = (name) => server.ssrLoadModule(`/src/core/${name}.ts`);
const { writeMolecularInput, writePeriodicInput, SOLVENTS } = await load("inputWriter");
const { parseXyz } = await load("xyz");
const { parseCif } = await load("cif");
const save = (folder, files) => { mkdirSync(join(out, folder), { recursive: true }); for (const file of files) writeFileSync(join(out, folder, file.filename), file.content); };

const water = parseXyz("3\nwater\nO 0 0 0.119\nH 0 0.763 -0.477\nH 0 -0.763 -0.477\n", "water.xyz");
const hcn = parseXyz("3\nhcn\nH 0.37 1.13 0\nC 0 0 0\nN 1.19 0 0\n", "hcn.xyz");
const radical = parseXyz("2\noh\nO 0 0 0\nH 0 0 0.97\n", "oh.xyz");
const base = { method: "HF-3c", basis: "", charge: 0, multiplicity: 1, processors: 1, memoryGb: 2 };
for (const task of ["energy", "optimize", "frequencies", "optimize-frequencies"]) save(`orca/${task}`, [writeMolecularInput(water, "orca", { ...base, task })]);
save("orca/transition-state", [writeMolecularInput(hcn, "orca", { ...base, method: "B3LYP", basis: "def2-SVP", task: "transition-state" })]);
save("orca/radical", [writeMolecularInput(radical, "orca", { ...base, multiplicity: 2, task: "energy" })]);
save("orca/anion", [writeMolecularInput(radical, "orca", { ...base, charge: -1, method: "B3LYP D4", basis: "def2-SVP", task: "optimize" })]);
save("orca/parallel", [writeMolecularInput(water, "orca", { ...base, method: "r2SCAN-3c", processors: 2, task: "optimize-frequencies" })]);
for (const solvent of Object.keys(SOLVENTS)) save(`orca/solvent-${solvent}`, [writeMolecularInput(water, "orca", { ...base, solvent, task: "energy" })]);
for (const task of ["energy", "optimize", "frequencies", "optimize-frequencies", "transition-state"]) save(`gaussian/${task}`, [writeMolecularInput(water, "gaussian", { ...base, method: "B3LYP EmpiricalDispersion=GD3BJ", basis: "def2SVP", solvent: "water", processors: 4, task })]);

const crystals = [];
const refused = {};
for (const file of process.argv[3] ? readdirSync(process.argv[3]).filter((name) => name.endsWith(".cif")) : []) {
  try {
    const structure = parseCif(readFileSync(join(process.argv[3], file), "utf8"), file);
    const task = ["energy", "optimize", "optimize-cell"][crystals.length % 3];
    const settings = { task, spacing: 0.25, metal: crystals.length % 2 === 0, spin: crystals.length % 5 === 0 };
    save(`periodic/${file}`, [...writePeriodicInput(structure, "espresso", { ...settings, cutoff: 50 }), ...writePeriodicInput(structure, "vasp", { ...settings, cutoff: 520 })]);
    crystals.push({ file, ...settings, vectors: structure.cell.vectors, sites: structure.sites.map((site) => [site.element, ...site.position]) });
  } catch (error) { refused[error.message] = (refused[error.message] ?? 0) + 1; }
}
writeFileSync(join(out, "crystals.json"), JSON.stringify(crystals));
console.log(crystals.length, "crystals written; refused:", refused);
await server.close();
