// Read SDF, CIF and PDB files with Lattice, every molecule or structure of each, and write what it finds as JSON.
// Usage: node validation/readers.mjs DIR   (writes DIR/lattice.json)
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const dir = resolve(process.argv[2]);
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const server = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null } });
const { parseMolfile, sdfRecordNames } = await server.ssrLoadModule("/src/core/mol.ts");
const { parseCif, cifRecordNames } = await server.ssrLoadModule("/src/core/cif.ts");
const { parsePdb } = await server.ssrLoadModule("/src/core/pdb.ts");
const out = {};
for (const file of readdirSync(dir).filter((name) => /\.(sdf|cif|pdb)$/.test(name))) {
  const text = readFileSync(join(dir, file), "utf8");
  const count = file.endsWith(".sdf") ? sdfRecordNames(text).length : file.endsWith(".cif") ? cifRecordNames(text).length : 1;
  out[file] = Array.from({ length: count }, (_, record) => {
    try {
      const s = file.endsWith(".sdf") ? parseMolfile(text, file, "sdf", record) : file.endsWith(".cif") ? parseCif(text, file, record) : parsePdb(text, file);
      const index = new Map(s.sites.map((site, i) => [site.id, i]));
      return {
        name: s.name,
        atoms: s.sites.map((a) => [a.element, ...a.position, a.formalCharge ?? 0, a.isotopeMassNumber ?? 0]),
        labels: s.sites.map((a) => a.residue ? [a.residue.authAsymId ?? "", a.residue.authSeqId ?? "", a.residue.insertionCode ?? "", a.residue.authCompId ?? "", a.residue.authAtomId ?? "", a.residue.alternateLocation ?? ""].join("|") : a.label),
        bonds: (s.connections ?? []).map((b) => [index.get(b.atomA), index.get(b.atomB), b.bondOrder ?? 0]),
        warnings: s.warnings,
      };
    } catch (error) { return { error: error.message }; }
  });
}
writeFileSync(join(dir, "lattice.json"), JSON.stringify(out));
await server.close();
