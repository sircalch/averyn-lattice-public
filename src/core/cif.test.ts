import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cifRecordNames, parseCif } from "./cif";
const cif = readFileSync("fixtures/cod-9008678.cif", "utf8");
const extxyz = readFileSync("fixtures/halite.extxyz", "utf8");
const proteinWithAltloc = readFileSync("fixtures/1A3N.cif", "utf8");

describe("COD halite reference", () => {
  it("expands the CIF symmetry into the eight-site conventional cell", () => {
    const parsed = parseCif(cif, "cod-9008678.cif");
    expect(parsed.sites).toHaveLength(8);
    expect(parsed.sites.filter((site) => site.element === "Na")).toHaveLength(4);
    expect(parsed.sites.filter((site) => site.element === "Cl")).toHaveLength(4);
    expect(parsed.metadata.codId).toBe("9008678");
    expect(parsed.metadata.spaceGroup).toBe("F m -3 m");
    expect(parsed.cell?.lengths).toEqual([5.64056, 5.64056, 5.64056]);
    expect(parsed.cell?.volume).toBeCloseTo(179.460, 3);
    expect(parsed.sourceText).toBe(cif);
  });

  it("agrees with the separately prepared extended-XYZ reference coordinates", () => {
    const parsedCif = parseCif(cif);
    const parsedXyz = parseXyz(extxyz);
    const canonical = (sites: typeof parsedCif.sites) => sites.map((site) => `${site.element}:${site.position.map((n) => n.toFixed(5)).join(",")}`).sort();
    expect(canonical(parsedCif.sites)).toEqual(canonical(parsedXyz.sites));
    expect(parsedXyz.cell?.volume).toBeCloseTo(parsedCif.cell!.volume, 8);
  });

  it("rejects malformed/truncated inputs instead of inventing sites", () => {
    expect(() => parseCif(cif.replace("Na 0.00000 0.00000 0.00000", "Na nan 0.00000 0.00000"))).toThrow();
    // A block without atoms, as in files for publication, is ignored.
    expect(parseCif(`${cif}\ndata_second\n`).metadata.record).toBeUndefined();
    expect(() => parseCif(cif.replace("Cl 0.50000 0.50000 0.50000", "Cl 0.50000 0.50000"))).toThrow();
  });
});

const mmcifHeader = `data_demo
_entry.id demo
_struct.title 'Test protein structure'
_exptl.method 'X-RAY DIFFRACTION'
_refine.ls_d_res_high 2.1
_cell.length_a 10
_cell.length_b 10
_cell.length_c 10
_cell.angle_alpha 90
_cell.angle_beta 90
_cell.angle_gamma 90
_symmetry.space_group_name_H-M 'P 1'
_atom_sites.fract_transf_matrix[1][1] 0.1
_atom_sites.fract_transf_matrix[1][2] 0
_atom_sites.fract_transf_matrix[1][3] 0
_atom_sites.fract_transf_matrix[2][1] 0
_atom_sites.fract_transf_matrix[2][2] 0.1
_atom_sites.fract_transf_matrix[2][3] 0
_atom_sites.fract_transf_matrix[3][1] 0
_atom_sites.fract_transf_matrix[3][2] 0
_atom_sites.fract_transf_matrix[3][3] 0.1
_atom_sites.fract_transf_vector[1] 0.1
_atom_sites.fract_transf_vector[2] 0
_atom_sites.fract_transf_vector[3] 0
loop_
_atom_site.group_PDB
_atom_site.id
_atom_site.type_symbol
_atom_site.label_atom_id
_atom_site.auth_atom_id
_atom_site.label_comp_id
_atom_site.auth_comp_id
_atom_site.label_asym_id
_atom_site.auth_asym_id
_atom_site.label_seq_id
_atom_site.auth_seq_id
_atom_site.Cartn_x
_atom_site.Cartn_y
_atom_site.Cartn_z
_atom_site.occupancy
_atom_site.label_alt_id
_atom_site.pdbx_PDB_model_num
ATOM 1 C CA CA ALA ALA A A 1 1 2 3 4 1 . 1
ATOM 2 O O O ALA ALA A A 1 1 8 5 6 1 . 1
HETATM 3 FE FE FE HEM HEM B B 2 2 -2 8 9 1 . 1
`;

describe("PDBx/mmCIF macromolecular coordinates", () => {
  it("shows one conformation per residue of PDB entry 1A3N", () => {
    const protein = parseCif(proteinWithAltloc, "1A3N.cif");
    const names = protein.sites.map(({ residue }) => [residue?.authAsymId, residue?.authSeqId, residue?.insertionCode, residue?.labelAsymId, residue?.authAtomId].join(" "));
    expect(new Set(names).size).toBe(names.length);
    expect(protein.warnings.join(" ")).toMatch(/alternate positions; the most occupied/);
  });

  it("uses the declared Cartesian transform, cell aliases, and residue-aware labels", () => {
    const parsed = parseCif(mmcifHeader, "demo.cif");
    expect(parsed.sites).toHaveLength(3);
    expect(parsed.sites.map((site) => site.label)).toEqual(["A:ALA1:CA", "A:ALA1:O", "B:HEM2:FE"]);
    expect(parsed.sites[2]?.element).toBe("Fe");
    parsed.sites[0]?.fractional?.forEach((value, axis) => expect(value).toBeCloseTo([0.3, 0.3, 0.4][axis]!, 12));
    parsed.sites[0]?.position.forEach((value, axis) => expect(value).toBeCloseTo([3, 3, 4][axis]!, 12));
    parsed.sites[1]?.position.forEach((value, axis) => expect(value).toBeCloseTo([9, 5, 6][axis]!, 12));
    parsed.sites[2]?.fractional?.forEach((value, axis) => expect(value).toBeCloseTo([-0.1, 0.8, 0.9][axis]!, 12));
    parsed.sites[2]?.position.forEach((value, axis) => expect(value).toBeCloseTo([-1, 8, 9][axis]!, 12));
    expect(parsed.cell?.lengths).toEqual([10, 10, 10]);
    expect(parsed.metadata.spaceGroup).toBe("P 1");
    expect(parsed.metadata).toMatchObject({ entryId: "demo", title: "Test protein structure", experimentalMethod: "X-RAY DIFFRACTION", resolutionAngstrom: "2.1" });
    expect(parsed.sites[0]?.residue).toEqual({
      recordType: "ATOM", authAtomId: "CA", labelAtomId: "CA", authCompId: "ALA",
      labelCompId: "ALA", authAsymId: "A", labelAsymId: "A", authSeqId: "1",
      labelSeqId: "1", modelNumber: "1",
    });
    expect(parsed.sites[2]?.residue).toMatchObject({ recordType: "HETATM", authCompId: "HEM", authAsymId: "B", authSeqId: "2" });
    expect(parsed.warnings.join(" ")).toMatch(/Cartesian CIF coordinates were converted/i);
  });

  it("selects the first declared coordinate model and reports that choice", () => {
    const secondModel = mmcifHeader.replace(
      "ATOM 2 O O O ALA ALA A A 1 1 8 5 6 1 . 1\n",
      "ATOM 2 O O O ALA ALA A A 1 1 8 5 6 1 . 1\nATOM 3 N N N ALA ALA A A 1 1 7 5 6 1 . 2\n",
    );
    const parsed = parseCif(secondModel);
    expect(parsed.sites).toHaveLength(3);
    expect(parsed.warnings.join(" ")).toMatch(/only model 1 is displayed/i);
  });

  it("chooses the most occupied position of an atom and leaves out unknown elements", () => {
    const row = "ATOM 1 C CA CA ALA ALA A A 1 1 2 3 4 1 . 1";
    const alternate = mmcifHeader.replace(row, "ATOM 1 C CA CA ALA ALA A A 1 1 2 3 4 0.4 A 1\nATOM 9 C CA CA ALA ALA A A 1 1 2 3 5 0.6 B 1\nHETATM 8 X UNK UNK UNX UNX C C 7 7 1 1 1 1 . 1");
    const { sites, warnings } = parseCif(alternate);
    expect(sites).toHaveLength(3);
    expect(sites[0]!.position[2]).toBeCloseTo(5, 10);
    expect(sites[0]!.residue?.alternateLocation).toBe("B");
    expect(warnings.join(" ")).toMatch(/\(1 atoms left out\).*1 atoms of unknown element/);
  });

  it("fails closed on a partially declared Cartesian transform", () => {
    const incomplete = mmcifHeader.replace(/_atom_sites\.fract_transf_vector\[[123]\] [^\n]+\n/g, "");
    expect(() => parseCif(incomplete)).toThrow(/incomplete Cartesian-to-fractional coordinate transform/i);
  });

  it("keeps a hard upper token bound after allowing larger real mmCIF tables", () => {
    expect(() => parseCif(`data_oversized\n${"x ".repeat(250_001)}`)).toThrow(/token safety limit/i);
  });
});

import { parseXyz } from "./xyz";


describe("special positions with rounded coordinates", () => {
  it("keeps one atom per site when 1/3 and 2/3 are written with four or three decimals", () => {
    for (const [x, y] of [["0.3333", "0.6667"], ["0.333", "0.667"]]) {
      const text = [
        "data_p3", "_cell_length_a 7.1", "_cell_length_b 7.1", "_cell_length_c 9.7",
        "_cell_angle_alpha 90", "_cell_angle_beta 90", "_cell_angle_gamma 120",
        "loop_", "_space_group_symop_operation_xyz", "'x,y,z'", "'-y,x-y,z'", "'-x+y,-x,z'",
        "loop_", "_atom_site_label", "_atom_site_type_symbol", "_atom_site_fract_x", "_atom_site_fract_y", "_atom_site_fract_z",
        `C1 C ${x} ${y} 0.25`,
      ].join("\n");
      expect(parseCif(text).sites).toHaveLength(1);
    }
  });
});

describe("cases found in experimental files", () => {
  const cellText = "_cell_length_a 10\n_cell_length_b 10\n_cell_length_c 10\n_cell_angle_alpha 90\n_cell_angle_beta 90\n_cell_angle_gamma 90\n";
  const atoms = "loop_\n_atom_site_label\n_atom_site_type_symbol\n_atom_site_fract_x\n_atom_site_fract_y\n_atom_site_fract_z\n_atom_site_occupancy\n";

  it("reads deuterium and tritium as hydrogen isotopes", () => {
    const sites = parseCif(`data_d\n${cellText}${atoms}D1 D 0.1 0.2 0.3 1\nT1 T 0.4 0.5 0.6 1\nDy1 Dy 0.7 0.8 0.9 1\n`).sites;
    expect(sites.map((site) => [site.element, site.isotopeMassNumber])).toEqual([["H", 2], ["H", 3], ["Dy", undefined]]);
  });

  it("keeps two half-occupied positions 0.08 Å apart, and still merges full ones", () => {
    const symmetry = "loop_\n_symmetry_equiv_pos_as_xyz\nx,y,z\n-x,-y,-z\n";
    const count = (occupancy: number) => parseCif(`data_m\n${cellText}${symmetry}${atoms}H1 H 0.004 0 0 ${occupancy}\n`).sites.length;
    expect(count(0.5)).toBe(2);
    expect(count(1)).toBe(1);
  });

  it("reads an mmCIF without a cell as a non-periodic molecule", () => {
    const structure = parseCif("data_nmr\nloop_\n_atom_site.type_symbol\n_atom_site.Cartn_x\n_atom_site.Cartn_y\n_atom_site.Cartn_z\nN 1.0 2.0 3.0\nC 2.5 2.0 3.0\n");
    expect(structure.cell).toBeUndefined();
    expect(structure.pbc).toEqual([false, false, false]);
    expect(structure.sites.map((site) => site.position)).toEqual([[1, 2, 3], [2.5, 2, 3]]);
  });
});

describe("symmetry from the space group when no operators are listed", () => {
  const file = (group: string, atoms: string, cell = [5.43, 5.43, 5.43, 90, 90, 90]) => [
    "data_x", ...["length_a", "length_b", "length_c", "angle_alpha", "angle_beta", "angle_gamma"].map((key, index) => `_cell_${key} ${cell[index]}`),
    group, "loop_", "_atom_site_label", "_atom_site_type_symbol", "_atom_site_fract_x", "_atom_site_fract_y", "_atom_site_fract_z", atoms, "",
  ].join("\n");

  it("gives the same halite cell as the file with its operators", () => {
    const withoutOperators = cif.replace(/loop_\s+_space_group_symop_operation_xyz[\s\S]*?(?=loop_)/, "");
    expect(withoutOperators).not.toMatch(/symop|equiv_pos/);
    const canonical = (text: string) => parseCif(text).sites.map((site) => `${site.element}:${site.position.map((n) => (n + 0).toFixed(5)).join(",")}`).sort();
    expect(canonical(withoutOperators)).toEqual(canonical(cif));
    expect(parseCif(withoutOperators).warnings.join(" ")).toMatch(/192 operations of its space group \(F m -3 m\) were used/);
  });

  it("does not guess the origin, unless the formula and Z decide it", () => {
    const silicon = "Si1 Si 0 0 0";
    const unknown = parseCif(file("_symmetry_space_group_name_H-M 'F d -3 m'", silicon));
    expect(unknown.sites).toHaveLength(1);
    expect(unknown.warnings.join(" ")).toMatch(/several origins or settings/);
    expect(parseCif(file("_symmetry_space_group_name_H-M 'F d -3 m :1'", silicon)).sites).toHaveLength(8);
    expect(parseCif(file("_symmetry_space_group_name_H-M 'F d -3 m'\n_chemical_formula_sum Si\n_cell_formula_units_Z 8", silicon)).sites).toHaveLength(8);
    expect(parseCif(file("_symmetry_space_group_name_H-M 'F d -3 m'\n_chemical_formula_sum Si\n_cell_formula_units_Z 8", "Si1 Si 0.125 0.125 0.125")).sites).toHaveLength(8);
  });

  it("reads the Hall symbol and a number with a single setting", () => {
    expect(parseCif(file("_space_group_name_Hall 'F 4d 2 3 -1d'", "Si1 Si 0 0 0")).sites).toHaveLength(8);
    expect(parseCif(file("_space_group_IT_number 225", "Cu1 Cu 0 0 0")).sites).toHaveLength(4);
  });

  it("does not duplicate atoms when the whole cell is already listed", () => {
    const all = "Cu1 Cu 0 0 0\nCu2 Cu 0.5 0.5 0\nCu3 Cu 0.5 0 0.5\nCu4 Cu 0 0.5 0.5";
    expect(parseCif(file("_symmetry_space_group_name_H-M 'F m -3 m'", all)).sites).toHaveLength(4);
  });

  it("keeps two species of the same element that share a site", () => {
    const shared = file("_symmetry_space_group_name_H-M 'F m -3 m'", "Fe1 Fe 0 0 0 0.3\nFe2 Fe 0 0 0 0.7").replace("_atom_site_fract_z", "_atom_site_fract_z\n_atom_site_occupancy");
    expect(parseCif(shared).sites.map((site) => site.occupancy)).toEqual([0.3, 0.3, 0.3, 0.3, 0.7, 0.7, 0.7, 0.7]);
    const halves = file("_symmetry_space_group_name_H-M 'P -1'", "H1 H 0.1 0.2 0.3 0.5\nH2 H 0.9 0.8 0.7 0.5").replace("_atom_site_fract_z", "_atom_site_fract_z\n_atom_site_occupancy");
    expect(parseCif(halves).sites).toHaveLength(4);
  });

  it("shows only the listed atoms, and says why, when the group cannot be used", () => {
    const cases: [string, RegExp, number[]?][] = [
      ["_symmetry_space_group_name_H-M 'Q 9'", /was not recognized/],
      ["_symmetry_space_group_name_H-M 'F m -3 m'\n_symmetry_Int_Tables_number 221", /disagree/],
      ["_symmetry_space_group_name_H-M 'F m -3 m'", /does not have the symmetry/, [5, 5, 6, 90, 90, 90]],
    ];
    for (const [group, message, cell] of cases) {
      const parsed = parseCif(file(group, "Cu1 Cu 0 0 0", cell));
      expect(parsed.sites).toHaveLength(1);
      expect(parsed.warnings.join(" ")).toMatch(message);
    }
  });

  it("keeps listed operators above the name, also when there is only one", () => {
    expect(parseCif(file("_symmetry_space_group_name_H-M 'F m -3 m'\n_symmetry_equiv_pos_as_xyz 'x,y,z'", "Cu1 Cu 0 0 0")).sites).toHaveLength(1);
    expect(parseCif(file("_symmetry_space_group_name_H-M 'P 1'", "Cu1 Cu 0 0 0")).warnings).toEqual([]);
  });
});

describe("CIF with several structures", () => {
  const block = (name: string, element: string) => `data_${name}\n_cell_length_a 4\n_cell_length_b 4\n_cell_length_c 4\n_cell_angle_alpha 90\n_cell_angle_beta 90\n_cell_angle_gamma 90\nloop_\n_atom_site_label\n_atom_site_fract_x\n_atom_site_fract_y\n_atom_site_fract_z\n${element}1 0 0 0\n`;
  const text = `data_global\n_journal_year 2026\n${block("one", "Zz")}${block("two", "Cu")}${block("three", "Ag")}`;
  it("lists the blocks with atoms and opens the first that can be read, or the chosen one", () => {
    expect(cifRecordNames(text)).toEqual(["one", "two", "three"]);
    expect(parseCif(text, "x.cif")).toMatchObject({ name: "two", metadata: { record: "2", recordCount: "3" }, sites: [{ element: "Cu" }] });
    expect(parseCif(text, "x.cif", 2).sites[0]!.element).toBe("Ag");
    expect(() => parseCif(text, "x.cif", 0)).toThrow(/unsupported element/);
  });
});
