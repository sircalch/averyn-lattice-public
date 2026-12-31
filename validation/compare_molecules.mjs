// Superpositions to check with RDKit: one molecule of each CIF against a copy with its atoms shuffled, moved by random
// amounts and turned, and against the other molecules of the same crystal that are not its symmetry copies.
// Usage: node validation/compare_molecules.mjs CIF_DIR OUT.json     (then compare_molecules.py OUT.json)
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const [dir, out] = process.argv.slice(2).map((path) => resolve(path));
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const server = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null } });
const load = (name) => server.ssrLoadModule(`/src/core/${name}.ts`);
const { parseCif } = await load("cif");
const { compareMolecules, moleculesToCompare } = await load("compareMolecules");
const { rigidFit, rotated, rotationOf } = await load("superpose");
let seed = 20261231;
const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
const plain = (molecule) => {
  const heavy = molecule.sites.flatMap((site, i) => site.element === "H" ? [] : [i]), place = new Map(heavy.map((i, k) => [i, k]));
  return { hydrogens: heavy.map((i) => molecule.neighbours[i].filter((j) => !place.has(j)).length), elements: heavy.map((i) => molecule.sites[i].element), xyz: heavy.map((i) => molecule.sites[i].position), bonds: heavy.flatMap((i, k) => molecule.neighbours[i].flatMap((j) => place.get(j) > k ? [[k, place.get(j)]] : [])) };
};
const cases = [];
let slowest = 0;
const run = (file, kind, a, b, known) => {
  const started = performance.now();
  const result = compareMolecules(a, b);
  const ms = performance.now() - started;
  slowest = Math.max(slowest, ms);
  cases.push({ file, kind, a: plain(a), b: plain(b), ms, known, ...(typeof result === "string" ? { result } : { rmsd: result.rmsd, complete: result.complete, byOrder: result.byOrder }) });
};
for (const file of readdirSync(dir).filter((name) => name.endsWith(".cif"))) {
  let molecules;
  try { molecules = moleculesToCompare(parseCif(readFileSync(join(dir, file), "utf8"), file)); } catch { continue; }
  const rows = (molecule) => [...new Set(molecule.sites.map((site) => site.id.split(":")[0]))].sort().join();
  const distinct = [...new Map(molecules.filter((item) => item.sites.filter((site) => site.element !== "H").length >= 4).map((item) => [rows(item), item])).values()];
  for (const [index, molecule] of distinct.entries()) {
    if (index < 2) {
      const order = molecule.sites.map((_, i) => i).map((i) => [random(), i]).sort((p, q) => p[0] - q[0]).map(([, i]) => i);
      const back = new Map(order.map((i, k) => [i, k]));
      const q = [0, 0, 0, 0].map(() => random() - 0.5), n = Math.hypot(...q);
      const turn = rotationOf(q.map((value) => value / n));
      const size = 0.6 * random();
      const copy = {
        sites: order.map((i) => ({ ...molecule.sites[i], position: rotated(turn, molecule.sites[i].position.map((value) => value + size * (random() - 0.5) * 2)) })),
        neighbours: order.map((i) => molecule.neighbours[i].map((j) => back.get(j))),
      };
      // Deviation with the pairing that made the copy: the best one cannot be worse.
      const heavy = order.flatMap((i, k) => molecule.sites[i].element === "H" ? [] : [[copy.sites[k].position, molecule.sites[i].position]]);
      run(file, "copy", molecule, copy, rigidFit(heavy.map(([p]) => p), heavy.map(([, p]) => p)).rmsd);
    }
    for (const other of distinct.slice(index + 1)) {
      if (typeof compareMolecules(molecule, other) !== "string") run(file, "same crystal", molecule, other);
    }
  }
}
writeFileSync(out, JSON.stringify(cases));
console.log(cases.length, "superpositions;", cases.filter((item) => item.complete === false).length, "with a guided search; slowest", slowest.toFixed(0), "ms");
await server.close();
