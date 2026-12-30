import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseCif } from "./cif";
import { writePrimitiveCif, writeSymmetricCif } from "./cifWriter";
import { cellFromParameters, fractionalToCartesian, type StructureData, type Vec3 } from "./structure";
import { findSymmetry } from "./symmetryFinder";
import { parseXyz } from "./xyz";

const read = (name: string) => parseXyz(readFileSync(`fixtures/${name}`, "utf8"), name);
function crystal(lengths: Vec3, angles: Vec3, atoms: readonly (readonly [string, number, number, number])[]): StructureData {
  const cell = cellFromParameters(lengths, angles);
  return { name: "x", filename: "x.cif", format: "cif", sourceText: "", warnings: [], metadata: {}, pbc: [true, true, true], cell,
    sites: atoms.map(([element, ...fractional], index) => ({ id: String(index), label: element, element, position: fractionalToCartesian(fractional, cell) })) };
}

describe("space group found from the atoms", () => {
  it("recognises well-known crystals, also from their primitive cell", () => {
    expect(findSymmetry(read("halite.extxyz"))).toMatchObject({ number: 225, symbol: "Fm-3m" });
    const silicon = findSymmetry(read("si-diamond-primitive.extxyz"))!;
    expect(silicon).toMatchObject({ number: 227, symbol: "Fd-3m" });
    expect(silicon.unique.map((site) => site.multiplicity)).toEqual([8]);
    expect(silicon.parameters.lengths[0]).toBeCloseTo(5.43, 1);
    expect(silicon.primitive.sites).toHaveLength(2);
  });
  it("tells a screw axis from its mirror image", () => {
    const helix = (sign: number) => findSymmetry(crystal([5, 5, 9], [90, 90, 90], [0, 1, 2, 3].flatMap((n) => {
      const angle = (n * Math.PI) / 2, turn = (x: number, y: number) => [Math.round(Math.cos(angle)) * x - Math.round(Math.sin(angle)) * y, Math.round(Math.sin(angle)) * x + Math.round(Math.cos(angle)) * y] as const;
      return [["Fe", ...turn(0.21, 0.08), 0.1 + (sign * n) / 4], ["O", ...turn(0.37, 0.29), 0.23 + (sign * n) / 4]] as [string, number, number, number][];
    })))!;
    expect(helix(1).symbol).toBe("P41");
    expect(helix(-1).symbol).toBe("P43");
  });
  it("depends on the tolerance and on the occupancies", () => {
    const shifted = crystal([4, 4, 4], [90, 90, 90], [["Cs", 0, 0, 0], ["Cl", 0.5, 0.5, 0.505]]);
    expect(findSymmetry(shifted, 0.001)!.symbol).toBe("P4mm");
    expect(findSymmetry(shifted, 0.1)!.symbol).toBe("Pm-3m");
    const iron = crystal([4, 4, 4], [90, 90, 90], [["Fe", 0, 0, 0], ["Fe", 0.5, 0.5, 0.5]]);
    expect(findSymmetry(iron)!.symbol).toBe("Im-3m");
    expect(findSymmetry({ ...iron, sites: iron.sites.map((site, index) => (index ? { ...site, occupancy: 0.5 } : site)) })!.symbol).toBe("Pm-3m");
  });
  it("gives no group without a crystal or with atoms on top of each other", () => {
    const halite = read("halite.extxyz");
    expect(findSymmetry({ ...halite, pbc: [true, true, false] })).toBeUndefined();
    expect(findSymmetry(crystal([4, 4, 4], [90, 90, 90], [["Fe", 0, 0, 0], ["Fe", 0, 0, 0]]))).toBeUndefined();
  });
  it("writes files that reopen with every atom", () => {
    const halite = read("halite.extxyz");
    const symmetry = findSymmetry(halite)!;
    const output = writeSymmetricCif(halite, symmetry);
    expect(output.filename).toMatch(/-Fm-3m\.cif$/);
    const reopened = parseCif(output.content, output.filename);
    expect(reopened.sites).toHaveLength(8);
    expect(reopened.metadata.spaceGroup).toBe("Fm-3m");
    expect(findSymmetry(reopened)!.number).toBe(225);
    const primitive = parseCif(writePrimitiveCif(halite, symmetry).content, "p.cif");
    expect(primitive.sites).toHaveLength(2);
    expect(findSymmetry(primitive)!.number).toBe(225);
  });
});
