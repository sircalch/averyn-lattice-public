import { atomicMass } from "./atomicMasses";
import { cifItems } from "./cif";
import { ELEMENT_SYMBOLS } from "./elements";
import { formulaPieces, htmlText, plainText, rich, spaceGroupPieces, type Piece } from "./richText";
import { cellFromParameters, type StructureData } from "./structure";
import { crystalSystem } from "./symmetryFinder";

/** g/cm³ for one dalton per cubic ångström. */
const DENSITY = 1.66053907;
const DEUTERIUM = 2.014101778;
const TRITIUM = 3.016049281;

export interface CrystalRow {
  readonly key: string;
  readonly label: { readonly es: readonly Piece[]; readonly en: readonly Piece[] };
  readonly value: { readonly es: readonly Piece[]; readonly en: readonly Piece[] };
  /** Worked out here, not written in the file. */
  readonly calculated?: boolean;
}

export type CrystalCheck =
  /** Atoms of an element in the cell and those that formula and Z ask for. */
  | { readonly kind: "atoms"; readonly atoms: readonly { readonly element: string; readonly present: number; readonly declared: number }[] }
  /** Number of the space group and crystal system that the file writes. */
  | { readonly kind: "system"; readonly system: string; readonly group: number; readonly expected: string }
  | { readonly kind: "mass" | "density" | "volume"; readonly declared: string; readonly calculated: string };

export interface CrystalData {
  readonly rows: readonly CrystalRow[];
  readonly checks: readonly CrystalCheck[];
  /** The values of the refinement come from the file and are left out after an edit. */
  readonly edited: boolean;
}

/** Number of a CIF value, without its uncertainty. */
const numberOf = (text: string | undefined): number | undefined => {
  const match = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)(?:\((\d+)\))?\s*$/.exec(text ?? "");
  return match ? Number(match[1]) : undefined;
};
/** Half of the last digit written, or three uncertainties if they are larger. */
function tolerance(text: string): number {
  const match = /^\s*[+-]?\d*\.?(\d*)(?:\((\d+)\))?/.exec(text);
  const unit = 10 ** -(match?.[1]?.length ?? 0);
  return Math.max(0.5 * unit, 3 * Number(match?.[2] ?? 0) * unit);
}

/** Atoms of each element, D and T included, of "C20 H24 N4 O2"; nothing if it is not a plain formula. */
export function readFormula(formula: string): ReadonlyMap<string, number> | undefined {
  const atoms = new Map<string, number>();
  for (const part of formula.trim().split(/\s+/)) {
    const [, element, count] = /^([A-Z][a-z]?)(\d+\.?\d*|\.\d+)?$/.exec(part) ?? [];
    if (!element || !(ELEMENT_SYMBOLS.includes(element as never) || element === "D" || element === "T")) return undefined;
    atoms.set(element, (atoms.get(element) ?? 0) + Number(count ?? 1));
  }
  return atoms.size ? atoms : undefined;
}

const massOf = (element: string) => (element === "D" ? DEUTERIUM : element === "T" ? TRITIUM : atomicMass(element));
export const formulaMass = (atoms: ReadonlyMap<string, number>): number => [...atoms].reduce((sum, [element, count]) => sum + count * massOf(element), 0);

/** Atoms in the cell, each counted by its occupancy. */
function contents(structure: StructureData): ReadonlyMap<string, number> {
  const atoms = new Map<string, number>();
  for (const { element, isotopeMassNumber, occupancy } of structure.sites) {
    const name = element === "H" && isotopeMassNumber === 2 ? "D" : element === "H" && isotopeMassNumber === 3 ? "T" : element;
    atoms.set(name, (atoms.get(name) ?? 0) + (occupancy ?? 1));
  }
  return atoms;
}
function contentsText(atoms: ReadonlyMap<string, number>): string {
  const rank = (element: string) => (atoms.has("C") ? ["C", "H"].indexOf(element) + 1 || 3 : 1);
  return [...atoms].sort(([a], [b]) => rank(a) - rank(b) || (a < b ? -1 : 1)).map(([element, count]) => `${element}${Math.abs(count - 1) < 0.005 ? "" : Number(count.toFixed(2))}`).join(" ");
}

/** Codes with which a CIF writes Greek letters and superscripts, and the spaces of a text of several lines. */
const clean = (text: string) => text.replace(/\\+([aslqmn])(?![a-z])/g, (_, letter: string) => ({ a: "α", s: "σ", l: "λ", q: "θ", m: "μ", n: "ν" })[letter]!)
  .replace(/\^(\d)\^/g, (_, digit: string) => "⁰¹²³⁴⁵⁶⁷⁸⁹"[Number(digit)]!).replace(/\s+/g, " ").trim();
/** "MoK\a", "Mo K\a" and "Mo-K\a" are the same radiation. */
const radiation = (text: string) => clean(text).replace(/^([A-Z][a-z]?)[\s-]?K[\s-]?(α|[aA]lpha|a)\b.*$|^([A-Z][a-z]?)[\s-]?Kα.*$/, (_, a?: string, __?: string, b?: string) => `${a ?? b} Kα`);

const SYSTEMS: Readonly<Record<string, string>> = { triclinic: "Triclínico", monoclinic: "Monoclínico", orthorhombic: "Ortorrómbico", tetragonal: "Tetragonal", trigonal: "Trigonal", rhombohedral: "Trigonal", hexagonal: "Hexagonal", cubic: "Cúbico" };
export const systemName = (system: string, es: boolean): string => (es ? SYSTEMS[system] ?? system : capital(system === "rhombohedral" ? "trigonal" : system));
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export function crystalData(structure: StructureData): CrystalData | undefined {
  const { cell } = structure;
  // Files of macromolecules describe another experiment and do not list the solvent.
  if (!cell || !structure.pbc.every(Boolean) || structure.sites.some((site) => site.residue)) return undefined;
  const edited = Boolean(structure.operations?.length);
  let items: ReadonlyMap<string, string> = new Map();
  if (structure.format === "cif" && !edited) {
    try { items = cifItems(structure.sourceText, structure.metadata.record ? Number(structure.metadata.record) - 1 : 0); } catch { /* Only what can be calculated. */ }
  }
  const rows: CrystalRow[] = [];
  const checks: CrystalCheck[] = [];
  const get = (...tags: string[]) => tags.map((tag) => items.get(tag)).find(Boolean);
  const add = (key: string, es: string, en: string, value: string | readonly Piece[] | { es: string; en: string } | undefined, calculated = false) => {
    if (!value) return;
    const pieces = (text: string | readonly Piece[]): readonly Piece[] => (typeof text === "string" ? [{ text }] : text);
    const both = typeof value === "object" && "es" in value ? { es: pieces(value.es), en: pieces(value.en) } : { es: pieces(value), en: pieces(value) };
    rows.push({ key, label: { es: rich(es), en: rich(en) }, value: both, ...(calculated ? { calculated } : {}) });
  };
  const addText = (key: string, es: string, en: string, ...tags: string[]) => { const text = get(...tags); if (text) add(key, es, en, clean(text)); };

  const formula = get("_chemical_formula_sum");
  const unit = formula ? readFormula(formula) : undefined;
  const zText = get("_cell_formula_units_z");
  const z = numberOf(zText);
  const whole = !structure.warnings.some((warning) => /only listed atom sites|Only the listed atoms/.test(warning));
  const present = contents(structure);

  if (formula) add("formula", "Fórmula", "Formula", unit ? formulaPieces(formula) : clean(formula));
  const massText = get("_chemical_formula_weight");
  const mass = unit && formulaMass(unit);
  const massLabel = ["*M* (g mol^−1^)", "*M* (g mol^−1^)"] as const;
  if (massText) add("mass", ...massLabel, clean(massText));
  else if (mass) add("mass", ...massLabel, mass.toFixed(2), true);
  if (massText && mass && numberOf(massText) !== undefined && Math.abs(numberOf(massText)! - mass) > Math.max(tolerance(massText), 0.001 * mass)) checks.push({ kind: "mass", declared: massText, calculated: mass.toFixed(2) });
  if (!formula && whole) {
    add("contents", "Átomos en la celda", "Atoms in the cell", formulaPieces(contentsText(present)), true);
    add("cellMass", "Masa de la celda (Da)", "Mass of the cell (Da)", formulaMass(present).toFixed(2), true);
  }
  add("colour", "Color", "Colour", clean((get("_exptl_crystal_colour") ?? "").replaceAll("_", " ")));
  addText("habit", "Forma", "Habit", "_exptl_crystal_description");
  const size = ["max", "mid", "min"].map((side) => get(`_exptl_crystal_size_${side}`));
  if (size.every(Boolean)) add("size", "Tamaño (mm)", "Size (mm)", size.map((side) => clean(side!)).join(" × "));
  addText("temperature", "*T* (K)", "*T* (K)", "_diffrn_ambient_temperature", "_cell_measurement_temperature");
  addText("radiation", "Radiación", "Radiation", "_diffrn_radiation_type");
  const last = rows.at(-1);
  if (last?.key === "radiation") rows[rows.length - 1] = { ...last, value: { es: [{ text: radiation(get("_diffrn_radiation_type")!) }], en: [{ text: radiation(get("_diffrn_radiation_type")!) }] } };
  addText("wavelength", "*λ* (Å)", "*λ* (Å)", "_diffrn_radiation_wavelength");

  const group = get("_space_group_name_h-m_alt", "_symmetry_space_group_name_h-m", "_space_group_name_h-m_full");
  const number = numberOf(get("_space_group_it_number", "_symmetry_int_tables_number"));
  const system = get("_space_group_crystal_system", "_symmetry_cell_setting")?.toLowerCase().trim() ?? (number && number >= 1 && number <= 230 ? crystalSystem(number) : undefined);
  if (system) add("system", "Sistema cristalino", "Crystal system", { es: systemName(system, true), en: systemName(system, false) });
  if (system && number && number >= 1 && number <= 230 && SYSTEMS[system]) {
    const expected = crystalSystem(number);
    // Trigonal groups are often written with hexagonal axes.
    if (SYSTEMS[system] !== SYSTEMS[expected] && !(expected === "trigonal" && system === "hexagonal")) checks.push({ kind: "system", system, group: number, expected });
  }
  if (group || number) add("group", "Grupo espacial", "Space group", [...(group ? spaceGroupPieces(group) : []), ...(number ? [{ text: group ? ` (${number})` : String(number) }] : [])]);

  const sides = ["a", "b", "c"].map((side, index) => clean(get(`_cell_length_${side}`) ?? cell.lengths[index]!.toFixed(4)));
  const angles = ["alpha", "beta", "gamma"].map((angle, index) => clean(get(`_cell_angle_${angle}`) ?? cell.angles[index]!.toFixed(2)));
  const written = items.size > 0 && Boolean(get("_cell_length_a"));
  ["a", "b", "c"].forEach((side, index) => add(side, `*${side}* (Å)`, `*${side}* (Å)`, sides[index], !written));
  [["alpha", "α"], ["beta", "β"], ["gamma", "γ"]].forEach(([key, symbol], index) => add(key!, `*${symbol}* (°)`, `*${symbol}* (°)`, angles[index], !written));
  const volumeText = get("_cell_volume");
  add("volume", "*V* (Å^3^)", "*V* (Å^3^)", clean(volumeText ?? cell.volume.toFixed(2)), !volumeText);
  if (volumeText && numberOf(volumeText) !== undefined) {
    const volume = written ? cellFromParameters(sides.map((side) => numberOf(side) ?? 0) as never, angles.map((angle) => numberOf(angle) ?? 0) as never).volume : cell.volume;
    if (Math.abs(numberOf(volumeText)! - volume) > Math.max(tolerance(volumeText), 0.002 * volume)) checks.push({ kind: "volume", declared: volumeText, calculated: volume.toFixed(2) });
  }
  if (zText) add("z", "*Z*", "*Z*", clean(zText));

  const densityText = get("_exptl_crystal_density_diffrn");
  const fromFormula = mass && z ? mass * z * DENSITY / cell.volume : undefined;
  const densityLabel = ["*ρ*~calc~ (g cm^−3^)", "*ρ*~calc~ (g cm^−3^)"] as const;
  if (densityText) add("density", ...densityLabel, clean(densityText));
  else if (fromFormula || whole) add("density", ...densityLabel, (fromFormula ?? formulaMass(present) * DENSITY / cell.volume).toFixed(3), true);
  const density = numberOf(densityText);
  if (density !== undefined && fromFormula && Math.abs(density - fromFormula) > Math.max(tolerance(densityText!), 0.01 * fromFormula)) checks.push({ kind: "density", declared: densityText!, calculated: fromFormula.toFixed(3) });
  if (unit && z && whole) {
    // A formula may write H for deuterium.
    const count = (atoms: ReadonlyMap<string, number>, element: string) => (element === "H" ? ["H", "D", "T"] : [element]).reduce((sum, name) => sum + (atoms.get(name) ?? 0), 0);
    const names = new Set([...unit.keys(), ...present.keys()].map((name) => (name === "D" || name === "T" ? "H" : name)));
    const atoms = [...names].map((element) => ({ element, present: count(present, element), declared: count(unit, element) * z }))
      .filter((atom) => Math.abs(atom.present - atom.declared) > Math.max(0.5, 0.02 * atom.declared));
    if (atoms.length) checks.push({ kind: "atoms", atoms });
  }
  addText("mu", "*μ* (mm^−1^)", "*μ* (mm^−1^)", "_exptl_absorpt_coefficient_mu");
  addText("f000", "*F*(000)", "*F*(000)", "_exptl_crystal_f_000");

  const range = (low: string | undefined, high: string | undefined) => (low && high ? `${clean(low)}–${clean(high)}` : undefined);
  const highest = get("_diffrn_reflns_theta_max");
  add("theta", "Intervalo de *θ* (°)", "*θ* range (°)", range(get("_diffrn_reflns_theta_min"), highest) ?? (highest && `≤ ${clean(highest)}`));
  const indices = ["h", "k", "l"].map((axis) => [get(`_diffrn_reflns_limit_${axis}_min`), get(`_diffrn_reflns_limit_${axis}_max`)]);
  if (indices.flat().every(Boolean)) add("indices", "Índices", "Index ranges", ["h", "k", "l"].flatMap((axis, index): Piece[] => [{ text: `${index ? "; " : ""}${clean(indices[index]![0]!).replace("-", "−")} ≤ ` }, { text: axis, style: "italic" }, { text: ` ≤ ${clean(indices[index]![1]!).replace("-", "−")}` }]));
  addText("measured", "Reflexiones medidas", "Reflections measured", "_diffrn_reflns_number");
  const merging = get("_diffrn_reflns_av_r_equivalents");
  const total = get("_reflns_number_total");
  if (total) add("unique", merging ? "Independientes [*R*~int~]" : "Independientes", merging ? "Independent [*R*~int~]" : "Independent", merging ? `${clean(total)} [${clean(merging)}]` : clean(total));
  const limit = threshold(get("_reflns_threshold_expression"));
  const observed = limit ? ` [${limit}]` : "";
  const observedCount = get("_reflns_number_gt");
  if (observedCount) add("observed", `Observadas${observed}`, `Observed${observed}`, clean(observedCount));
  const complete = numberOf(get("_diffrn_measured_fraction_theta_max"));
  if (complete !== undefined) add("complete", "Completitud (%)", "Completeness (%)", (complete <= 1.5 ? complete * 100 : complete).toFixed(1));
  const fit = [get("_refine_ls_number_reflns"), get("_refine_ls_number_restraints"), get("_refine_ls_number_parameters")];
  if (fit.every(Boolean)) add("fit", "Datos / restricciones / parámetros", "Data / restraints / parameters", fit.map((value) => clean(value!)).join(" / "));
  else addText("parameters", "Parámetros", "Parameters", "_refine_ls_number_parameters");
  addText("gof", "Bondad de ajuste", "Goodness of fit", "_refine_ls_goodness_of_fit_ref", "_refine_ls_goodness_of_fit_all");
  // Only a refinement against F² has wR2.
  const second = /fsqd/i.test(get("_refine_ls_structure_factor_coef") ?? "") ? "~2~" : "";
  const first = second ? "~1~" : "";
  const quality = (key: string, es: string, en: string, r: string | undefined, w: string | undefined) => {
    if (r && w) add(key, `*R*${first}, *wR*${second}${es}`, `*R*${first}, *wR*${second}${en}`, `${clean(r)}, ${clean(w)}`);
    else if (r) add(key, `*R*${first}${es}`, `*R*${first}${en}`, clean(r));
    else if (w) add(key, `*wR*${second}${es}`, `*wR*${second}${en}`, clean(w));
  };
  quality("rObserved", observed || " (observadas)", observed || " (observed)", get("_refine_ls_r_factor_gt", "_refine_ls_r_factor_obs"), get("_refine_ls_wr_factor_gt", "_refine_ls_wr_factor_obs"));
  quality("rAll", " (todas)", " (all)", get("_refine_ls_r_factor_all"), get("_refine_ls_wr_factor_ref", "_refine_ls_wr_factor_all"));
  addText("flack", "Parámetro de Flack", "Flack parameter", "_refine_ls_abs_structure_flack");
  const peaks = [get("_refine_diff_density_max"), get("_refine_diff_density_min")];
  if (peaks.every(Boolean)) add("peaks", "Δ*ρ* máx., mín. (e Å^−3^)", "Δ*ρ* max., min. (e Å^−3^)", peaks.map((value) => clean(value!).replace("-", "−")).join(", "));
  const ccdc = get("_database_code_depnum_ccdc_archive");
  if (ccdc) add("ccdc", "CCDC", "CCDC", clean(ccdc).replace(/^CCDC\s*/i, ""));
  addText("cod", "COD", "COD", "_cod_database_code");
  addText("doi", "DOI", "DOI", "_journal_paper_doi");
  return { rows, checks, edited };
}

/** "I > 2σ(I)" from the many ways in which files write it. */
function threshold(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const same = /^(I|F\^2\^|F)?\s*(>=?)\s*(\d+(?:\.\d+)?)\s*\*?\s*(?:[\\/]+s|sigma|sig|u|σ)\s*\(?\s*(I|F\^2\^|F)?\s*\)?$/i.exec(text.trim());
  if (!same) return clean(text);
  const quantity = (same[4] ?? same[1] ?? "I").toUpperCase().replace("^2^", "²");
  return `${quantity} ${same[2] === ">=" ? "≥" : ">"} ${Number(same[3])}σ(${quantity})`;
}

const cellOf = (text: string) => (/[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);
export const crystalCsv = ({ rows }: CrystalData, language: "es" | "en"): string => `\uFEFF${rows.map(({ label, value, calculated }) => [plainText(label[language]), plainText(value[language]), calculated ? (language === "es" ? "calculado" : "calculated") : (language === "es" ? "archivo" : "file")].map(cellOf).join(",")).join("\r\n")}\r\n`;
export const crystalPlain = ({ rows }: CrystalData, language: "es" | "en"): string => rows.map(({ label, value }) => `${plainText(label[language])}\t${plainText(value[language])}`).join("\r\n");
/** Table with the three lines of a journal, to paste in a document. */
export function crystalHtml({ rows }: CrystalData, language: "es" | "en"): string {
  const line = "1px solid black";
  return `<table style="border-collapse:collapse;border-top:${line};border-bottom:${line}"><tbody>${rows.map(({ label, value }) => `<tr><td style="padding:1px 16px 1px 4px">${htmlText(label[language])}</td><td style="padding:1px 4px">${htmlText(value[language])}</td></tr>`).join("")}</tbody></table>`;
}
