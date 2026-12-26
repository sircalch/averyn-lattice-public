// Run Lattice's own readers, writers and measurements over the corpus.
// Usage: node validation/dump.mjs OUTDIR
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const out = resolve(process.argv[2]);
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const server = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null } });
const load = (name) => server.ssrLoadModule(`/src/core/${name}.ts`);
const [cif, xyz, poscar, pdb, mol, xyzWriter, poscarWriter, molWriter, measure] = await Promise.all(
  ["cif", "xyz", "poscar", "pdb", "mol", "xyzWriter", "poscarWriter", "molWriter", "measurements"].map(load),
);
const readers = { cif: cif.parseCif, extxyz: xyz.parseXyz, xyz: xyz.parseXyz, poscar: poscar.parsePoscar, pdb: pdb.parsePdb, mol: mol.parseMolfile };

// Small seeded generator so the measured triples are reproducible.
let seed = 20261226;
const random = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };

const manifest = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"));
const results = manifest.map((entry) => {
  const attempt = (action) => { try { return action(); } catch (error) { return { error: String(error.message ?? error) }; } };
  const text = readFileSync(join(out, "cases", entry.file), "utf8");
  const structure = attempt(() => readers[entry.format](text, entry.file));
  if (structure.error) return { file: entry.file, error: structure.error };
  const exports = {
    xyz: attempt(() => xyzWriter.writeEditedStructure(structure)),
    ...(structure.cell ? { poscar: attempt(() => poscarWriter.writePoscar(structure)) } : {}),
    ...(structure.cell ? {} : { mol: attempt(() => molWriter.writeMolfile(structure)) }),
  };
  const measurements = [];
  const n = structure.sites.length;
  if (n >= 3 && !entry.group.startsWith("symmetry")) {
    for (let k = 0; k < 20; k += 1) {
      const i = random(n); let j = random(n); let m = random(n);
      while (j === i) j = random(n);
      while (m === i || m === j) m = random(n);
      const [a, b, c] = [i, j, m].map((index) => structure.sites[index].position);
      measurements.push(structure.cell
        ? { i, j, m, distance: measure.minimumImageDistanceAngstrom(a, b, structure.cell, structure.pbc), angle: attempt(() => measure.minimumImageAngleDegrees(a, b, c, structure.cell, structure.pbc)) }
        : { i, j, m, distance: measure.distanceAngstrom(a, b), angle: attempt(() => measure.angleDegrees(a, b, c)) });
    }
  }
  return {
    file: entry.file,
    symbols: structure.sites.map((site) => site.element),
    positions: structure.sites.map((site) => site.position),
    cell: structure.cell?.vectors ?? null,
    pbc: structure.pbc,
    warnings: structure.warnings,
    exports,
    measurements,
  };
});
writeFileSync(join(out, "lattice.json"), JSON.stringify(results));
console.log(results.length, "processed,", results.filter((r) => r.error).length, "rejected");
await server.close();
