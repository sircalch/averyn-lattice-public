import { describe, expect, it } from "vitest";
import { parsePoscar } from "./poscar";
import { StructureInputError } from "./structure";

describe("bounded VASP POSCAR reader", () => {
  it("reads direct coordinates and preserves a skewed lattice", () => {
    const parsed = parsePoscar(`Halite test\n1.0\n5.64056 0 0\n0 5.64056 0\n0 0 5.64056\nNa Cl\n1 1\nDirect\n0 0 0\n0.5 0.5 0.5\n`);
    expect(parsed.format).toBe("poscar");
    expect(parsed.sites.map((site) => site.element)).toEqual(["Na", "Cl"]);
    expect(parsed.sites[1]?.fractional).toEqual([0.5, 0.5, 0.5]);
    expect(parsed.sites[1]?.position).toEqual([2.82028, 2.82028, 2.82028]);
    expect(parsed.cell?.volume).toBeCloseTo(179.459589, 5);
    expect(parsed.pbc).toEqual([true, true, true]);
  });

  it("applies a positive scale to Cartesian coordinates and cell vectors", () => {
    const parsed = parsePoscar(`Scaled\n2\n1 0 0\n0 2 0\n0 0 3\nSi\n1\nCartesian\n0.5 1 1.5\n`);
    expect(parsed.cell?.vectors).toEqual([[2, 0, 0], [0, 4, 0], [0, 0, 6]]);
    expect(parsed.sites[0]?.position).toEqual([1, 2, 3]);
    expect(parsed.sites[0]?.fractional).toEqual([0.5, 0.5, 0.5]);
  });

  it("interprets a negative scalar as a target cell volume", () => {
    const parsed = parsePoscar(`Target volume\n-64\n2 0 0\n0 2 0\n0 0 2\nC\n1\nDirect\n0 0 0\n`);
    expect(parsed.cell?.volume).toBeCloseTo(64, 12);
    expect(parsed.cell?.lengths).toEqual([4, 4, 4]);
  });

  it("applies three positive anisotropic scaling factors componentwise", () => {
    const parsed = parsePoscar(`Anisotropic\n2 3 4\n1 0 0\n0 1 0\n0 0 1\nSi\n1\nCartesian\n1 1 1\n`);
    expect(parsed.cell?.vectors).toEqual([[2, 0, 0], [0, 3, 0], [0, 0, 4]]);
    expect(parsed.sites[0]?.position).toEqual([2, 3, 4]);
  });

  it("reports selective dynamics and ignores trailing records without losing source", () => {
    const source = `Frozen\n1\n3 0 0\n0 3 0\n0 0 3\nFe O\n1 1\nSelective dynamics\nDirect\n0 0 0 F F F\n0.5 0.5 0.5 T T T\n\n0 0 0\n`;
    const parsed = parsePoscar(source, "CONTCAR");
    expect(parsed.sourceText).toBe(source);
    expect(parsed.warnings.join(" ")).toContain("Selective-dynamics flags");
    expect(parsed.warnings.join(" ")).toContain("Trailing POSCAR records");
  });

  it("fails closed on legacy counts-only species, bad flags, and invalid scale", () => {
    expect(() => parsePoscar(`Legacy\n1\n1 0 0\n0 1 0\n0 0 1\n1\nDirect\n0 0 0\n`)).toThrow(/element names are required/);
    expect(() => parsePoscar(`Bad flags\n1\n1 0 0\n0 1 0\n0 0 1\nH\n1\nSelective dynamics\nDirect\n0 0 0 X T F\n`)).toThrow(StructureInputError);
    expect(() => parsePoscar(`Bad scale\n0\n1 0 0\n0 1 0\n0 0 1\nH\n1\nDirect\n0 0 0\n`)).toThrow(/cannot be zero/);
  });
});
