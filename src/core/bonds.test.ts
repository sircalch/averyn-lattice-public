import { describe, expect, it } from "vitest";
import { bondsByDistance } from "./bonds";
import { parseXyz } from "./xyz";

const pairs = (xyz: string) => bondsByDistance(parseXyz(xyz).sites).map(([a, b]) => [a.label, b.label].sort().join("-")).sort();

describe("bonds by distance", () => {
  it("joins metal-ligand and covalent neighbours only", () => {
    expect(pairs("4\nwater on copper\nCu 0 0 0\nO 2.0 0 0\nH 2.3 0.9 0\nH 2.3 -0.9 0\n")).toEqual(["Cu1-O2", "H3-O2", "H4-O2"]);
  });
  it("leaves the two copper centres of a binuclear site unbonded", () => {
    expect(pairs("2\nsite\nCu 0 0 0\nCu 3.4 0 0\n")).toEqual([]);
  });
});
