// Hydrogen bonds found by Lattice in every CIF of a folder, C–H donors included.
// Usage: node validation/hydrogen_bonds.mjs CIF_DIR OUT.json     (then compare_hydrogen_bonds.py CIF_DIR OUT.json)
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const [dir, out] = process.argv.slice(2).map((path) => resolve(path));
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const server = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null } });
const load = (name) => server.ssrLoadModule(`/src/core/${name}.ts`);
const { parseCif } = await load("cif");
const { readUncertainties } = await load("uncertainties");
const { hydrogenBonds, hydrogenBondTable } = await load("hydrogenBonds");
const files = [];
let slowest = 0;
for (const file of readdirSync(dir).filter((name) => name.endsWith(".cif"))) {
  let s;
  try { s = parseCif(readFileSync(join(dir, file), "utf8"), file); } catch { continue; }
  const started = performance.now();
  const { rows, independent } = hydrogenBondTable(s, hydrogenBonds(s, true));
  slowest = Math.max(slowest, performance.now() - started);
  const su = readUncertainties(s);
  files.push({ file, independent, rows: rows.map((row) => {
    const [d, h, a] = row.points;
    return { labels: row.labels, symmetry: row.symmetry, weak: row.donor.element === "C", values: [row.donorHydrogen, row.hydrogenAcceptor, row.donorAcceptor, row.degrees], su: [[d, h], [h, a], [d, a], [d, h, a]].map((points) => su?.(points) ?? null) };
  }) });
}
writeFileSync(out, JSON.stringify(files));
console.log(files.length, "crystals;", files.filter((item) => item.rows.some((row) => !row.weak)).length, "with hydrogen bonds of N, O or F; slowest", slowest.toFixed(0), "ms");
await server.close();
