// Read the project's mmCIF files with Lattice's CIF reader.
// Usage: node validation/mmcif.mjs OUTDIR [file.cif ...]
import { readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const out = resolve(process.argv[2]);
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const files = process.argv.slice(3).length ? process.argv.slice(3) : ["1A3N", "1HHO", "1MBN", "2HHB", "3WTG"].map((id) => join(root, "fixtures", `${id}.cif`));
const server = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null } });
const cif = await server.ssrLoadModule("/src/core/cif.ts");
const results = files.map((path) => {
  const entry = { file: basename(path), path: resolve(path) };
  try {
    const s = cif.parseCif(readFileSync(path, "utf8"), entry.file);
    return { ...entry, symbols: s.sites.map((a) => a.element), positions: s.sites.map((a) => a.position) };
  } catch (error) { return { ...entry, error: String(error.message ?? error) }; }
});
writeFileSync(join(out, "mmcif.json"), JSON.stringify(results));
console.log(results.length, "mmCIF files,", results.filter((r) => r.error).length, "rejected");
await server.close();
