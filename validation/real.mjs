// Read downloaded experimental CIF/mmCIF files with Lattice's CIF reader.
// Usage: node validation/real.mjs OUT.json DIR [DIR ...]
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const [out, ...dirs] = process.argv.slice(2).map((path) => resolve(path));
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const server = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null } });
const cif = await server.ssrLoadModule("/src/core/cif.ts");
const results = [];
for (const dir of dirs) for (const file of readdirSync(dir).filter((name) => name.endsWith(".cif")).sort()) {
  const entry = { file, path: join(dir, file) };
  try {
    const s = cif.parseCif(readFileSync(entry.path, "utf8"), file);
    results.push({ ...entry, symbols: s.sites.map((a) => a.element), positions: s.sites.map((a) => a.position), cell: s.cell?.vectors ?? null });
  } catch (error) { results.push({ ...entry, error: String(error.message ?? error) }); }
}
writeFileSync(out, JSON.stringify(results));
console.log(results.length, "files,", results.filter((r) => r.error).length, "rejected");
await server.close();
