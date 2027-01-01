// Tables for articles of every CIF of a folder. Usage: node validation/article_tables.mjs CIF_DIR OUT.json   (then compare_article_tables.py CIF_DIR OUT.json)
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const [dir, out] = process.argv.slice(2, 4).map((path) => resolve(path));
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const server = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, ws: false, watch: null } });
const load = (name) => server.ssrLoadModule(`/src/core/${name}.ts`);
const [{ parseCif }, tables, { plainText }, { readUncertainties }, hydrogen, rings] = await Promise.all(["cif", "articleTables", "richText", "uncertainties", "hydrogenBonds", "rings"].map(load));
const results = [];
for (const file of readdirSync(dir).filter((name) => name.endsWith(".cif"))) {
  const structure = parseCif(readFileSync(join(dir, file), "utf8"), file);
  const uncertainty = readUncertainties(structure);
  // A code is written as in the text, between braces to tell it from the label.
  const simple = (table) => table && { rows: table.rows.map((row) => row.map((cell) => cell.map(({ text, style }) => style === "sup" ? `{${text}}` : text).join(""))), notes: table.notes.map(plainText) };
  const bonds = hydrogen.hydrogenBondTable(structure, hydrogen.hydrogenBonds(structure, true));
  const contacts = rings.ringTable(structure, rings.ringContacts(structure));
  results.push({
    file,
    geometry: simple(tables.geometryArticle(structure, { indices: structure.sites.map((_, i) => i), everyAtom: true }, uncertainty, "en")),
    bonds: simple(tables.hydrogenBondArticle(bonds.rows, uncertainty, "en")),
    stacked: simple(tables.stackingArticle(contacts, uncertainty, "en")),
  });
}
writeFileSync(out, JSON.stringify(results));
console.log(results.length, "files,", results.filter(({ geometry }) => !geometry).length, "too long for a document");
await server.close();
