import { describe, expect, it } from "vitest";
import { distancesCsv, anglesCsv } from "./coordination";
import { parseCif } from "./cif";
import { translateSites } from "./editing";
import type { StructureData, Vec3 } from "./structure";
import { measurementText, readUncertainties, withUncertainty } from "./uncertainties";

const crystal = (atoms: string, { cell = ["10", "10", "10", "90", "90", "90"], operators = "x,y,z", flags = false } = {}) => parseCif(`data_t
${["length_a", "length_b", "length_c", "angle_alpha", "angle_beta", "angle_gamma"].map((tag, i) => `_cell_${tag} ${cell[i]}`).join("\n")}
loop_
_symmetry_equiv_pos_as_xyz
${operators}
loop_
_atom_site_label
_atom_site_fract_x
_atom_site_fract_y
_atom_site_fract_z
${flags ? "_atom_site_refinement_flags\n" : ""}${atoms}
`);
const at = (s: StructureData, id: string, shift: Vec3 = [0, 0, 0]) => {
  const { position } = s.sites.find((site) => site.id === id)!;
  return { id, position: position.map((value, i) => value + shift[i]!) as unknown as Vec3 };
};
const su = (s: StructureData, ...ids: string[]) => readUncertainties(s)!(ids.map((id) => at(s, id)));

describe("uncertainties of distances and angles", () => {
  it("adds the uncertainties of both atoms and of the cell along the bond", () => {
    const atoms = "C1 0.100(1) 0.2000(9) 0\nO1 0.300(2) 0.2000(9) 0";
    expect(su(crystal(atoms), "0:0", "1:0")).toBeCloseTo(10 * Math.hypot(0.001, 0.002), 9);
    expect(su(crystal(atoms, { cell: ["10.00(5)", "10", "10", "90", "90", "90"] }), "0:0", "1:0")).toBeCloseTo(Math.hypot(0.01, 0.02, 0.2 * 0.05), 9);
  });
  it("counts an atom and its image as one, not as two independent atoms", () => {
    const s = crystal("C1 0.100(1) 0 0.2", { operators: "x,y,z\n-x,-y,-z" });
    expect(readUncertainties(s)!([at(s, "0:0"), { id: "0:1", position: [-1, 0, -2] }])).toBeCloseTo(2 * 0.01 * 1 / Math.sqrt(5), 9);
    // A translation of the lattice depends only on the cell.
    expect(readUncertainties(s)!([at(s, "0:0"), at(s, "0:0", [10, 0, 0])])).toBe(0);
  });
  it("moves the coordinates of a special position together", () => {
    const s = crystal("C1 0.100(1) 0.100(1) 0\nO1 0 0 0", { operators: "x,y,z\ny,x,z\n-x,-y,-z\n-y,-x,-z" });
    expect(su(s, "0:0", "1:0")).toBeCloseTo(Math.SQRT2 * 0.01, 9);
  });
  it("ties the axes of a cubic cell, where atoms fixed by symmetry have no error of their own", () => {
    const s = crystal("Cs1 0 0 0\nCl1 0.5 0.5 0.5\nC1 0.200(1) 0 0", { cell: ["5.000(5)", "5.000(5)", "5.000(5)", "90", "90", "90"], operators: "x,y,z\nz,x,y\ny,z,x\n-x,-y,-z\n-z,-x,-y\n-y,-z,-x\n-x,-y,z\n-x,y,-z\nx,-y,-z\nx,y,-z\nx,-y,z\n-x,y,z\n-z,-x,y\n-z,x,-y\nz,-x,-y\nz,x,-y\nz,-x,y\n-z,x,y\n-y,-z,x\n-y,z,-x\ny,-z,-x\ny,z,-x\ny,-z,x\n-y,z,x" });
    expect(su(s, "0:0", "1:0")).toBeCloseTo(Math.sqrt(3) / 2 * 0.005, 9);
  });
  it("gives the same error in every direction of an oblique cell", () => {
    const beta = 120;
    const [x, y, z] = [0.01 / (8 * Math.sin(beta * Math.PI / 180)), 0.01 / 10, 0.01 / (6 * Math.sin(beta * Math.PI / 180))].map((value) => `(${Math.round(value * 1e8)})`);
    const line = (name: string, p: Vec3) => `${name} ${p[0].toFixed(8)}${x} ${p[1].toFixed(8)}${y} ${p[2].toFixed(8)}${z}`;
    for (const end of [[0.3, 0.1, 0.1], [0.1, 0.1, 0.3], [0.3, 0.2, 0.3], [0.3, 0.1, 0]] as Vec3[]) {
      expect(su(crystal(`${line("C1", [0.1, 0.1, 0.1])}\n${line("O1", end)}`, { cell: ["8", "10", "6", "90", "120", "90"] }), "0:0", "1:0")).toBeCloseTo(0.01 * Math.SQRT2, 6);
    }
  });
  it("propagates to angles and dihedrals", () => {
    const s = crystal("C1 0.1 0 0.000(1)\nC2 0 0 0.000(1)\nC3 0 0.1 0.000(1)\nC4 0 0.100(1) 0.100(1)");
    const degree = 180 / Math.PI;
    // Nothing moves in the plane of the first three atoms.
    expect(su(s, "0:0", "1:0", "2:0")).toBeCloseTo(0, 6);
    // The first atom leaves the plane by 0.01 Å at 1 Å from the axis; so does the second, and the fourth moves along the axis.
    expect(su(s, "0:0", "1:0", "2:0", "3:0")).toBeCloseTo(0.01 * Math.SQRT2 * degree, 3);
    expect(su(s, "1:0", "2:0", "3:0")).toBeCloseTo(degree * Math.hypot(0.01, 0.01, 0.01), 3);
  });
  it("says nothing about atoms placed by geometry, atoms on a line or edited structures", () => {
    const s = crystal("C1 0.100(1) 0 0 .\nH1 0.2 0 0 R\nC2 0.100(1) 0.1 0 G\nC3 0.100(1) 0.2 0 G\nC4 0.100(1) 0.3 0.1 .", { flags: true });
    expect(su(s, "0:0", "1:0")).toBeUndefined();
    expect(su(s, "2:0", "3:0")).toBeUndefined();
    expect(su(s, "0:0", "2:0")).toBeCloseTo(0, 9);
    expect(su(s, "0:0", "2:0", "3:0")).toBeUndefined();
    expect(readUncertainties(translateSites(s, ["0:0"], [0.1, 0, 0]))).toBeUndefined();
    expect(readUncertainties(crystal("C1 0.1 0 0\nC2 0.2 0 0"))).toBeUndefined();
  });
  it("writes them as journals do", () => {
    expect(withUncertainty(1.52341, 0.00123, 3)).toBe("1.5234(12)");
    expect(withUncertainty(1.52341, 0.0041, 3)).toBe("1.523(4)");
    expect(withUncertainty(1.52341, 0.0196, 3)).toBe("1.52(2)");
    expect(withUncertainty(120.4, 23, 2)).toBe("120(23)");
    expect(withUncertainty(2.5, 0, 3)).toBe("2.500");
    expect(withUncertainty(2.5, undefined, 3)).toBe("2.500");
    const flat = [[1, 0, 0], [0, 0, 0], [0, 1, 0], [-1, 1, -0.00001]].map((position, i) => ({ id: `${i}`, position: position as unknown as Vec3 }));
    expect(measurementText(flat, undefined, 1)).toBe("180.0°");
    expect(measurementText(flat, () => 0.3, 1)).toBe("180.0(3)°");
    expect(measurementText(flat.slice(0, 2), () => 0.004, 3)).toBe("1.000(4) Å");
  });
  it("adds a column to the tables only when the file has uncertainties", () => {
    const s = crystal("C1 0.100(1) 0 0\nC2 0.2500 0.000(1) 0\nC3 0.1 0.150(1) 0");
    expect(distancesCsv(s, [0], undefined, readUncertainties(s)).split(/\r?\n/).slice(0, 2)).toEqual(["atom_1,element_1,atom_2,element_2,cell_2,distance_angstrom,distance_su,occupancy_1,occupancy_2", "C1,C,C2,C,,1.5000,0.01000,1,1"]);
    expect(anglesCsv(s, [0], undefined, readUncertainties(s))).toMatch(/angle_su\r?\nC2,,C1,C3,,90\.000,0\.5402/);
    expect(distancesCsv(s, [0])).not.toContain("_su");
  });
});
