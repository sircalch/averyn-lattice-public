import { describe, expect, it } from "vitest";
import { parseCif } from "./cif";
import { makeSupercell } from "./editing";
import { flatRings, hydrogenRingsCsv, hydrogenRingTexts, ringContacts, ringLines, ringTable, stackingCsv, stackingTexts } from "./rings";
import type { Vec3 } from "./structure";
import { readUncertainties } from "./uncertainties";
import { parseXyz } from "./xyz";

const hexagon = (radius: number) => [0, 1, 2, 3, 4, 5].map((i): Vec3 => [radius * Math.cos(i * Math.PI / 3), radius * Math.sin(i * Math.PI / 3), 0]);
const benzene = (place: (point: Vec3) => Vec3 = (point) => point) => [...hexagon(1.39).map((p) => ["C", ...place(p)]), ...hexagon(2.47).map((p) => ["H", ...place(p)])];
const xyz = (atoms: (string | number)[][]) => parseXyz(`${atoms.length}\n\n${atoms.map((atom) => atom.join(" ")).join("\n")}\n`, "m.xyz");

const graphite = parseCif(`data_g
_cell_length_a 2.461(1)
_cell_length_b 2.461(1)
_cell_length_c 6.708(2)
_cell_angle_alpha 90
_cell_angle_beta 90
_cell_angle_gamma 120
loop_
_symmetry_equiv_pos_as_xyz
x,y,z
-x,-y,z+1/2
loop_
_atom_site_label
_atom_site_type_symbol
_atom_site_fract_x
_atom_site_fract_y
_atom_site_fract_z
C1 C 0 0 0.25
C2 C 0.333333 0.666667 0.25
`);

// A flat ring in a cell with an inversion centre; its plane is perpendicular to c.
const crystal = parseCif(`data_t
_cell_length_a 9.000(2)
_cell_length_b 10.000(2)
_cell_length_c 7.000(1)
_cell_angle_alpha 90
_cell_angle_beta 90
_cell_angle_gamma 90
loop_
_symmetry_equiv_pos_as_xyz
x,y,z
-x,-y,-z
loop_
_atom_site_label
_atom_site_fract_x
_atom_site_fract_y
_atom_site_fract_z
${hexagon(1.39).map(([x, y], i) => `C${i + 1} ${((x + 0.6) / 9).toFixed(5)}(20) ${((y + 0.4) / 10).toFixed(5)}(20) 0.25000(20)`).join("\n")}
`);

describe("flat rings", () => {
  it("finds each ring once and leaves out puckered, saturated and large ones", () => {
    expect(flatRings(xyz(benzene()))).toHaveLength(1);
    const naphthalene = [[0, 0.7], [0, -0.7], [1.21, 1.4], [1.21, -1.4], [-1.21, 1.4], [-1.21, -1.4], [2.42, 0.7], [2.42, -0.7], [-2.42, 0.7], [-2.42, -0.7]];
    expect(flatRings(xyz(naphthalene.map(([x, y]) => ["C", x!, y!, 0])))).toHaveLength(2);
    expect(flatRings(xyz(hexagon(1.45).map(([x, y], i) => ["C", x, y, i % 2 ? 0.25 : -0.25])))).toHaveLength(0);
    expect(flatRings(xyz(hexagon(1.5).flatMap(([x, y]) => [["C", x, y, 0], ["H", x * 1.3, y * 1.3, 0.9], ["H", x * 1.3, y * 1.3, -0.9]])))).toHaveLength(0);
  });
  it("takes the carbon ring of a sandwich compound, whose metal is not a neighbour", () => {
    const ring = (z: number) => [0, 1, 2, 3, 4].flatMap((i) => [["C", 1.21], ["H", 2.3]].map(([element, r]) => [element!, Number(r) * Math.cos(i * 2 * Math.PI / 5), Number(r) * Math.sin(i * 2 * Math.PI / 5), z]));
    // The two rings of one molecule are not stacked, but that of the next molecule is.
    const { rings, stacked } = ringContacts(xyz([["Fe", 0, 0, 0], ...ring(1.65), ...ring(-1.65), ...ring(5.05)]));
    expect([rings.length, stacked.length]).toEqual([3, 1]);
    expect(stacked[0]!.distance).toBeCloseTo(3.4, 6);
  });
  it("follows a layer across the faces of a cell smaller than a ring", () => {
    const contacts = ringContacts(graphite);
    expect(contacts.rings).toHaveLength(2);
    // Each ring has three others 1.42 Å aside, and three 2.84 Å aside, in the layer above and in the one below.
    expect(contacts.stacked).toHaveLength(12);
    for (const row of contacts.stacked) {
      expect(row.separations[0]).toBeCloseTo(3.354, 3);
    }
    const asides = ringTable(graphite, contacts).stacked.map((row) => stackingTexts(row, undefined).offsets[0]);
    expect(asides).toEqual(["1.421", "2.842"]);
  });
});

describe("contacts between rings", () => {
  const above = (x: number, z: number) => benzene(([px, py]) => [px + x, py, z]);
  it("measures a shifted stack", () => {
    const { stacked, hydrogens } = ringContacts(xyz([...benzene(), ...above(1.5, 3.4)]));
    expect(hydrogens).toHaveLength(0);
    expect(stacked).toHaveLength(1);
    const texts = stackingTexts(stacked[0]!, undefined);
    expect(texts).toEqual({ distance: Math.hypot(1.5, 3.4).toFixed(3), degrees: "0.0", separations: ["3.400", "3.400"], offsets: ["1.500", "1.500"] });
  });
  it("counts once a ring whose centre is on a face of the cell", () => {
    for (let i = 0; i < 40; i += 1) {
      const at = (i - 20) * 5e-5;
      const lattice = benzene(([x, y, z]) => [x + 3 + at, y + 5, z + at]).slice(0, 6).map(([element, ...position]) => `${element} ${position.join(" ")}`);
      const cell = parseXyz(`6\nLattice="6 0 0 0 9 0 0 0 7" Properties=species:S:1:pos:R:3 pbc="T T T"\n${lattice.join("\n")}\n`, "m.extxyz");
      expect(flatRings(cell)).toHaveLength(1);
    }
  });
  it("leaves out rings that are far, aside or alternatives of each other", () => {
    for (const [x, z] of [[0, 4.6], [3.4, 2.9], [0.2, 1.2]] as const) expect(ringContacts(xyz([...benzene(), ...above(x, z)])).stacked).toHaveLength(0);
  });
  it("finds a hydrogen that points at a ring", () => {
    const upright = hexagon(1.39).map(([x, y]): Vec3 => [y, 0, x + 5.1]).map((p) => ["C", ...p]);
    const hydrogensUp = hexagon(2.47).map(([x, y]): Vec3 => [y, 0, x + 5.1]).map((p) => ["H", ...p]);
    const { stacked, hydrogens } = ringContacts(xyz([...benzene(), ...upright, ...hydrogensUp]));
    expect(stacked).toHaveLength(0);
    expect(hydrogens).toHaveLength(1);
    expect(hydrogenRingTexts(hydrogens[0]!, undefined)).toEqual(["2.63", "3.710", "2.63", "180"]);
  });
  it("gives the contacts of a crystal once, with their operation and uncertainties", () => {
    const contacts = ringContacts(crystal);
    const table = ringTable(crystal, contacts);
    expect(table.independent).toBe(true);
    expect(table.rings.map(({ name, atoms }) => [name, atoms.length, atoms[0]])).toEqual([["Cg1", 6, "C1"]]);
    // Two inversion centres, above and below, at the same distance: one row.
    expect(contacts.stacked).toHaveLength(2);
    expect(table.stacked).toHaveLength(1);
    const [row] = table.stacked;
    expect(row!.symmetry).toMatch(/^-x,-y,-z(\+1)?$/);
    const texts = stackingTexts(row!, readUncertainties(crystal));
    // Each centroid coordinate is uncertain by σ/√6, and the inversion doubles it.
    const su = Math.hypot(2 * 0.0002 * 7 / Math.sqrt(6) * 3.5 / 3.786, 0.0005 * 3.5 / 3.786, 2 * 0.0002 * 9 / Math.sqrt(6) * 1.2 / 3.786, 2 * 0.0002 * 10 / Math.sqrt(6) * 0.8 / 3.786);
    expect(texts.distance).toBe(`3.7855(${Math.round(su * 1e4)})`);
    expect(texts.degrees).toBe("0.0");
    expect(stackingCsv(table, undefined).split("\n")[1]).toMatch(/^Cg1,Cg1,"-x,-y,-z(\+1)?",3\.78[56],0\.0,3\.500,3\.500,1\.44\d,1\.44\d,C1 C\d /);
  });
  it("lists every contact of a structure that is no longer that of the file, and draws those that are whole", () => {
    const double = makeSupercell(crystal, [1, 1, 2]);
    const contacts = ringContacts(double);
    const table = ringTable(double, contacts);
    expect([table.independent, table.rings.length, table.stacked.length]).toEqual([false, 4, 4]);
    expect(hydrogenRingsCsv(table, undefined).trim().split("\n")).toHaveLength(1);
    const { first, second } = contacts.stacked[0]!;
    const sites = [...first.points, ...second.points].map((point, i) => ({ ...first.sites[0]!, id: `d${i}`, position: point.position }));
    const ids = new Map([...first.points, ...second.points].map((point, i) => [`d${i}`, point.id]));
    expect(ringLines({ ...contacts, stacked: contacts.stacked.slice(0, 1) }, sites, (id) => ids.get(id) ?? id)).toEqual([{ from: first.centre, to: second.centre }]);
    expect(ringLines(contacts, sites.slice(1), (id) => ids.get(id) ?? id)).toEqual([]);
  });
});
