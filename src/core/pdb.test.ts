import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parsePdb } from "./pdb";

const pdb = readFileSync("fixtures/pdb-water.pdb", "utf8");
const publicPdb = readFileSync("fixtures/1CRN.pdb", "utf8");

function cryst1(a: number, b: number, c: number, spaceGroup: string, z: number): string {
  return `CRYST1${[a, b, c].map((value) => value.toFixed(3).padStart(9)).join("")}${[90, 90, 90].map((value) => value.toFixed(2).padStart(7)).join("")} ${spaceGroup.padEnd(11)}${String(z).padStart(4)}`;
}

describe("bounded fixed-column PDB parser", () => {
  it("reads the public RCSB 1CRN structure with its cell and SEQRES declaration", () => {
    const structure = parsePdb(publicPdb, "1CRN.pdb");
    expect(structure.sites).toHaveLength(327);
    expect(structure.sites.filter((site) => site.element === "C")).toHaveLength(202);
    expect(structure.sites.filter((site) => site.element === "N")).toHaveLength(55);
    expect(structure.sites.filter((site) => site.element === "O")).toHaveLength(64);
    expect(structure.sites.filter((site) => site.element === "S")).toHaveLength(6);
    expect(structure.sites.every((site) => site.position.every(Number.isFinite))).toBe(true);
    expect(structure.cell?.lengths).toEqual([40.96, 18.65, 22.52]);
    expect(structure.pbc).toEqual([true, true, true]);
    expect(structure.metadata.spaceGroup).toBe("P 1 21 1");
    expect(structure.polymerResidues).toHaveLength(46);
    expect(structure.name).toMatch(/WATER STRUCTURE OF A HYDROPHOBIC PROTEIN/);
    expect(structure.warnings.join(" ")).toMatch(/temperature factors/i);
    expect(structure.warnings.join(" ")).toMatch(/symmetry operators are not expanded/i);
  });

  it("reads ATOM/HETATM Cartesian coordinates, occupancy, CRYST1 and warns about uninterpreted metadata", () => {
    const structure = parsePdb(pdb, "water.pdb");
    expect(structure.format).toBe("pdb");
    expect(structure.name).toBe("WATER TEST STRUCTURE");
    expect(structure.sites).toHaveLength(3);
    expect(structure.sites.map((site) => site.element)).toEqual(["O", "H", "H"]);
    expect(structure.sites[0]?.position).toEqual([0, 0, 0]);
    expect(structure.sites.map((site) => site.occupancy)).toEqual([1, 0.5, 0.5]);
    expect(structure.sites[0]?.label).toBe("O (HOH:A:1)");
    expect(structure.sites[0]?.residue).toEqual({
      recordType: "HETATM", authAtomId: "O", authCompId: "HOH",
      authAsymId: "A", authSeqId: "1",
    });
    expect(structure.cell?.lengths).toEqual([10, 10, 10]);
    expect(structure.pbc).toEqual([true, true, true]);
    expect(structure.metadata.spaceGroup).toBe("P 1");
    expect(structure.connections).toEqual([
      { atomA: "pdb:1:1", atomB: "pdb:2:2" },
      { atomA: "pdb:1:1", atomB: "pdb:3:3" },
    ]);
    expect(structure.sourceText).toBe(pdb);
    expect(structure.warnings.join(" ")).toMatch(/symmetry operators are not expanded/i);
    expect(structure.warnings.join(" ")).toMatch(/temperature factors/i);
    expect(structure.warnings.join(" ")).toMatch(/displayed without assigning bond order/i);
  });

  it("deduplicates reciprocal CONECT records and warns when endpoints are absent", () => {
    const reciprocal = pdb.replace("END", "CONECT    2    1\nCONECT    3   99\nEND");
    const structure = parsePdb(reciprocal);
    expect(structure.connections).toHaveLength(2);
    expect(structure.warnings.join(" ")).toMatch(/endpoints are absent/i);
  });

  it("does not treat the wwPDB non-crystallographic 1 Å/P 1 placeholder as periodic", () => {
    const placeholder = pdb.replace(/^CRYST1.*$/m, cryst1(1, 1, 1, "P 1", 1));
    const structure = parsePdb(placeholder);
    expect(structure.cell).toBeUndefined();
    expect(structure.pbc).toEqual([false, false, false]);
    expect(structure.warnings.join(" ")).toMatch(/placeholder used for some non-crystallographic methods/i);
  });

  it("loads only the first model and reports omitted models", () => {
    const atoms = pdb.split("\n").filter((line) => line.startsWith("HETATM")).join("\n");
    const modeled = `MODEL        1\n${atoms}\nENDMDL\nMODEL        2\n${atoms}\nENDMDL\nEND\n`;
    const structure = parsePdb(modeled);
    expect(structure.sites).toHaveLength(3);
    expect(structure.warnings.join(" ")).toMatch(/Only the first MODEL is loaded/i);
  });

  it("retains fixed-column SEQRES declarations separately from observed coordinates", () => {
    const sequence = [
      "HEADER    SEQRES TEST",
      "SEQRES   1 A    4  ALA GLY SER THR",
      "ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00 20.00           C  ",
      "ATOM      2  CA  SER A   3       2.000   0.000   0.000  1.00 20.00           C  ",
      "ATOM      3  CA  THR A   4       3.000   0.000   0.000  1.00 20.00           C  ",
      "END",
      "",
    ].join("\n");
    const structure = parsePdb(sequence);
    expect(structure.polymerResidues).toEqual([
      { labelAsymId: "A", labelSeqId: "1", componentId: "ALA", source: "pdb-seqres" },
      { labelAsymId: "A", labelSeqId: "2", componentId: "GLY", source: "pdb-seqres" },
      { labelAsymId: "A", labelSeqId: "3", componentId: "SER", source: "pdb-seqres" },
      { labelAsymId: "A", labelSeqId: "4", componentId: "THR", source: "pdb-seqres" },
    ]);
    expect(structure.warnings.join(" ")).toMatch(/SEQRES polymer sequence/i);
  });

  it("reads alternate positions and missing element symbols, and rejects invalid occupancies", () => {
    const atom = pdb.split("\n").find((line) => line.startsWith("HETATM"))!;
    const alternate = pdb.replace(atom, `${atom.slice(0, 16)}A${atom.slice(17)}`);
    const noElement = pdb.replace(atom, `${atom.slice(0, 76)}  ${atom.slice(78)}`);
    const badOccupancy = pdb.replace(atom, `${atom.slice(0, 54)} 1.20${atom.slice(60)}`);
    expect(parsePdb(alternate).sites[0]!.residue?.alternateLocation).toBe("A");
    expect(parsePdb(noElement).sites.map((site) => site.element)).toEqual(parsePdb(pdb).sites.map((site) => site.element));
    expect(parsePdb(noElement).warnings.join(" ")).toMatch(/deduced from the atom names/);
    expect(() => parsePdb(badOccupancy)).toThrow(/occupancy must be between 0 and 1/i);
  });

  it("tells calcium from an alpha carbon when the element columns are missing", () => {
    const row = (record: string, name: string, residue: string) => `${record.padEnd(6)}    1 ${name} ${residue} A   1       1.000   2.000   3.000  1.00  0.00`;
    const elements = [["ATOM", " CA ", "ALA"], ["HETATM", "CA  ", " CA"], ["ATOM", "HG11", "VAL"], ["HETATM", "FE  ", "HEM"], ["ATOM", "CA  ", "GLY"], ["HETATM", "1H5'", "LIG"], ["ATOM", " D1 ", "ARG"]]
      .map(([record, name, residue]) => parsePdb(`${row(record!, name!, residue!)}\nEND\n`).sites[0]!.element);
    expect(elements).toEqual(["C", "Ca", "H", "Fe", "C", "H", "H"]);
    // The wwPDB names unknown atoms UNK in the residue UNX: not uranium.
    expect(parsePdb(`${row("ATOM", " CA ", "ALA")}\n${row("HETATM", "UNK ", "UNX")}\nEND\n`).sites).toHaveLength(1);
  });

  it("rejects malformed or absent coordinate records", () => {
    expect(() => parsePdb("HEADER    EMPTY\nEND\n")).toThrow(/no supported ATOM or HETATM/i);
    expect(() => parsePdb(pdb.replace("   0.000", "   BAD  "))).toThrow(/coordinate is invalid/i);
    expect(() => parsePdb("MODEL        1\nEND\n")).toThrow(/missing its ENDMDL/i);
  });
});

describe("short CRYST1 records", () => {
  it("reads the cell from a record that ends right after the space group", () => {
    const text = [
      "CRYST1    2.556    2.556    2.556  60.00  60.00  60.00 P 1",
      "ATOM      1 Cu   MOL     1       0.000   0.000   0.000  1.00  0.00          Cu",
      "END",
    ].join("\n");
    expect(parsePdb(text).cell?.lengths).toEqual([2.556, 2.556, 2.556]);
  });
});

describe("all-capitals element columns", () => {
  it("reads CU, FE, MG and CL as those elements, not their first letter", () => {
    const atom = (serial: number, element: string) =>
      `ATOM  ${String(serial).padStart(5)}  X   MOL     1    ${serial.toFixed(3).padStart(8)}   0.000   0.000  1.00  0.00          ${element.padStart(2)}`;
    const text = ["CU", "FE", "MG", "CL", "C"].map((element, index) => atom(index + 1, element)).join("\n");
    expect(parsePdb(text).sites.map((site) => site.element)).toEqual(["Cu", "Fe", "Mg", "Cl", "C"]);
  });
});
