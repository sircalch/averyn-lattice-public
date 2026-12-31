import { describe, expect, it } from "vitest";
import { parseCif } from "./cif";
import { mainAlternative, possibleBonds, readDisorder } from "./disorder";
import { translateSites } from "./editing";

const cif = (rows: readonly string[], operators = "x,y,z") => `data_t
_cell_length_a 10
_cell_length_b 10
_cell_length_c 10
_cell_angle_alpha 90
_cell_angle_beta 90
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
_atom_site_occupancy
_atom_site_disorder_assembly
_atom_site_disorder_group
${rows.join("\n")}
`;
const read = (rows: readonly string[], operators?: string) => {
  const structure = parseCif(cif(rows, operators));
  const disorder = readDisorder(structure)!;
  const label = new Map(structure.sites.map((site) => [site.id, site.label]));
  return {
    structure, disorder,
    bonds: possibleBonds(structure, disorder).map(([a, b]) => `${a.label}-${b.label}`),
    main: () => [...mainAlternative(structure, disorder)].map((id) => label.get(id)),
  };
};
const chain = [
  "C1 C 0.5 0.5 0.5 1 . .",
  "O1A O 0.62 0.55 0.5 0.4 A 1", "C2A C 0.70 0.45 0.5 0.4 A 1",
  "O1B O 0.62 0.45 0.5 0.6 A 2", "C2B C 0.70 0.55 0.5 0.6 A 2",
];

describe("disordered positions", () => {
  it("does not bond one alternative to the other", () => {
    expect(read(chain).bonds).toEqual(["C1-O1A", "C1-O1B", "O1A-C2A", "O1B-C2B"]);
  });
  it("keeps the most occupied alternative as a whole", () => {
    expect(read(chain).main()).toEqual(["C1", "O1B", "C2B"]);
  });
  it("keeps atoms that must coexist although the file numbers their groups differently", () => {
    // Real case, COD 1564688: a CF3 group whose fluorines carry the wrong group numbers.
    const { main } = read([
      "C1 C 0.5 0.5 0.5 1 . .",
      "F1 F 0.63 0.50 0.5 0.46 A 1", "F1A F 0.62 0.55 0.5 0.54 A 2",
      "F2 F 0.43 0.61 0.5 0.46 A 2", "F2A F 0.40 0.59 0.5 0.54 A 3",
    ]);
    expect(main()).toEqual(["C1", "F1A", "F2A"]);
  });
  it("keeps one of the two copies that symmetry puts on each other", () => {
    // A negative group: a C–O across an inversion centre, present in one direction at a time.
    const { bonds, main } = read(["C1 C 0.54 0.5 0.5 0.5 A -1", "O1 O 0.42 0.51 0.5 0.5 A -1"], "x,y,z\n-x,-y,-z");
    expect(bonds.map((bond) => bond.split("-").sort().join("-"))).toEqual(["C1@1-O1@1", "C1@2-O1@2"]);
    expect(main()).toEqual(["C1@1", "O1@1"]);
  });
  it("leaves out bonds between undeclared partial positions that are too close", () => {
    const structure = parseCif(cif(["O1 O 0.5 0.5 0.5 0.5 . .", "O2 O 0.56 0.5 0.5 0.5 . .", "H1 H 0.41 0.5 0.5 1 . ."]));
    expect(readDisorder(structure)).toBeUndefined();
    expect(possibleBonds(structure, undefined).map(([a, b]) => `${a.label}-${b.label}`)).toEqual(["H1-O1"]);
  });
  it("does not use the declaration once the structure is edited", () => {
    const { structure } = read(chain);
    expect(readDisorder(translateSites(structure, [structure.sites[0]!.id], [0.1, 0, 0]))).toBeUndefined();
  });
});
