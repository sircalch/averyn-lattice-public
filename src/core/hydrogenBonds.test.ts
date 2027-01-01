import { describe, expect, it } from "vitest";
import { possibleBonds } from "./disorder";
import { makeSupercell } from "./editing";
import { hydrogenBondLines, joinedMolecules } from "./hydrogenBondView";
import { hydrogenBonds, hydrogenBondsCsv, hydrogenBondTable } from "./hydrogenBonds";
import { parseCif } from "./cif";
import { wholeMolecules } from "./molecules";
import { readUncertainties } from "./uncertainties";
import { parseXyz } from "./xyz";

const xyz = (atoms: string) => parseXyz(`${atoms.trim().split("\n").length}\n\n${atoms.trim()}\n`, "m.xyz");
const names = (atoms: string, weak = false) => { const s = xyz(atoms); return hydrogenBonds(s, weak).map((bond) => [bond.donor, bond.hydrogen, bond.acceptor].map((site) => s.sites.indexOf(site) + 1).join("-")); };
const water = "O 0 0 0\nH 0.96 0 0\nH -0.24 0.93 0\n";

// A hydroxyl group and its copies on a twofold screw axis along b.
const chain = parseCif(`data_t
_cell_length_a 10
_cell_length_b 4.6
_cell_length_c 9
_cell_angle_alpha 90
_cell_angle_beta 100
_cell_angle_gamma 90
loop_
_symmetry_equiv_pos_as_xyz
x,y,z
-x,y+1/2,-z
loop_
_atom_site_label
_atom_site_fract_x
_atom_site_fract_y
_atom_site_fract_z
O1 0.0800(2) -0.1000(4) 0.0200(2)
H1 0.031 0.060 0.004
C1 0.2200(2) -0.0800(4) 0.0200(2)
`);

describe("hydrogen bonds", () => {
  it("finds the one of the water dimer and gives its geometry", () => {
    const s = xyz(`${water}O 2.9 0 0\nH 3.2 0.76 0.5\nH 3.2 -0.76 0.5`);
    const [bond, ...others] = hydrogenBonds(s);
    expect(others).toHaveLength(0);
    expect([bond!.donorHydrogen, bond!.hydrogenAcceptor, bond!.donorAcceptor, bond!.degrees].map((value) => Number(value.toFixed(3)))).toEqual([0.96, 1.94, 2.9, 180]);
  });
  it("asks for a short distance, an open angle and, for C–H, permission", () => {
    expect(names(`${water}O 3.8 0 0`)).toEqual([]);
    expect(names(`${water}O 2.0 -2.1 0`)).toEqual(["1-2-4"]);
    expect(names(`${water}O 0.9 -2.4 0`)).toEqual([]);
    expect(names("C 0 0 0\nH 1.08 0 0\nO 3.4 0 0")).toEqual([]);
    expect(names("C 0 0 0\nH 1.08 0 0\nO 3.4 0 0", true)).toEqual(["1-2-3"]);
  });
  it("does not take a nitrogen without a free electron pair as acceptor", () => {
    const flat = "\nC 3.6 1.25 0\nC 3.6 -1.25 0\n";
    expect(names(`${water}N 2.9 0 0`)).toEqual(["1-2-4"]);
    expect(names(`${water}N 2.9 0 0${flat}`)).toEqual(["1-2-4"]);
    expect(names(`${water}N 2.9 0 0\nC 3.6 1.25 0\nC 3.6 -1.25 0\nC 2.9 0 1.45`)).toEqual(["1-2-4"]);
    expect(names(`${water}N 2.9 0 0\nC 3.62 1.25 0\nC 3.62 -1.25 0\nC 1.6 0.1 0.9`)).toEqual(["1-2-4"]);
    expect(names(`${water}N 0.96 0 2\nC 2.4 0 2\nC 0.24 1.25 2\nC 0.24 -1.25 2`)).toEqual([]);
  });
  it("lists each hydrogen of a crystal once, with the operation of the acceptor", () => {
    const bonds = hydrogenBonds(chain);
    expect(bonds).toHaveLength(2);
    const { rows, independent } = hydrogenBondTable(chain, bonds);
    expect(independent).toBe(true);
    expect(rows.map((row) => [...row.labels, row.symmetry])).toEqual([["O1", "H1", "O1", "-x,y+1/2,-z"]]);
    const [header, line] = hydrogenBondsCsv(rows, readUncertainties(chain)).split("\n");
    expect(header).toBe("donor,hydrogen,acceptor,symmetry_donor,symmetry_acceptor,d_DH_angstrom,d_HA_angstrom,d_DA_angstrom,angle_DHA_degrees");
    // The hydrogen has no uncertainty: only the O···O distance does.
    expect(line).toMatch(/^O1,H1,O1,,"-x,y\+1\/2,-z",0\.\d\d,\d\.\d\d,2\.\d+\(\d+\),1\d\d$/);
  });
  it("lists every one in a structure that is no longer that of the file", () => {
    const double = makeSupercell(chain, [1, 2, 1]);
    const table = hydrogenBondTable(double, hydrogenBonds(double));
    expect([table.independent, table.rows.length]).toEqual([false, 4]);
  });
  it("brings the molecules that the bonds join, and draws only between visible atoms", () => {
    const bonds = hydrogenBonds(chain);
    const molecules = wholeMolecules(chain, possibleBonds(chain, undefined));
    const own = molecules.moleculeOf.get("0:0")!;
    const alone = molecules.sites.filter((site) => molecules.moleculeOf.get(site.id) === own);
    expect(alone).toHaveLength(3);
    expect(hydrogenBondLines(bonds, alone, (id) => id)).toHaveLength(0);
    const copies = joinedMolecules(own, molecules, bonds.map(({ points: [, hydrogen, acceptor] }) => [hydrogen, acceptor]));
    // One that accepts its hydrogen and one that gives it another.
    expect(copies).toHaveLength(6);
    const originals = new Map(copies.map((copy) => [copy.site.id, copy.original]));
    const lines = (sites: typeof alone) => hydrogenBondLines(bonds, sites, (id) => originals.get(id) ?? id);
    const all = [...alone, ...copies.map((copy) => copy.site)];
    expect(lines(all)).toHaveLength(2);
    const length = ({ from, to }: { from: readonly number[]; to: readonly number[] }) => Math.hypot(...from.map((value, i) => value - to[i]!));
    expect(length(lines(all)[0]!)).toBeCloseTo(bonds[0]!.hydrogenAcceptor, 6);
    // With hydrogens hidden the line goes from the donor.
    expect(length(lines(all.filter((site) => site.element !== "H"))[0]!)).toBeCloseTo(bonds[0]!.donorAcceptor, 6);
  });
});
