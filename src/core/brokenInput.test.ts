import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseCif } from "./cif";
import { parseMolfile } from "./mol";
import { parsePdb } from "./pdb";
import { parsePoscar } from "./poscar";
import { bondsByDistance } from "./bonds";
import { coordinationPolyhedra } from "./polyhedra";
import { parseProject, serializeProject } from "./project";
import { MAX_RENDER_SITES, StructureInputError, type StructureData } from "./structure";
import { parseXyz } from "./xyz";

// Damaged, truncated and absurd files must end in a readable refusal or a sound structure: never a crash or a hang.
const fixture = (name: string) => readFileSync(`fixtures/${name}`, "utf8");
const readers: [string, (text: string) => StructureData, string][] = [
  ["CIF", (text) => parseCif(text), fixture("cod-9008678.cif")],
  ["mmCIF", (text) => parseCif(text), fixture("1MBN.cif")],
  ["XYZ", (text) => parseXyz(text), "3\nwater\nO 0 0 0\nH 0.96 0 0\nH -0.24 0.93 0\n"],
  ["extended XYZ", (text) => parseXyz(text), fixture("halite.extxyz")],
  ["POSCAR", (text) => parsePoscar(text), fixture("periodic-pair.POSCAR")],
  ["PDB", (text) => parsePdb(text), fixture("1CRN.pdb")],
  ["MOL", (text) => parseMolfile(text), fixture("hydronium.mol")],
  ["SDF", (text) => parseMolfile(text, "molecule.sdf"), fixture("isotope-water.sdf")],
];

function outcome(read: () => StructureData): string | undefined {
  let structure: StructureData;
  try {
    structure = read();
  } catch (error) {
    return error instanceof StructureInputError ? undefined : `unexpected ${(error as Error).name}: ${(error as Error).message}`;
  }
  if (structure.sites.length > MAX_RENDER_SITES) return "too many sites";
  if (structure.sites.some((site) => !site.position.every(Number.isFinite))) return "a position that is not a number";
  if (structure.cell?.vectors.some((vector) => !vector.every(Number.isFinite))) return "a cell that is not a number";
  return undefined;
}

// Seeded, so a failure can be reproduced.
function damaged(text: string, seed: number): string {
  let state = seed;
  const random = (n: number) => { state = (state * 48271) % 2147483647; return state % n; };
  const junk = ["", "nan", "inf", "-1", "999999999999", "1e400", "abc", "\"", "'", ";", "\n", "\t", "#", "_", "loop_", "data_", "\u0000", "ñ", "0", "  ", "Xx", "(3)", "."];
  let result = text.slice(0, 20000);
  for (let edit = 0; edit < 1 + random(6); edit += 1) {
    const at = random(result.length + 1);
    const lines = result.split("\n");
    const line = random(lines.length);
    switch (random(5)) {
      case 0: result = result.slice(0, at); break;
      case 1: result = result.slice(0, at) + junk[random(junk.length)]! + result.slice(at + random(12)); break;
      case 2: lines.splice(line, 1); result = lines.join("\n"); break;
      case 3: lines.splice(line, 0, lines[random(lines.length)]!); result = lines.join("\n"); break;
      default: result = result.replace(/-?\d+(\.\d+)?/g, (number) => (random(40) === 0 ? junk[random(junk.length)]! : number));
    }
  }
  return result;
}

describe.each(readers)("%s with broken input", (_name, read, sample) => {
  it("reads the undamaged sample", () => {
    expect(read(sample).sites.length).toBeGreaterThan(0);
  });
  it("survives 600 damaged copies", () => {
    const problems: string[] = [];
    for (let seed = 1; seed <= 600; seed += 1) {
      const problem = outcome(() => read(damaged(sample, seed * 7919)));
      if (problem) problems.push(`seed ${seed * 7919}: ${problem}`);
    }
    expect(problems.slice(0, 5)).toEqual([]);
  }, 60000);
  it("refuses empty, binary and oversized files", () => {
    for (const text of ["", "\n\n\n", "\u0000\u0001\u0002PK\u0003\u0004", "x".repeat(5 * 1024 * 1024)]) {
      expect(() => read(text)).toThrow(StructureInputError);
    }
  });
});

describe("files that declare far more than they hold", () => {
  it.each([
    ["XYZ", () => parseXyz("1000000000\nbig\nH 0 0 0\n")],
    ["POSCAR", () => parsePoscar("x\n1\n1 0 0\n0 1 0\n0 0 1\nH\n1000000000\nDirect\n0 0 0\n")],
    ["MOL", () => parseMolfile("x\n\n\n999999  0  0  0  0  0  0  0  0  0999 V2000\nM  END\n")],
  ] as const)("refuses %s", (_name, read) => {
    expect(read).toThrow(StructureInputError);
  });
});

describe("saved projects with broken content", () => {
  const sample = serializeProject(parseXyz(fixture("halite.extxyz")));
  it("survives 600 damaged copies", () => {
    expect(parseProject(sample).sites.length).toBeGreaterThan(0);
    const problems: string[] = [];
    for (let seed = 1; seed <= 600; seed += 1) {
      const problem = outcome(() => parseProject(damaged(sample, seed * 7919)));
      if (problem) problems.push(`seed ${seed * 7919}: ${problem}`);
    }
    expect(problems.slice(0, 5)).toEqual([]);
  }, 60000);
});

describe("the largest structure the program accepts", () => {
  it("is read, bonded and given polyhedra without hanging", () => {
    // 5000 sites of rock salt: 10 x 10 x 25 half-spacings.
    const rows: string[] = [];
    for (let i = 0; i < 20; i += 1) for (let j = 0; j < 10; j += 1) for (let k = 0; k < 25; k += 1) {
      rows.push(`${(i + j + k) % 2 ? "Cl" : "Na"} ${i * 2.82} ${j * 2.82} ${k * 2.82}`);
    }
    const started = performance.now();
    const structure = parseXyz(`${MAX_RENDER_SITES}\nLattice="56.4 0 0 0 28.2 0 0 0 70.5" pbc="T T T"\n${rows.join("\n")}\n`);
    const bonds = bondsByDistance(structure.sites, structure.cell, structure.pbc);
    const polyhedra = coordinationPolyhedra(bonds);
    console.info(`5000 sites: ${bonds.length} bonds, ${polyhedra.length} polyhedra, ${Math.round(performance.now() - started)} ms`);
    expect(structure.sites).toHaveLength(MAX_RENDER_SITES);
    expect(performance.now() - started).toBeLessThan(20000);
  }, 60000);
});
