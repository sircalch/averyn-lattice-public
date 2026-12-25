import { describe, expect, it } from "vitest";
import { cellFromParameters, type AtomicSite, type StructureData, type Vec3 } from "./structure";
import { approximatelyEquivalent, exactIdentityKey, formulasOf, materialFromStructure, MaterialInputError } from "./materialModel";

// Synthetic test structures only: these are geometric fixtures, not calculated properties of any real material.
const FCC_CONVENTIONAL: Vec3[] = [
  [0, 0, 0],
  [0.5, 0.5, 0],
  [0.5, 0, 0.5],
  [0, 0.5, 0.5],
];

function structureFrom(
  fractionals: Vec3[],
  elements: string[],
  options: { a?: number; cell?: boolean; pbc?: [boolean, boolean, boolean]; name?: string } = {},
): StructureData {
  const a = options.a ?? 4.05;
  const cell = options.cell === false ? undefined : cellFromParameters([a, a, a], [90, 90, 90]);
  const sites: AtomicSite[] = fractionals.map((fractional, index) => {
    const position: Vec3 = cell
      ? ([0, 1, 2].map((axis) => fractional[0] * cell.vectors[0][axis]! + fractional[1] * cell.vectors[1][axis]! + fractional[2] * cell.vectors[2][axis]!) as unknown as Vec3)
      : fractional;
    return {
      id: `site-${index}`,
      label: `${elements[index]}${index + 1}`,
      element: elements[index]!,
      fractional: cell ? fractional : undefined,
      position,
    };
  });
  return {
    name: options.name ?? "synthetic-test",
    filename: "synthetic-test.cif",
    format: "cif",
    sourceText: "",
    sites,
    cell,
    pbc: options.pbc ?? [true, true, true],
    warnings: [],
    metadata: {},
  };
}

const al = (fractionals: Vec3[] = FCC_CONVENTIONAL) => structureFrom(fractionals, fractionals.map(() => "Al"));

describe("materialFromStructure", () => {
  it("derives formula, composition, atom count, volume and periodicity from the parsed structure", () => {
    const material = materialFromStructure(al());
    expect(material.formula).toBe("Al4");
    expect(material.reducedFormula).toBe("Al");
    expect(material.atomCount).toBe(4);
    expect(material.composition).toEqual([{ element: "Al", count: 4, fraction: 1 }]);
    expect(material.volumeAngstrom3).toBeCloseTo(4.05 ** 3, 9);
    expect(material.volumePerAtomAngstrom3).toBeCloseTo(4.05 ** 3 / 4, 9);
    expect(material.periodicity).toEqual([true, true, true]);
    expect(material.latticeVectors).not.toBeNull();
  });

  it("orders a Hill formula with carbon first and hydrogen second, and reduces it by the common divisor", () => {
    const material = materialFromStructure(
      structureFrom([[0, 0, 0], [0.5, 0.5, 0], [0.5, 0, 0.5], [0, 0.5, 0.5], [0.25, 0.25, 0.25], [0.75, 0.75, 0.75]], ["O", "C", "O", "C", "H", "H"], { name: "co2-like" }),
    );
    expect(material.formula).toBe("C2H2O2");
    expect(material.reducedFormula).toBe("CHO");
    expect(formulasOf(new Map([["C", 2], ["O", 4]]))).toEqual({ formula: "C2O4", reducedFormula: "CO2" });
  });

  it("reports no volume when the structure has no cell and keeps the periodicity flags as given", () => {
    const material = materialFromStructure(structureFrom([[0, 0, 0], [0.5, 0, 0]], ["He", "He"], { cell: false, pbc: [false, false, false] }));
    expect(material.volumeAngstrom3).toBeNull();
    expect(material.latticeVectors).toBeNull();
    expect(material.periodicity).toEqual([false, false, false]);
  });

  it("warns when periodic flags are set without a cell instead of inventing one", () => {
    const material = materialFromStructure(structureFrom([[0, 0, 0]], ["Cu"], { cell: false, pbc: [true, true, true] }));
    expect(material.warnings).toContain("Periodic boundary flags are set but the structure has no cell.");
    expect(material.volumeAngstrom3).toBeNull();
  });

  it("rejects structures without atoms and unknown element symbols rather than guessing", () => {
    expect(() => materialFromStructure(structureFrom([], []))).toThrow(MaterialInputError);
    expect(() => materialFromStructure(structureFrom([[0, 0, 0]], ["Xx"]))).toThrow(/Unknown element symbol/);
  });

  it("never carries calculated properties: the record has no energy, force or gap field", () => {
    const material = materialFromStructure(al());
    const keys = Object.keys(material);
    expect(keys.some((key) => /energy|force|gap|bulk/i.test(key))).toBe(false);
  });
});

describe("exact identity versus approximate equivalence", () => {
  it("gives the same exact key for the same representation listed in a different atom order", () => {
    const forward = materialFromStructure(al());
    const reversed = materialFromStructure(structureFrom([...FCC_CONVENTIONAL].reverse(), ["Al", "Al", "Al", "Al"]));
    expect(exactIdentityKey(forward)).toBe(exactIdentityKey(reversed));
  });

  it("treats a coordinate that differs only by a lattice translation as the same exact representation", () => {
    const wrapped = materialFromStructure(al([[0, 0, 0], [0.5, 0.5, 0], [0.5, 0, 0.5], [1, 0.5, 0.5]]));
    expect(exactIdentityKey(wrapped)).toBe(exactIdentityKey(materialFromStructure(al())));
  });

  it("separates exact identity from approximate equivalence for an origin shift", () => {
    const shifted = materialFromStructure(al(FCC_CONVENTIONAL.map(([x, y, z]) => [x + 0.5, y, z] as Vec3)));
    const original = materialFromStructure(al());
    expect(exactIdentityKey(shifted)).not.toBe(exactIdentityKey(original));
    const result = approximatelyEquivalent(original, shifted);
    expect(result.status).toBe("equivalent_within_tolerance");
  });

  it("accepts a small displacement under tolerance and rejects a large one", () => {
    const original = materialFromStructure(al());
    const small = materialFromStructure(al([[0.001, 0, 0], [0.5, 0.5, 0], [0.5, 0, 0.5], [0, 0.5, 0.5]]));
    const large = materialFromStructure(al([[0.25, 0, 0], [0.5, 0.5, 0], [0.5, 0, 0.5], [0, 0.5, 0.5]]));
    expect(approximatelyEquivalent(original, small).status).toBe("equivalent_within_tolerance");
    const rejected = approximatelyEquivalent(original, large);
    expect(rejected.status).toBe("different");
    expect(exactIdentityKey(small)).not.toBe(exactIdentityKey(original));
  });

  it("rejects different atom counts as different representations, with the reason named", () => {
    const primitiveLike = materialFromStructure(structureFrom([[0, 0, 0]], ["Al"]));
    const result = approximatelyEquivalent(materialFromStructure(al()), primitiveLike);
    expect(result.status).toBe("different");
    if (result.status === "different") expect(result.reasons.join(" ")).toMatch(/atom count differs/);
  });

  it("rejects a different composition even when the geometry is the same", () => {
    const cuLike = materialFromStructure(structureFrom(FCC_CONVENTIONAL, ["Cu", "Cu", "Cu", "Cu"]));
    const result = approximatelyEquivalent(materialFromStructure(al()), cuLike);
    expect(result.status).toBe("different");
  });

  it("reports undetermined geometry when one structure has no cell", () => {
    const molecule = materialFromStructure(structureFrom(FCC_CONVENTIONAL, ["Al", "Al", "Al", "Al"], { cell: false }));
    expect(approximatelyEquivalent(materialFromStructure(al()), molecule).status).toBe("undetermined");
  });

  it("does not claim exact identity for a molecule translated in space", () => {
    const base = structureFrom([[0, 0, 0], [0.1, 0, 0]], ["H", "H"], { cell: false });
    const moved = { ...base, sites: base.sites.map((site) => ({ ...site, position: [site.position[0] + 1, site.position[1], site.position[2]] as Vec3 })) };
    expect(exactIdentityKey(materialFromStructure(base))).not.toBe(exactIdentityKey(materialFromStructure(moved)));
  });
});
