import { describe, expect, it } from "vitest";
import { parseCif } from "./cif";
import { principalAxes, probabilityScale, readDisplacements } from "./displacements";
import { translateSites } from "./editing";
import { parsePdb } from "./pdb";

const cif = ({ beta = 90, operators = "x,y,z", tags = "U", values = "0.01 0.02 0.03 0 0 0", iso = "0.02" } = {}) => `data_t
_cell_length_a 5
_cell_length_b 5
_cell_length_c 8
_cell_angle_alpha 90
_cell_angle_beta ${beta}
_cell_angle_gamma 90
loop_
_symmetry_equiv_pos_as_xyz
${operators}
loop_
_atom_site_label
_atom_site_type_symbol
_atom_site_fract_x
_atom_site_fract_y
_atom_site_fract_z
_atom_site_U_iso_or_equiv
C1 C 0.1 0.2 0.3 ${iso}
H1 H 0.3 0.2 0.3 0.05
loop_
_atom_site_aniso_label
_atom_site_aniso_${tags}_11
_atom_site_aniso_${tags}_22
_atom_site_aniso_${tags}_33
_atom_site_aniso_${tags}_12
_atom_site_aniso_${tags}_13
_atom_site_aniso_${tags}_23
C1 ${values}
`;
const tensor = (text: string, id = "0:0") => readDisplacements(parseCif(text))!.get(id)!.tensor;
const close = (got: readonly number[], expected: readonly number[]) => got.forEach((value, i) => expect(value).toBeCloseTo(expected[i]!, 9));

describe("displacement ellipsoids", () => {
  it("puts the tensor of an oblique cell on Cartesian axes", () => {
    // On oblique axes an isotropic displacement has U13 = −U cos β.
    const beta = 110;
    close(tensor(cif({ beta, values: `0.02 0.02 0.02 0 ${-0.02 * Math.cos(beta * Math.PI / 180)} 0` })), [0.02, 0.02, 0.02, 0, 0, 0]);
  });
  it("turns the tensor with the symmetry operation of each image", () => {
    const text = cif({ operators: "x,y,z\n-y,x,z", values: "0.01 0.02 0.03 0.002 0 0" });
    close(tensor(text), [0.01, 0.02, 0.03, 0, 0, 0.002]);
    close(tensor(text, "0:1"), [0.02, 0.01, 0.03, 0, 0, -0.002]);
  });
  it("reads B and β as the same displacement as U", () => {
    const b = 8 * Math.PI ** 2;
    close(tensor(cif({ tags: "B", values: `${(0.01 * b).toFixed(12)} ${(0.02 * b).toFixed(12)} ${(0.03 * b).toFixed(12)} 0 0 0` })), [0.01, 0.02, 0.03, 0, 0, 0]);
    const p = 2 * Math.PI ** 2;
    close(tensor(cif({ tags: "beta", values: `${(0.01 * p / 25).toFixed(14)} ${(0.02 * p / 25).toFixed(14)} ${(0.03 * p / 64).toFixed(14)} 0 0 0` })), [0.01, 0.02, 0.03, 0, 0, 0]);
  });
  it("keeps the isotropic value of the other atoms and ignores unreadable data", () => {
    expect(readDisplacements(parseCif(cif()))!.get("1:0")).toEqual({ tensor: [0.05, 0.05, 0.05, 0, 0, 0], isotropic: true });
    expect(readDisplacements(parseCif(cif({ values: "? ? ? ? ? ?" })))).toBeUndefined();
    expect(parseCif(cif({ values: "wrong 0 0 0 0 0", iso: "none" })).sites).toHaveLength(2);
  });
  it("gives nothing once the structure is edited", () => {
    const structure = parseCif(cif());
    expect(readDisplacements(translateSites(structure, ["0:0"], [0.1, 0, 0]))).toBeUndefined();
  });
  it("reads ANISOU, and does not take the B column of a file without it", () => {
    const atom = "ATOM      1  CA  ALA A   1      11.000  12.000  13.000  1.00 20.00           C  ";
    const anisou = "ANISOU    1  CA  ALA A   1     1000   2000   3000    100    200    300       C  ";
    close(readDisplacements(parsePdb(`${atom}\n${anisou}\nEND\n`))!.values().next().value!.tensor, [0.1, 0.2, 0.3, 0.03, 0.02, 0.01]);
    expect(readDisplacements(parsePdb(`${atom}\nEND\n`))).toBeUndefined();
  });
  it("finds the principal axes, and none for a tensor that is not positive", () => {
    const { axes, rms } = principalAxes([0.02, 0.02, 0.04, 0, 0, 0.01])!;
    close(rms, [0.1, Math.sqrt(0.03), 0.2]);
    expect(Math.abs(axes[0][0] + axes[0][1])).toBeCloseTo(0, 9);
    expect(principalAxes([0.02, -0.01, 0.04, 0, 0, 0])).toBeUndefined();
    expect(principalAxes([0, 0, 0, 0, 0, 0])).toBeUndefined();
  });
  it("uses the ORTEP scale: 1.5382 for 50 %", () => {
    expect(probabilityScale(0.5)).toBeCloseTo(1.5382, 4);
    expect(probabilityScale(0.9)).toBeCloseTo(2.5003, 4);
  });
});
