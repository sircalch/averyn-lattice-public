import { describe, expect, it } from "vitest";
import { bondsByDistance } from "./bonds";
import { wholeMolecules } from "./molecules";
import { parsePoscar } from "./poscar";

const join = (text: string) => {
  const structure = parsePoscar(text, "POSCAR");
  return { structure, whole: wholeMolecules(structure, bondsByDistance(structure.sites, structure.cell, structure.pbc)) };
};
const distance = (a: readonly number[], b: readonly number[]) => Math.hypot(...a.map((value, i) => value - b[i]!));

describe("whole molecules", () => {
  it("joins a molecule cut by the cell and keeps its middle inside", () => {
    const { whole } = join("CO2 and Ar\n1\n10 0 0\n0 10 0\n0 0 10\nC O Ar\n1 2 1\nCartesian\n9.9 5 5\n8.74 5 5\n1.06 5 5\n5 1 1\n");
    const [carbon, first, second, argon] = whole.sites.map((site) => site.position);
    expect(distance(carbon!, first!)).toBeCloseTo(1.16, 9);
    expect(distance(carbon!, second!)).toBeCloseTo(1.16, 9);
    expect(carbon![0]).toBeCloseTo(9.9, 9);
    expect(argon).toEqual([5, 1, 1]);
    expect(whole.count).toBe(2);
    expect(whole.endless.size).toBe(0);
  });
  it("leaves a network that never ends as it is", () => {
    const { structure, whole } = join("NaCl\n1\n0 2.82 2.82\n2.82 0 2.82\n2.82 2.82 0\nNa Cl\n1 1\nDirect\n0 0 0\n.5 .5 .5\n");
    expect(whole.endless.size).toBe(1);
    expect(whole.sites).toEqual(structure.sites);
  });
});
