// Time of reading, bonding, polyhedra and editing on MgO blocks. Usage: node validation/performance.mjs [OUT.json]
import { writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const server = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null } });
const load = (name) => server.ssrLoadModule(`/src/core/${name}.ts`);
const [{ parseXyz }, { bondsByDistance }, { coordinationPolyhedra }, { makeSupercell }] = await Promise.all(["xyz", "bonds", "polyhedra", "editing"].map(load));

const A = 4.211;
function block(nx, ny, nz) { // conventional rock-salt cells, 8 atoms each
  const rows = [];
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) for (let k = 0; k < nz; k++)
    for (const [element, x, y, z] of [["Mg",0,0,0],["Mg",0,.5,.5],["Mg",.5,0,.5],["Mg",.5,.5,0],["O",.5,0,0],["O",0,.5,0],["O",0,0,.5],["O",.5,.5,.5]])
      rows.push(`${element} ${((i + x) * A).toFixed(6)} ${((j + y) * A).toFixed(6)} ${((k + z) * A).toFixed(6)}`);
  return `${rows.length}\nLattice="${nx * A} 0 0 0 ${ny * A} 0 0 0 ${nz * A}" Properties=species:S:1:pos:R:3 pbc="T T T"\n${rows.join("\n")}\n`;
}
const median = (action) => { const t = []; for (let i = 0; i < 9; i++) { const start = performance.now(); action(); t.push(performance.now() - start); } return t.sort((a, b) => a - b)[4]; };
const rows = [];
for (const size of [[2,2,2],[4,4,4],[5,5,5],[7,7,7],[8,8,8],[5,5,25]]) {
  const text = block(...size);
  const s = parseXyz(text, "block.extxyz");
  const bonds = bondsByDistance(s.sites, s.cell, s.pbc);
  rows.push({ atoms: s.sites.length, bonds: bonds.length, polyhedra: coordinationPolyhedra(bonds).length,
    readMs: median(() => parseXyz(text, "block.extxyz")), bondsMs: median(() => bondsByDistance(s.sites, s.cell, s.pbc)),
    polyhedraMs: median(() => coordinationPolyhedra(bonds)), supercellMs: s.sites.length * 2 <= 5000 ? median(() => makeSupercell(s, [2, 1, 1])) : null });
}
const result = { cpu: cpus()[0].model.trim(), node: process.version, rows };
if (process.argv[2]) writeFileSync(resolve(process.argv[2]), JSON.stringify(result, null, 1));
console.log(result.cpu, result.node);
console.table(rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === "number" && k.endsWith("Ms") ? Number(v.toFixed(1)) : v]))));
await server.close();
