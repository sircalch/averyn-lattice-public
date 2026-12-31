import { describe, expect, it } from "vitest";
import { parseCif } from "./cif";
import { comparedValues, compareMolecules, findMatches, moleculesToCompare, type Comparison, type Match } from "./compareMolecules";
import type { Vec3 } from "./structure";
import { rotated, rotationOf } from "./superpose";
import { parseXyz } from "./xyz";

const file = (atoms: readonly (readonly [string, Vec3])[], name = "m.xyz") => parseXyz(`${atoms.length}\n\n${atoms.map(([element, p]) => `${element} ${p.join(" ")}`).join("\n")}\n`, name);
const turn = rotationOf([0.5, 0.5, -0.5, 0.5]);
const moved = (p: Vec3): Vec3 => { const q = rotated(turn, p); return [q[0] + 3, q[1] - 2, q[2] + 1]; };
/** CHFClBr with a methyl group: chiral, with three hydrogens that can be taken for one another. */
const chiral: (readonly [string, Vec3])[] = [
  ["C", [0, 0, 0]], ["F", [1.35, 0, 0]], ["Cl", [-0.59, 1.67, 0]], ["Br", [-0.65, -0.92, 1.58]],
  ["C", [-0.51, -0.72, -1.25]], ["H", [-1.6, -0.72, -1.25]], ["H", [-0.15, -1.75, -1.25]], ["H", [-0.15, -0.21, -2.14]],
];
const good = (result: ReturnType<typeof findMatches>): Match => { if (typeof result === "string") throw new Error(result); return result[0]!; };

describe("comparison of molecules", () => {
  it("pairs the atoms whatever their order and place", () => {
    const [first] = moleculesToCompare(file(chiral));
    const [second] = moleculesToCompare(file([7, 3, 5, 0, 2, 6, 4, 1].map((i) => [chiral[i]![0], moved(chiral[i]![1])] as const)));
    const result = compareMolecules(first!, second!) as Comparison;
    expect(result.rmsd).toBeLessThan(1e-5);
    expect(result.rmsdAll).toBeLessThan(1e-5);
    expect([result.fitted, result.pairs.length, result.complete, result.byOrder]).toEqual([5, 8, true, false]);
    expect(comparedValues(result, true).every((value) => Math.abs(value.difference) < 1e-3)).toBe(true);
  });
  it("tells one hand from the other", () => {
    const structure = file(chiral), other = file(chiral.map(([element, p]) => [element, [-p[0], p[1], p[2]]] as const));
    expect(good(findMatches(structure, undefined, other)).comparison.rmsd).toBeGreaterThan(0.3);
    expect(good(findMatches(structure, undefined, other, true)).comparison.rmsd).toBeLessThan(1e-5);
  });
  it("finds a changed distance and compares without hydrogens if one has none", () => {
    const longer = chiral.filter(([element]) => element !== "H").map(([element, p]) => element === "F" ? [element, [1.45, 0, 0]] as const : [element, p] as const);
    const { comparison } = good(findMatches(file(chiral), undefined, file(longer)));
    expect(comparison.rmsdAll).toBeUndefined();
    const [largest] = comparedValues(comparison).filter((value) => value.kind === "distance").sort((p, q) => Math.abs(q.difference) - Math.abs(p.difference));
    expect(largest!.difference).toBeCloseTo(0.1, 5);
    expect(largest!.atoms.map((i) => comparison.pairs[i]!.a.element).sort()).toEqual(["C", "F"]);
  });
  it("takes the short way round between dihedrals", () => {
    const chain = (degrees: number) => { const t = degrees * Math.PI / 180; return file([["O", [0.5, 1.3, 0]], ["C", [0, 0, 0]], ["C", [0, 0, 1.5]], ["N", [1.4 * Math.sin(t) , 1.4 * Math.cos(t), 2]]] as const); };
    const { comparison } = good(findMatches(chain(-160), undefined, chain(170)));
    const [dihedral] = comparedValues(comparison).filter((value) => value.kind === "dihedral");
    expect(Math.abs(dihedral!.difference)).toBeCloseTo(30, 3);
  });
  it("says why two molecules cannot be compared", () => {
    expect(findMatches(file(chiral), undefined, file([["O", [0, 0, 0]], ["C", [1.2, 0, 0]]]))).toBe("atoms");
    const ether = file([["C", [0, 0, 0]], ["O", [1.4, 0, 0]], ["C", [2, 1.3, 0]]]);
    expect(findMatches(ether, undefined, file([["C", [0, 0, 0]], ["C", [1.5, 0, 0]], ["O", [2, 1.3, 0]]]))).toBe("bonds");
    expect(findMatches(ether, undefined, undefined)).toBe("alone");
  });
  it("pairs by order when a bond is lost", () => {
    const complex = (distance: number) => file([["Zn", [0, 0, 0]], ["N", [distance, 0, 0]], ["C", [distance + 1.16, 0, 0]], ["Cl", [-1.5, 1.6, 0]]]);
    const { comparison } = good(findMatches(complex(2), undefined, complex(2.9)));
    expect(comparison.byOrder).toBe(true);
    expect(comparedValues(comparison).some((value) => value.kind === "distance" && Math.abs(value.difference - 0.9) < 1e-6)).toBe(true);
  });
  it("superposes a molecule with thousands of equivalent pairings", () => {
    // Four C(CF3)3 groups on a silicon: 4!·6⁴·6¹² pairings.
    const unit = (v: Vec3): Vec3 => v.map((value) => value / Math.hypot(...v)) as unknown as Vec3;
    const tetrahedron: Vec3[] = ([[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]] as Vec3[]).map(unit);
    const add = (p: Vec3, q: Vec3, by: number): Vec3 => [p[0] + by * q[0], p[1] + by * q[1], p[2] + by * q[2]];
    const atoms: [string, Vec3][] = [["Si", [0, 0, 0]]];
    for (const arm of tetrahedron) {
      const middle = add([0, 0, 0], arm, 2.6);
      atoms.push(["C", middle]);
      for (const way of tetrahedron.filter((item) => item !== arm)) {
        const carbon = add(middle, way, -1.55);
        atoms.push(["C", carbon]);
        for (const end of tetrahedron.filter((item) => item !== way)) atoms.push(["F", add(carbon, end, 1.33)]);
      }
    }
    const neighbours = atoms.map((_, i) => i ? [] as number[] : [1, 14, 27, 40]);
    for (const centre of [1, 14, 27, 40]) { neighbours[centre] = [0, centre + 1, centre + 5, centre + 9]; for (const carbon of [1, 5, 9]) { neighbours[centre + carbon] = [centre, 1, 2, 3].map((k, n) => n ? centre + carbon + k : k); for (const f of [1, 2, 3]) neighbours[centre + carbon + f] = [centre + carbon]; } }
    const sites = file(atoms).sites;
    const order = atoms.map((_, i) => (i * 17) % atoms.length), back = new Map(order.map((i, k) => [i, k]));
    const result = compareMolecules({ sites, neighbours }, { sites: order.map((i) => ({ ...sites[i]!, position: moved(sites[i]!.position) })), neighbours: order.map((i) => neighbours[i]!.map((j) => back.get(j)!)) }) as Comparison;
    expect(result.complete).toBe(false);
    expect(result.rmsd).toBeLessThan(1e-4);
  });
  it("goes to the main position from an atom of the other one", () => {
    const text = "data_t\n_cell_length_a 12\n_cell_length_b 12\n_cell_length_c 12\n_cell_angle_alpha 90\n_cell_angle_beta 90\n_cell_angle_gamma 90\nloop_\n_symmetry_equiv_pos_as_xyz\nx,y,z\nloop_\n_atom_site_label\n_atom_site_fract_x\n_atom_site_fract_y\n_atom_site_fract_z\n_atom_site_occupancy\n_atom_site_disorder_assembly\n_atom_site_disorder_group\nC1 0.10 0.10 0.10 1 . .\nN1 0.05 0.20 0.10 1 . .\nO1A 0.20 0.10 0.10 0.7 A 1\nO1B 0.18 0.06 0.17 0.3 A 2\n";
    const crystal = parseCif(text);
    const minor = crystal.sites.find((site) => site.label.startsWith("O1B"))!;
    const { comparison } = good(findMatches(crystal, minor.id, file([["O", [1.2, 0, 0]], ["C", [0, 0, 0]], ["N", [-0.6, 1.2, 0]]])));
    expect(comparison.pairs.map((pair) => pair.a.label.slice(0, 3))).toContain("O1A");
    expect(comparison.rmsd).toBeLessThan(1e-3);
  });
  it("offers the other independent molecule of a crystal and not the symmetry copies", () => {
    const cif = (second: string) => parseCif(`data_t\n_cell_length_a 12\n_cell_length_b 12\n_cell_length_c 12\n_cell_angle_alpha 90\n_cell_angle_beta 90\n_cell_angle_gamma 90\nloop_\n_symmetry_equiv_pos_as_xyz\nx,y,z\n-x,-y,-z\nloop_\n_atom_site_label\n_atom_site_fract_x\n_atom_site_fract_y\n_atom_site_fract_z\nC1 0.10 0.10 0.10\nO1 0.20 0.10 0.10\nN1 0.05 0.20 0.10\n${second}`);
    expect(findMatches(cif(""), undefined, undefined)).toBe("alone");
    const found = findMatches(cif("C2 0.60 0.60 0.30\nO2 0.60 0.70 0.30\nN2 0.60 0.55 0.40\n"), undefined, undefined);
    expect(found).toHaveLength(1);
    expect(good(found).comparison.rmsd).toBeLessThan(1e-3);
  });
});
