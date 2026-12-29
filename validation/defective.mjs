// Read the files of defective.py with Lattice and print both behaviours. Usage: node validation/defective.mjs DIR
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const dir = resolve(process.argv[2]);
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const server = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null } });
const load = (name) => server.ssrLoadModule(`/src/core/${name}.ts`);
const [cif, xyz, poscar, pdb, mol] = await Promise.all(["cif", "xyz", "poscar", "pdb", "mol"].map(load));
const readers = { cif: cif.parseCif, xyz: xyz.parseXyz, poscar: poscar.parsePoscar, pdb: pdb.parsePdb, mol: mol.parseMolfile };
const results = JSON.parse(readFileSync(join(dir, "ase.json"), "utf8")).map((entry) => {
  try {
    const s = readers[entry.format](readFileSync(join(dir, entry.file), "utf8"), entry.file);
    return { ...entry, lattice: { loaded: s.sites.map((site) => site.element), warnings: s.warnings } };
  } catch (error) { return { ...entry, lattice: { refused: String(error.message ?? error) } }; }
});
writeFileSync(join(dir, "result.json"), JSON.stringify(results, null, 1));
const show = (r) => r.refused ? `REFUSED: ${r.refused.slice(0, 110)}` : `loaded ${r.loaded.join(",")}${r.warnings.length ? ` WARN: ${r.warnings.join(" / ").slice(0, 160)}` : " (no warning)"}`;
for (const r of results) console.log(`\n${r.name}\n  lattice ${show(r.lattice)}\n  ase     ${show(r.ase)}`);
await server.close();
