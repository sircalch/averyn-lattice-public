// For downloaded CIF files: hide the symmetry operators to test the space-group name, and write each structure as CIF.
// Usage: node validation/symmetry.mjs OUT_DIR DIR [DIR ...]
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const [out, ...dirs] = process.argv.slice(2).map((path) => resolve(path));
mkdirSync(join(out, "written"), { recursive: true });
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const server = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null } });
const { parseCif } = await server.ssrLoadModule("/src/core/cif.ts");
const { writeCif } = await server.ssrLoadModule("/src/core/cifWriter.ts");
const summary = (s) => ({ symbols: s.sites.map((a) => a.element), occupancies: s.sites.map((a) => a.occupancy ?? 1), positions: s.sites.map((a) => a.position), cell: s.cell?.vectors ?? null, warnings: s.warnings });
const attempt = (action) => { try { return action(); } catch (error) { return { error: String(error.message ?? error) }; } };
const results = [];
for (const dir of dirs) for (const file of readdirSync(dir).filter((name) => name.endsWith(".cif")).sort()) {
  const text = readFileSync(join(dir, file), "utf8");
  // Renamed tags stay in the file, so nothing else changes.
  const hide = (tags) => text.replace(new RegExp(`(${tags})`, "gi"), "_hidden$1");
  const operators = "_space_group_symop_operation_xyz|_symmetry_equiv_pos_as_xyz";
  const source = attempt(() => parseCif(text, file));
  const entry = { file, full: source.error ? source : summary(source) };
  entry.byHall = attempt(() => summary(parseCif(hide(operators), file)));
  entry.byName = attempt(() => summary(parseCif(hide(`${operators}|_symmetry_space_group_name_Hall|_space_group_name_Hall`), file)));
  // Without ":1", ":2", ":H" or ":R" the file no longer says which origin or axes it uses.
  entry.byBareName = attempt(() => summary(parseCif(hide(`${operators}|_symmetry_space_group_name_Hall|_space_group_name_Hall`)
    .replace(/(name_H-M(?:_alt)?\s+'[^':]*?)\s*:\w+\s*'/gi, "$1'"), file)));
  if (!source.error && source.cell) entry.written = attempt(() => { writeFileSync(join(out, "written", file), writeCif(source).content); return {}; });
  results.push(entry);
}
writeFileSync(join(out, "symmetry.json"), JSON.stringify(results));
console.log(results.length, "files");
await server.close();
