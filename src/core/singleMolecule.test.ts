import { describe, expect, it } from "vitest";
import { parseCif } from "./cif";
import { writeMolecularInput } from "./inputWriter";
import { compositionText, isolated, moleculesOf } from "./singleMolecule";

const cif = (rows: string, extra = "", cell = 8) => parseCif(`data_t
_cell_length_a ${cell}
_cell_length_b ${cell}
_cell_length_c ${cell}
_cell_angle_alpha 90
_cell_angle_beta 90
_cell_angle_gamma 90
_symmetry_space_group_name_H-M 'P 1'
${extra}
loop_
_atom_site_label
_atom_site_type_symbol
_atom_site_fract_x
_atom_site_fract_y
_atom_site_fract_z
_atom_site_occupancy
${rows}
`, "t.cif");
const orca = { task: "energy", method: "r2SCAN-3c", basis: "", charge: 0, multiplicity: 1, processors: 1, memoryGb: 2 } as const;

describe("one molecule of a crystal", () => {
  // Water cut by the cell border, and a partially occupied argon far from it.
  const water = cif("O1 O 0.98 0.5 0.5 1\nH1 H 0.074 0.574 0.5 1\nH2 H 0.074 0.426 0.5 1\nAr1 Ar 0.5 0.5 0.5 0.5");

  it("joins the pieces cut by the cell", () => {
    const sites = moleculesOf(water)(water.sites[1]!.id)!;
    expect(sites.map((site) => site.label)).toEqual(["O1", "H1", "H2"]);
    for (const h of sites.slice(1)) expect(Math.hypot(...h.position.map((value, axis) => value - sites[0]!.position[axis]!))).toBeCloseTo(0.957, 2);
    expect(compositionText(sites)).toBe("H2 O");
  });
  it("can be calculated although other atoms of the crystal are partial", () => {
    expect(() => writeMolecularInput(water, "orca", orca)).toThrow(/Partially occupied/);
    const input = writeMolecularInput(isolated(water, moleculesOf(water)(water.sites[0]!.id)!), "orca", orca);
    expect(input.content.split("* xyz 0 1\n")[1]!.split("\n*")[0]!.split("\n")).toHaveLength(3);
  });
  it("gives nothing for a chain that goes on from cell to cell", () => {
    const chain = cif("C1 C 0 0.5 0.5 1\nC2 C 0.5 0.5 0.5 1", "", 2.8);
    expect(moleculesOf(chain)(chain.sites[0]!.id)).toBeUndefined();
  });
});

describe("atoms missing from the file", () => {
  const rows = "O1 O 0.98 0.5 0.5 1\nH1 H 0.074 0.574 0.5 1";
  const notice = (structure: ReturnType<typeof cif>) => structure.warnings.find((warning) => warning.startsWith("The cell has fewer atoms"));
  it("says which ones", () => {
    // Real case, COD 4075460: 162 of its 172 hydrogens.
    expect(notice(cif(rows, "_chemical_formula_sum 'H2 O'\n_cell_formula_units_Z 1"))).toBe("The cell has fewer atoms than the formula of the file: H 1/2. Add those that matter before calculating.");
  });
  it("is silent if the formula agrees, is not given, or only its number of units differs", () => {
    expect(notice(cif(rows, "_chemical_formula_sum 'H O'\n_cell_formula_units_Z 1"))).toBeUndefined();
    expect(notice(cif(rows))).toBeUndefined();
    expect(notice(cif(rows, "_chemical_formula_sum 'H O'\n_cell_formula_units_Z 2"))).toBeUndefined();
  });
});
