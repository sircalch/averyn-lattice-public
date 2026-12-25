import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { parseXyz } from "./xyz";
import { parsePoscar } from "./poscar";
import { parsePdb } from "./pdb";
import { writePoscar } from "./poscarWriter";

const halite = `8\nHalite\nNa 0 0 0\nNa 0 2.82028 2.82028\nNa 2.82028 0 2.82028\nNa 2.82028 2.82028 0\nCl 2.82028 2.82028 2.82028\nCl 2.82028 0 0\nCl 0 2.82028 0\nCl 0 0 2.82028\n`;

describe("POSCAR writer", () => {
  it("round-trips species, positions, and cell for a fully periodic structure", () => {
    const source = `8\nLattice="5.64056 0 0 0 5.64056 0 0 0 5.64056" Properties=species:S:1:pos:R:3 pbc="T T T"\nNa 0 0 0\nNa 0 2.82028 2.82028\nNa 2.82028 0 2.82028\nNa 2.82028 2.82028 0\nCl 2.82028 2.82028 2.82028\nCl 2.82028 0 0\nCl 0 2.82028 0\nCl 0 0 2.82028\n`;
    const original = parseXyz(source, "halite.extxyz");
    const exported = writePoscar(original);
    const reopened = parsePoscar(exported.content, exported.filename);
    expect(reopened.sites.map((site) => site.element)).toEqual(original.sites.map((site) => site.element));
    expect(reopened.sites.map((site) => site.position)).toEqual(original.sites.map((site) => site.position));
    expect(reopened.cell?.vectors).toEqual(original.cell?.vectors);
    expect(reopened.pbc).toEqual([true, true, true]);
    expect(exported.filename).toBe("halite.POSCAR");
  });

  it("groups interleaved sites by first-seen species and reports that reordering", () => {
    const source = `3\nLattice="4 0 0 0 4 0 0 0 4" Properties=species:S:1:pos:R:3 pbc="T T T"\nCl 0 0 0\nNa 1 1 1\nCl 2 2 2\n`;
    const exported = writePoscar(parseXyz(source));
    const reopened = parsePoscar(exported.content);
    expect(reopened.sites.map((site) => site.element)).toEqual(["Cl", "Cl", "Na"]);
    expect(exported.losses.join(" ")).toContain("grouped by element");
  });

  it("rejects structures without a cell or full three-axis periodicity", () => {
    expect(() => writePoscar(parseXyz(halite))).toThrow(/requires a unit cell/);
    const partial = parseXyz(`1\nLattice="4 0 0 0 4 0 0 0 8" Properties=species:S:1:pos:R:3 pbc="T T F"\nSi 0 0 0\n`);
    expect(() => writePoscar(partial)).toThrow(/all three axes/);
  });

  it("reports explicit connectivity as lost when exporting a periodic PDB structure", () => {
    const pdb = readFileSync("fixtures/pdb-water.pdb", "utf8");
    const exported = writePoscar(parsePdb(pdb));
    expect(exported.losses.join(" ")).toMatch(/Explicit atom connectivity and molecular bond orders are not represented/i);
  });

  it("reports explicit isotope mass numbers as lost in POSCAR", () => {
    const source = `1\nLattice="4 0 0 0 4 0 0 0 4" Properties=species:S:1:pos:R:3 pbc="T T T"\nCu 0 0 0\n`;
    const structure = parseXyz(source);
    const labeled = { ...structure, sites: [{ ...structure.sites[0]!, isotopeMassNumber: 65 }] };
    expect(writePoscar(labeled).losses.join(" ")).toMatch(/isotope mass numbers are not represented/i);
  });
});
