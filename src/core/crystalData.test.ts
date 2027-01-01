import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { parseCif } from "./cif";
import { articleHtml, articlePlain } from "./articleTables";
import { crystalArticle, crystalCsv, crystalData, readFormula } from "./crystalData";
import { htmlText, plainText, rich, spaceGroupPieces } from "./richText";
import { parseXyz } from "./xyz";

const cif = (extra: string, atoms = "C1 C 0 0 0\nO1 O 0.2 0.2 0.2\n") => `data_x\n_cell_length_a 5.000(2)\n_cell_length_b 5\n_cell_length_c 5\n_cell_angle_alpha 90\n_cell_angle_beta 90\n_cell_angle_gamma 90\n${extra}\nloop_\n_atom_site_label\n_atom_site_type_symbol\n_atom_site_fract_x\n_atom_site_fract_y\n_atom_site_fract_z\n${atoms}`;
const table = (text: string) => { const data = crystalData(parseCif(text, "x.cif"))!; return { ...data, values: Object.fromEntries(data.rows.map(({ key, label, value, calculated }) => [key, [plainText(label.es), plainText(value.es), Boolean(calculated)]])) }; };

it("prints symbols as crystallography does", () => {
  const html = (symbol: string) => htmlText(spaceGroupPieces(symbol)).replace(/<span[^>]*>(\d)<\/span>/g, "($1)").replace(/<\/?i>/g, "");
  expect(["P 1 21/c 1", "P -1", "P 21 21 21", "I -4 3 m", "P 3 1 2", "P 42/m n m", "P 1", "P21/c"].map(html))
    .toEqual(["P2<sub>1</sub>/c", "P(1)", "P2<sub>1</sub>2<sub>1</sub>2<sub>1</sub>", "I(4)3m", "P312", "P4<sub>2</sub>/mnm", "P1", "P21/c"]);
  expect(["P 1 21/c 1", "P 21 21 21", "P 3 1 2", "F d -3 m :2"].map((symbol) => plainText(spaceGroupPieces(symbol)))).toEqual(["P21/c", "P21 21 21", "P3 1 2", "Fd-3m :2"]);
  expect(htmlText(rich("*V* (Å^3^)"))).toBe("<i>V</i> (Å<sup>3</sup>)");
  // Nothing of a file is taken as markup.
  expect(htmlText([{ text: "<b>*a*" }])).toBe("&lt;b&gt;*a*");
});

it("joins the values of the file and works out those that are missing", () => {
  const { values, checks } = table(cif("_chemical_formula_sum 'C O'\n_cell_formula_units_Z 1\n_refine_ls_R_factor_gt 0.031\n_refine_ls_wR_factor_gt 0.08\n_refine_ls_structure_factor_coef Fsqd\n_reflns_threshold_expression '>2sigma(I)'\n_diffrn_radiation_type MoK\\a\n_exptl_crystal_colour ?\n_refine_diff_density_max 0.2\n_refine_diff_density_min -0.3"));
  expect(values.a).toEqual(["a (Å)", "5.000(2)", false]);
  expect(values.mass).toEqual(["M (g mol−1)", "28.01", true]);
  // 28.010 × 1.66054 / 125
  expect(values.density![1]).toBe("0.372");
  expect(values.rObserved!.slice(0, 2)).toEqual(["R1, wR2 [I > 2σ(I)]", "0.031, 0.08"]);
  expect([values.radiation![1], values.peaks![1], values.colour]).toEqual(["Mo Kα", "0.2, −0.3", undefined]);
  expect(checks).toEqual([]);
});

it("says when the file contradicts itself", () => {
  const { checks } = table(cif("_chemical_formula_sum 'C H2 O'\n_cell_formula_units_Z 1\n_chemical_formula_weight 44.0\n_exptl_crystal_density_diffrn 0.90\n_cell_volume 130.0(2)"));
  expect(checks.map(({ kind }) => kind)).toEqual(["mass", "volume", "density", "atoms"]);
  expect(checks[3]).toEqual({ kind: "atoms", atoms: [{ element: "H", present: 0, declared: 2 }] });
  expect(table(cif("_space_group_IT_number 137\n_space_group_crystal_system cubic")).checks).toEqual([{ kind: "system", system: "cubic", group: 137, expected: "tetragonal" }]);
  expect(table(cif("_space_group_IT_number 148\n_symmetry_cell_setting hexagonal")).checks).toEqual([]);
  // Within its uncertainty it is the same.
  expect(table(cif("_cell_volume 125.1(1)")).checks).toEqual([]);
});

it("counts deuterium by its mass and as hydrogen of the formula", () => {
  expect(table(cif("", "D1 D 0 0 0\n")).values.cellMass![1]).toBe("2.01");
  expect(table(cif("_chemical_formula_sum H\n_cell_formula_units_Z 1", "D1 D 0 0 0\n")).checks).toEqual([]);
  expect(readFormula("C2 D6 O")!.get("D")).toBe(6);
  expect(readFormula("(C2 H6)n")).toBeUndefined();
});

it("leaves the data of the file out after an edit, and has no table without a crystal", () => {
  const structure = parseCif(cif("_chemical_formula_sum 'C O'\n_refine_ls_R_factor_gt 0.031"), "x.cif");
  const edited = crystalData({ ...structure, sites: structure.sites.slice(1), operations: [{ type: "remove-site", site: structure.sites[0]!, index: 0, removedConnections: [] }] })!;
  expect(edited.rows.map(({ key }) => key)).toEqual(["contents", "cellMass", "a", "b", "c", "alpha", "beta", "gamma", "volume", "density"]);
  expect(edited.edited && edited.rows.every(({ calculated }) => calculated)).toBe(true);
  expect(crystalData(parseXyz("1\n\nC 0 0 0\n", "a.xyz"))).toBeUndefined();
});

it("writes the table to paste and to save", () => {
  const data = crystalData(parseCif(readFileSync("fixtures/cod-9008678.cif", "utf8"), "halite.cif"))!;
  expect(articlePlain(crystalArticle(data, "es"))).toContain("Grupo espacial\tFm-3m (225)");
  expect(articleHtml(crystalArticle(data, "en"))).toContain("Na");
  expect(crystalCsv(data, "es")).toMatch(/^\uFEFFFórmula,Cl Na,archivo\r\n/);
});
