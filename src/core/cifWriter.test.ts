import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseCif } from "./cif";
import { writeCif } from "./cifWriter";
import { cellFromParameters, fractionalToCartesian, type StructureData, type Vec3 } from "./structure";
import { parseXyz } from "./xyz";

const cell = cellFromParameters([4, 5, 6], [80, 95, 110]);
const build = (extra: Partial<StructureData> = {}, coordinates: readonly Vec3[] = [[0.1, 0.2, 0.3], [0.6, 0.55, 0.9]]): StructureData => ({
  name: "Prueba d'été.cif", filename: "a.cif", format: "cif", sourceText: "", cell, pbc: [true, true, true], warnings: [], metadata: {},
  sites: coordinates.map((fractional, index) => ({ id: String(index), label: `x ${index}`, element: index ? "O" : "Fe", position: fractionalToCartesian(fractional, extra.cell ?? cell) })),
  ...extra,
});

function distances(structure: StructureData): number[] {
  const values: number[] = [];
  structure.sites.forEach((left, i) => structure.sites.slice(i + 1).forEach((right) => values.push(Math.hypot(...left.position.map((value, axis) => value - right.position[axis]!)))));
  return values;
}

describe("CIF export", () => {
  it("reopens with the same cell, elements and positions", () => {
    const source = build();
    const output = writeCif(source);
    const reopened = parseCif(output.content, output.filename);
    expect(output.filename).toBe("Prueba d'été.cif");
    expect(/^[\x20-\x7e\n]*$/.test(output.content)).toBe(true);
    expect(reopened.sites.map((site) => [site.label, site.element])).toEqual([["Fe1", "Fe"], ["O1", "O"]]);
    reopened.sites.forEach((site, index) => site.position.forEach((value, axis) => expect(value).toBeCloseTo(source.sites[index]!.position[axis]!, 6)));
    expect(reopened.cell!.volume).toBeCloseTo(cell.volume, 6);
    expect(reopened.warnings).toEqual([]);
  });

  it("keeps occupancies and hydrogen isotopes", () => {
    const base = build();
    const source = build({ sites: [{ ...base.sites[0]!, occupancy: 0.75 }, { ...base.sites[0]!, id: "b", element: "Ni", occupancy: 0.25 }, { ...base.sites[1]!, element: "H", isotopeMassNumber: 2 }] });
    const reopened = parseCif(writeCif(source).content);
    expect(reopened.sites.map((site) => [site.element, site.occupancy, site.isotopeMassNumber])).toEqual([["Fe", 0.75, undefined], ["Ni", 0.25, undefined], ["H", 1, 2]]);
    expect(writeCif(source).content).toContain("_chemical_formula_sum 'Fe0.75 H Ni0.25'");
  });

  it("does not write the mirror image of a left-handed cell", () => {
    const left = { ...cell, vectors: [cell.vectors[1], cell.vectors[0], cell.vectors[2]] as const };
    const source = build({ cell: left }, [[0.1, 0.2, 0.3], [0.3, 0.25, 0.35], [0.2, 0.5, 0.45], [0.15, 0.3, 0.6]]);
    const reopened = parseCif(writeCif(source).content);
    // Undo the wrap into the cell: the inversion of the axes puts every coordinate in the opposite cell.
    const unwrapped = { ...reopened, sites: reopened.sites.map((site) => ({ ...site, position: fractionalToCartesian(site.fractional!.map((value) => value - 1) as unknown as Vec3, reopened.cell!) })) };
    distances(unwrapped).forEach((value, index) => expect(value).toBeCloseTo(distances(source)[index]!, 6));
    const handedness = (structure: StructureData) => {
      const [o, a, b, c] = structure.sites.map((site) => site.position);
      const [u, v, w] = [a!, b!, c!].map((point) => point.map((value, axis) => value - o![axis]!));
      return Math.sign(u![0]! * (v![1]! * w![2]! - v![2]! * w![1]!) - u![1]! * (v![0]! * w![2]! - v![2]! * w![0]!) + u![2]! * (v![0]! * w![1]! - v![1]! * w![0]!));
    };
    expect(handedness(unwrapped)).toBe(handedness(source));
  });

  it("writes the expanded cell of a symmetric CIF", () => {
    const halite = parseCif(readFileSync("fixtures/cod-9008678.cif", "utf8"));
    const reopened = parseCif(writeCif(halite).content);
    expect(reopened.sites).toHaveLength(8);
    expect(reopened.metadata.spaceGroup).toBe("P 1");
  });

  it("refuses a structure without a cell or with invalid values", () => {
    expect(() => writeCif(parseXyz("1\nx\nH 0 0 0\n"))).toThrow(/unit cell/);
    expect(() => writeCif(build({ sites: [] }))).toThrow(/between 1/);
    expect(() => writeCif(build({}, [[Number.NaN, 0, 0]]))).toThrow(/finite/);
  });
});
