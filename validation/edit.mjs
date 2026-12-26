// Apply Lattice's editing operations to part of the corpus, with seeded parameters.
// Usage: node validation/edit.mjs OUTDIR   (after generate.py)
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const out = resolve(process.argv[2]);
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const server = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null } });
const [xyz, edit] = await Promise.all(["xyz", "editing"].map((name) => server.ssrLoadModule(`/src/core/${name}.ts`)));

let seed = 20261226;
const random = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
const real = (low, high) => low + (high - low) * (random(1_000_000) / 1_000_000);
const vector = (low, high) => [real(low, high), real(low, high), real(low, high)];

const snapshot = (s) => ({ symbols: s.sites.map((a) => a.element), positions: s.sites.map((a) => a.position), cell: s.cell?.vectors ?? null });
const pick = (sites) => {
  const chosen = sites.filter(() => random(2) === 0).map((a) => a.id);
  return chosen.length ? chosen : [sites[0].id];
};

// Same atoms, and coordinates equal to within floating-point round-off (1e-9 A).
const equal = (x, y) => x.symbols.join() === y.symbols.join()
  && x.positions.every((p, i) => p.every((value, axis) => Math.abs(value - y.positions[i][axis]) < 1e-9))
  && JSON.stringify(x.cell) === JSON.stringify(y.cell);

const manifest = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"))
  .filter((e) => e.group === "periodic-extxyz" || (e.group === "molecule-xyz" && e.truth.symbols.length >= 3));
const results = [];
for (const entry of manifest) {
  const start = xyz.parseXyz(readFileSync(join(out, "cases", entry.file), "utf8"), entry.file);
  const run = (name, parameters, action) => {
    const record = { file: entry.file, name, parameters, before: snapshot(start) };
    try {
      const after = action();
      record.after = snapshot(after);
      // Undo must return the starting structure exactly.
      const operations = after.operations ?? [];
      if (operations.length) {
        const undone = edit.applyStructureOperation(after, operations.at(-1), "reverse");
        record.undo = equal(record.before, snapshot(undone));
        const redone = edit.applyStructureOperation(undone, operations.at(-1), "forward");
        record.redo = equal(record.after, snapshot(redone));
      }
    } catch (error) { record.error = String(error.message ?? error); }
    results.push(record);
  };
  const ids = start.sites.map((a) => a.id);
  const target = ids[random(ids.length)];
  const shift = vector(-3, 3);
  const moved = pick(start.sites);
  run("translate", { indices: moved.map((id) => ids.indexOf(id)), shift }, () => edit.translateSites(start, moved, shift));
  const axis = vector(-1, 1); const angle = real(5, 355); const rotated = pick(start.sites);
  run("rotate", { indices: rotated.map((id) => ids.indexOf(id)), axis, angle }, () => edit.rotateSites(start, rotated, axis, angle));
  const copied = pick(start.sites); const offset = vector(1, 4);
  run("duplicate", { indices: copied.map((id) => ids.indexOf(id)), shift: offset }, () => edit.duplicateSites(start, copied, offset));
  const added = vector(0, 5);
  run("add", { element: "Na", position: added }, () => edit.addAtom(start, "Na", added));
  run("remove", { index: ids.indexOf(target) }, () => edit.removeAtom(start, target));
  run("element", { index: ids.indexOf(target), element: "Au" }, () => edit.changeAtomElement(start, target, "Au"));
  run("move", { index: ids.indexOf(target), position: added }, () => edit.setSiteCartesianPosition(start, target, added));
  if (!start.cell) continue;
  const fractional = vector(0, 1);
  run("fractional", { index: ids.indexOf(target), fractional }, () => edit.setSiteFractionalPosition(start, target, fractional));
  const factors = [1 + random(3), 1 + random(3), 1 + random(3)];
  run("supercell", { factors }, () => edit.makeSupercell(start, factors));
  let matrix;
  do {
    matrix = [0, 1, 2].map(() => [0, 1, 2].map(() => random(5) - 2));
    try { const { determinant } = edit.validateSupercellMatrix(matrix); if (determinant <= 8) break; } catch { /* not a valid matrix */ }
  } while (matrix);
  run("matrix-supercell", { matrix }, () => edit.makeSupercellFromMatrix(start, matrix));
  for (const miller of [[1, 0, 0], [1, 1, 0], [1, 1, 1], [2, 1, 1], [0, 1, 3]]) {
    const layers = 1 + random(4);
    run("slab", { miller, layers, vacuum: 6 }, () => edit.makeSlab(start, miller, layers, 6));
  }
}
writeFileSync(join(out, "edits.json"), JSON.stringify(results));
console.log(results.length, "operations,", results.filter((r) => r.error).length, "refused");
await server.close();
