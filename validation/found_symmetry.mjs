// Space group found from the atoms alone.
// Usage: node validation/found_symmetry.mjs INPUT.json OUT.json [PART PARTS]   (INPUT.json comes from compare_found_symmetry.py)
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const [input, out, part = "0", parts = "1"] = process.argv.slice(2);
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const cases = JSON.parse(readFileSync(resolve(input), "utf8")).filter((_, index) => index % Number(parts) === Number(part));
const server = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null } });
const { findSymmetry } = await server.ssrLoadModule("/src/core/symmetryFinder.ts");
const { parseCif } = await server.ssrLoadModule("/src/core/cif.ts");
const writer = await server.ssrLoadModule("/src/core/cifWriter.ts");
const results = cases.map(({ name, vectors, sites, tolerance }) => {
  const structure = {
    name, filename: `${name}.cif`, format: "cif", sourceText: "", warnings: [], metadata: {}, pbc: [true, true, true],
    cell: { vectors }, sites: sites.map(([element, occupancy, ...position], index) => ({ id: String(index), label: element, element, position, ...(occupancy === 1 ? {} : { occupancy }) })),
  };
  const start = performance.now();
  const found = findSymmetry(structure, tolerance);
  const ms = Math.round(performance.now() - start);
  const cif = found && writer.writeSymmetricCif(structure, found).content;
  const reopened = cif && parseCif(cif, "x.cif");
  return { name, ms, ...(found ? { reopened: { sites: reopened.sites.length, volume: reopened.cell.volume }, number: found.number, symbol: found.symbol, tolerance: found.tolerance, unique: found.unique.length, primitive: found.primitive.sites.length, cif, primitiveCif: writer.writePrimitiveCif(structure, found).content } : {}) };
});
writeFileSync(resolve(out), JSON.stringify(results));
await server.close();
