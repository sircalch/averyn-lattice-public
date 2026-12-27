import { elementColor } from "./elements";
import { describe, expect, it } from "vitest";
import { parseCif } from "./cif";
import { isPartialSite, sharedPositionGroups } from "./occupancy";

const mixed = `data_m
_cell_length_a 5
_cell_length_b 5
_cell_length_c 5
_cell_angle_alpha 90
_cell_angle_beta 90
_cell_angle_gamma 90
loop_
_atom_site_label
_atom_site_type_symbol
_atom_site_fract_x
_atom_site_fract_y
_atom_site_fract_z
_atom_site_occupancy
Fe1 Fe 0 0 0 0.7
Mn1 Mn 0 0 0 0.3
O1 O 0.5 0.5 0.5 1
H1 H 0.25 0.25 0.25 0.5
`;

describe("partial occupancy", () => {
  it("groups the species of a mixed site and leaves full sites out", () => {
    const structure = parseCif(mixed);
    expect(structure.sites.filter(isPartialSite)).toHaveLength(3);
    expect(sharedPositionGroups(structure).map((group) => group.map((site) => site.element))).toEqual([["Fe", "Mn"], ["H"]]);
  });
});

describe("element colours", () => {
  it("follows the conventional CPK/Jmol scheme", () => {
    expect(["H", "C", "N", "O", "S", "Fe", "Au", "U"].map(elementColor))
      .toEqual(["#ffffff", "#909090", "#3050f8", "#ff0d0d", "#ffff30", "#e06633", "#ffd123", "#008fff"]);
  });
});
