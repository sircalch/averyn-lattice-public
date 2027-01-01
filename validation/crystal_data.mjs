// Table of crystal data of every CIF of a folder. Usage: node validation/crystal_data.mjs CIF_DIR OUT.json   (then compare_crystal_data.py CIF_DIR OUT.json)
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const [dir, out] = process.argv.slice(2, 4).map((path) => resolve(path));
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const server = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, ws: false, watch: null } });
const { parseCif } = await server.ssrLoadModule("/src/core/cif.ts");
const { crystalData, formulaMass, readFormula } = await server.ssrLoadModule("/src/core/crystalData.ts");
const { plainText } = await server.ssrLoadModule("/src/core/richText.ts");
const results = [];
for (const file of readdirSync(dir).filter((name) => name.endsWith(".cif"))) {
  const text = readFileSync(join(dir, file), "utf8");
  const structure = parseCif(text, file);
  const data = crystalData(structure);
  if (!data) { console.log("no table", file); continue; }
  // The same file without the values that can be worked out.
  const bare = crystalData(parseCif(text.replace(/^_(exptl_crystal_density_diffrn|chemical_formula_weight|cell_volume)\s.*$/gm, ""), file));
  const simple = (rows) => Object.fromEntries(rows.map(({ key, label, value, calculated }) => [key, { label: plainText(label.en), value: plainText(value.en), es: plainText(value.es), calculated: Boolean(calculated) }]));
  results.push({ file, rows: simple(data.rows), bare: simple(bare.rows), checks: data.checks, mass: formulaMass(readFormula(structure.metadata.formula) ?? new Map()) });
}
writeFileSync(out, JSON.stringify(results));
console.log(results.length, "tables");
await server.close();
