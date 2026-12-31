// Every file of a folder saved as a project and opened again: it must give the same structure.
// Usage: node validation/reopen.mjs DIR
import { readFileSync, readdirSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const server = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null } });
const load = (name) => server.ssrLoadModule(`/src/core/${name}.ts`);
const [cif, pdb, mol, xyz] = await Promise.all(["cif", "pdb", "mol", "xyz"].map(load));
const readers = { ".cif": cif.parseCif, ".pdb": pdb.parsePdb, ".ent": pdb.parsePdb, ".mol": mol.parseMolfile, ".sdf": mol.parseSdfFile ?? mol.parseMolfile, ".xyz": xyz.parseXyz, ".extxyz": xyz.parseXyz };
const { parseProject, serializeProject } = await load("project");
let same = 0, unread = 0;
for (const dir of process.argv.slice(2)) for (const file of readdirSync(dir)) {
  const reader = readers[extname(file).toLowerCase()];
  if (!reader) continue;
  let structure;
  try { structure = reader(readFileSync(join(dir, file), "utf8"), file); } catch { unread += 1; continue; }
  try {
    const again = parseProject(serializeProject(structure));
    if (!isDeepStrictEqual(again.sites, structure.sites) || again.name !== structure.name) throw new Error("different structure");
    same += 1;
  } catch (error) { console.log(file, "->", error.message.slice(0, 160)); }
}
console.log(`${same} reopened with the same structure; ${unread} not read`);
await server.close();
