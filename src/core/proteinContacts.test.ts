import { describe, expect, it } from "vitest";
import { compareProteinContactMaps, compareProteinPairDistances } from "./proteinContacts";

describe("protein Cα contact-map differences", () => {
  it("classifies non-periodic contacts on corresponding-pair ordinals and includes the cutoff boundary", () => {
    const a = [[0, 0, 0], [3, 0, 0], [0, 4, 0]] as const;
    const b = [[0, 0, 0], [0, 0, 5], [0, 3, 0]] as const;

    expect(compareProteinContactMaps(a, b, 4)).toEqual([
      { i: 0, j: 1, classification: "a-only" },
      { i: 0, j: 2, classification: "shared" },
    ]);
  });

  it("excludes self-pairs and pairs outside the cutoff", () => {
    expect(compareProteinContactMaps([[0, 0, 0]], [[0, 0, 0]], 8)).toEqual([]);
    expect(compareProteinContactMaps([[0, 0, 0], [8.001, 0, 0]], [[0, 0, 0], [9, 0, 0]], 8)).toEqual([]);
  });

  it("rejects mismatched correspondence arrays and invalid cutoffs", () => {
    expect(() => compareProteinContactMaps([[0, 0, 0]], [], 8)).toThrow(/equal-length corresponding/);
    expect(() => compareProteinContactMaps([], [], Number.NaN)).toThrow(/finite non-negative/);
    expect(() => compareProteinContactMaps([], [], -1)).toThrow(/finite non-negative/);
  });
});

describe("protein Cα pair-distance differences", () => {
  it("reports signed direct pair-distance changes on matched-pair ordinals", () => {
    const a = [[0, 0, 0], [3, 0, 0], [0, 4, 0]] as const;
    const b = [[0, 0, 0], [0, 0, 5], [0, 3, 0]] as const;

    const differences = compareProteinPairDistances(a, b);
    expect(differences.map(({ i, j }) => [i, j])).toEqual([[0, 1], [0, 2], [1, 2]]);
    expect(differences.map(({ distanceA }) => distanceA)).toEqual([3, 4, 5]);
    expect(differences.slice(0, 2).map(({ distanceB }) => distanceB)).toEqual([5, 3]);
    expect(differences[0]?.deltaAminusB).toBe(-2);
    expect(differences[1]?.deltaAminusB).toBe(1);
    expect(differences[2]?.distanceB).toBeCloseTo(Math.sqrt(34), 14);
    expect(differences[2]?.deltaAminusB).toBeCloseTo(5 - Math.sqrt(34), 14);
  });

  it("is invariant to rigid translation and rejects mismatched coordinate pairs", () => {
    const original = [[0, 0, 0], [3, 0, 0], [0, 4, 0]] as const;
    const rotatedAndTranslated = original.map(([x, y, z]) => [-y + 10, x - 7, z + 2] as const);
    expect(compareProteinPairDistances(original, rotatedAndTranslated).map(({ deltaAminusB }) => deltaAminusB)).toEqual([0, 0, 0]);
    expect(() => compareProteinPairDistances([[0, 0, 0]], [])).toThrow(/equal-length corresponding/);
  });
});
