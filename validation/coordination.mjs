// Coordination numbers found by Lattice's bonds and polyhedra. Usage: node validation/coordination.mjs DIR
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const dir = resolve(process.argv[2]);
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const server = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null } });
const load = (name) => server.ssrLoadModule(`/src/core/${name}.ts`);
const [{ parseXyz }, { bondsByDistance }, { coordinationPolyhedra }] = await Promise.all(["xyz", "bonds", "polyhedra"].map(load));
const results = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")).map((entry) => {
  const s = parseXyz(readFileSync(join(dir, entry.file), "utf8"), entry.file);
  const polyhedra = coordinationPolyhedra(bondsByDistance(s.sites, s.cell, s.pbc));
  const found = {};
  for (const element of Object.keys(entry.expected)) {
    const sites = s.sites.filter((site) => site.element === element).length;
    const numbers = polyhedra.filter((p) => p.element === element).map((p) => p.ligands.length);
    found[element] = { sites, polyhedra: numbers.length, numbers: [...new Set(numbers)].sort((a, b) => a - b) };
  }
  return { ...entry, found };
});
writeFileSync(join(dir, "result.json"), JSON.stringify(results));
for (const r of results) console.log(r.name.padEnd(20), JSON.stringify(r.expected), Object.entries(r.found).map(([e, f]) => `${e}: ${f.polyhedra}/${f.sites} sites, CN ${f.numbers.join(",") || "-"}`).join("; "));
await server.close();
