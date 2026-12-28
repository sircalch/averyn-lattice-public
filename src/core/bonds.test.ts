import { describe, expect, it } from "vitest";
import { bondsByDistance } from "./bonds";
import { parseXyz } from "./xyz";

const pairs = (xyz: string) => bondsByDistance(parseXyz(xyz).sites).map(([a, b]) => [a.label, b.label].sort().join("-")).sort();

describe("bonds by distance", () => {
  it("joins metal-ligand and covalent neighbours only", () => {
    expect(pairs("4\nwater on copper\nCu 0 0 0\nO 2.0 0 0\nH 2.3 0.9 0\nH 2.3 -0.9 0\n")).toEqual(["Cu1-O2", "H3-O2", "H4-O2"]);
  });
  it("finds neighbours across a periodic boundary once", () => {
    const { sites, cell, pbc } = parseXyz('2\nLattice="10 0 0 0 10 0 0 0 10" pbc="T T T"\nO 0.2 5 5\nH 9.3 5 5\n');
    expect(bondsByDistance(sites)).toEqual([]);
    const bonds = bondsByDistance(sites, cell, pbc);
    expect(bonds).toHaveLength(1);
    expect(bonds[0]![2]).toEqual([-10, 0, 0]);
  });
  it("joins an atom to its own image in a one-atom cell, once per direction", () => {
    const { sites, cell, pbc } = parseXyz('1\nLattice="2.5 0 0 0 9 0 0 0 9" pbc="T T T"\nCu 0 0 0\n');
    expect(bondsByDistance(sites, cell, pbc).map((bond) => bond[2])).toEqual([[2.5, 0, 0]]);
  });
  it("leaves the two copper centres of a binuclear site unbonded", () => {
    expect(pairs("2\nsite\nCu 0 0 0\nCu 3.4 0 0\n")).toEqual([]);
  });
});
