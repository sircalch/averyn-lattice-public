// Values and uncertainties of the distances, angles and dihedrals listed by compare_uncertainties.py.
// Usage: node validation/uncertainties.mjs CIF_DIR ASKED.json GOT.json
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const [dir, asked, out] = process.argv.slice(2).map((path) => resolve(path));
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const server = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null } });
const load = (name) => server.ssrLoadModule(`/src/core/${name}.ts`);
const { parseCif } = await load("cif");
const { fractionalToCartesian } = await load("structure");
const { measurementOf } = await load("measurements");
const { readUncertainties } = await load("uncertainties");
const files = JSON.parse(readFileSync(asked, "utf8"));
for (const { file, asked: list } of files) {
  let s;
  try { s = parseCif(readFileSync(join(dir, file), "utf8"), file); } catch { continue; }
  if (!s.cell) continue;
  const su = readUncertainties(s);
  const byLabel = Map.groupBy(s.sites, (site) => site.label.replace(/@\d+$/, ""));
  for (const item of list) {
    const points = item.points.map((point, i) => {
      const site = byLabel.get(item.labels[i])?.find(({ fractional }) => fractional.every((value, axis) => { const d = value - point[axis]; return Math.abs(d - Math.round(d)) < 0.003; }));
      return site && { id: site.id, position: fractionalToCartesian(point, s.cell) };
    });
    if (points.some((point) => !point)) continue;
    try { item.got = measurementOf(points.map((point) => point.position)); } catch { continue; }
    item.gotSu = su?.(points);
  }
}
writeFileSync(out, JSON.stringify(files));
await server.close();
