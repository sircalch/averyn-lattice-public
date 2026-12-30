import { normalizeElement } from "./elements";
import { operationToXyz } from "./spaceGroup";
import type { FoundSymmetry } from "./symmetryFinder";
import { cartesianToFractional, ensureInputSize, MAX_COORDINATE_MAGNITUDE_ANGSTROM, MAX_RENDER_SITES, StructureInputError, type AtomicSite, type Cell, type StructureData, type Vec3 } from "./structure";

export interface CifExport {
  readonly filename: string;
  readonly mimeType: string;
  readonly content: string;
}

const DECIMALS = 8;

function fixed(value: number): string {
  const text = value.toFixed(DECIMALS).replace(/0+$/, "").replace(/\.$/, "");
  return text === "-0" ? "0" : text;
}

/** One printable ASCII line that cannot end the quoted CIF value it is written in. */
function safeText(value: string): string {
  return value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^\x20-\x7e]/g, " ").replace(/['"]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
}

function stemOf(value: string): string {
  return value.replace(/\.(?:cif|mmcif|xyz|extxyz|poscar|contcar|pdb)$/i, "");
}

function safeFilename(value: string): string {
  const safe = [...stemOf(value)].map((character) => /[<>:"/\\|?*]/.test(character) || character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127 ? "-" : character).join("").trim().slice(0, 80);
  return `${safe || "structure"}.cif`;
}

function cross(left: Vec3, right: Vec3): Vec3 {
  return [left[1] * right[2] - left[2] * right[1], left[2] * right[0] - left[0] * right[2], left[0] * right[1] - left[1] * right[0]];
}

const dot = (left: Vec3, right: Vec3) => left[0] * right[0] + left[1] * right[1] + left[2] * right[2];

interface CifRow { readonly site: AtomicSite; readonly fractional: Vec3; readonly multiplicity: number }

/** Atoms per cell, weighted by occupancy, with C and H first as CIF asks. */
function cellFormula(rows: readonly CifRow[]): string {
  const counts = new Map<string, number>();
  for (const { site, multiplicity } of rows) counts.set(site.element, (counts.get(site.element) ?? 0) + (site.occupancy ?? 1) * multiplicity);
  const rank = (element: string) => (counts.has("C") ? (element === "C" ? 0 : element === "H" ? 1 : 2) : 2);
  return [...counts].filter(([, count]) => count > 0)
    .sort(([left], [right]) => rank(left) - rank(right) || (left < right ? -1 : 1))
    .map(([element, count]) => {
      const value = String(Number(count.toFixed(4)));
      return value === "1" ? element : `${element}${value}`;
    }).join(" ");
}

/** Write the current structure as a CIF in P 1: every atom of the cell is listed, so no symmetry is claimed. */
export function writeCif(structure: StructureData): CifExport {
  if (!structure.cell) throw new StructureInputError("CIF export requires a unit cell.");
  if (structure.sites.length < 1 || structure.sites.length > MAX_RENDER_SITES) throw new StructureInputError(`CIF export requires between 1 and ${MAX_RENDER_SITES} sites.`);
  const vectors = structure.cell.vectors;
  if (vectors.flat().some((value) => !Number.isFinite(value) || Math.abs(value) > MAX_COORDINATE_MAGNITUDE_ANGSTROM)) throw new StructureInputError("CIF cell vectors contain non-finite or out-of-range values.");
  const volume = dot(vectors[0], cross(vectors[1], vectors[2]));
  if (Math.abs(volume) < 1e-12) throw new StructureInputError("CIF export requires a cell with volume.");

  // CIF keeps lengths and angles only, which always describe a right-handed cell. Reversing the three
  // axes of a left-handed one keeps both and avoids writing the mirror image of the structure.
  const sign = volume < 0 ? -1 : 1;
  const cell: Cell = { ...structure.cell, vectors: vectors.map((vector) => vector.map((value) => value * sign)) as unknown as Cell["vectors"] };
  const lengths = cell.vectors.map((vector) => Math.hypot(...vector)) as unknown as Vec3;
  const angle = (left: number, right: number) => (Math.atan2(Math.hypot(...cross(cell.vectors[left]!, cell.vectors[right]!)), dot(cell.vectors[left]!, cell.vectors[right]!)) * 180) / Math.PI;
  const rows = structure.sites.map((site) => {
    if (site.position.some((value) => !Number.isFinite(value) || Math.abs(value) > MAX_COORDINATE_MAGNITUDE_ANGSTROM)) {
      throw new StructureInputError("CIF export requires valid element symbols and finite in-range Cartesian positions.");
    }
    return { site, fractional: cartesianToFractional(site.position, cell), multiplicity: 1 };
  });
  return compose(structure.name, { lengths, angles: [angle(1, 2), angle(0, 2), angle(0, 1)] }, Math.abs(volume), { name: "P 1", number: 1, operations: ["x, y, z"] }, rows);
}

/** Write a structure in its conventional cell with the space group found: one atom of each equivalent set. */
export function writeSymmetricCif(structure: StructureData, symmetry: FoundSymmetry): CifExport {
  const { setting, parameters, unique, operations } = symmetry;
  const [cosAlpha, cosBeta, cosGamma] = parameters.angles.map((value) => Math.cos((value * Math.PI) / 180)) as [number, number, number];
  const volume = parameters.lengths[0] * parameters.lengths[1] * parameters.lengths[2] * Math.sqrt(1 - cosAlpha ** 2 - cosBeta ** 2 - cosGamma ** 2 + 2 * cosAlpha * cosBeta * cosGamma);
  return compose(`${stemOf(structure.name)}-${symmetry.symbol.replaceAll("/", "_")}`, parameters, volume, { name: symmetry.symbol, number: setting.number, hall: setting.hall, operations: operations.map(operationToXyz) }, unique);
}

/** Write the primitive cell found, in P 1. */
export function writePrimitiveCif(structure: StructureData, symmetry: FoundSymmetry): CifExport {
  const { vectors, sites } = symmetry.primitive;
  return writeCif({ ...structure, name: `${stemOf(structure.name)}-primitive`, cell: { ...structure.cell!, vectors }, sites: sites.map(({ site, position }) => ({ ...site, position })) });
}

function compose(
  name: string,
  { lengths, angles }: { readonly lengths: Vec3; readonly angles: Vec3 },
  volume: number,
  group: { readonly name: string; readonly number: number; readonly hall?: string; readonly operations: readonly string[] },
  rows: readonly CifRow[],
): CifExport {
  const counters = new Map<string, number>();
  const lines = rows.map(({ site, fractional, multiplicity }) => {
    if (normalizeElement(site.element) !== site.element) throw new StructureInputError("CIF export requires valid element symbols and finite in-range Cartesian positions.");
    const occupancy = site.occupancy ?? 1;
    if (!Number.isFinite(occupancy) || occupancy < 0) throw new StructureInputError("CIF export requires valid occupancies.");
    const number = (counters.get(site.element) ?? 0) + 1;
    counters.set(site.element, number);
    const symbol = site.element === "H" && site.isotopeMassNumber === 2 ? "D" : site.element === "H" && site.isotopeMassNumber === 3 ? "T" : site.element;
    return `${site.element}${number} ${symbol}${group.hall ? ` ${multiplicity}` : ""} ${fractional.map(fixed).join(" ")} ${fixed(occupancy)}`;
  });

  const title = safeText(stemOf(name));
  const block = title.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "structure";
  const content = [
    `data_${block}`,
    "_audit_creation_method 'Averyn Lattice'",
    ...(title ? [`_chemical_name_common '${title}'`] : []),
    `_chemical_formula_sum '${cellFormula(rows)}'`,
    "_cell_formula_units_Z 1",
    ...["a", "b", "c"].map((axis, index) => `_cell_length_${axis} ${fixed(lengths[index]!)}`),
    ...["alpha", "beta", "gamma"].map((axis, index) => `_cell_angle_${axis} ${fixed(angles[index]!)}`),
    `_cell_volume ${fixed(volume)}`,
    `_space_group_name_H-M_alt '${group.name}'`,
    // Hall symbols may contain either quote, so the value goes in the one it does not use.
    ...(group.hall ? [`_space_group_name_Hall ${group.hall.includes('"') ? `'${group.hall}'` : `"${group.hall}"`}`] : []),
    `_space_group_IT_number ${group.number}`,
    "loop_",
    "_space_group_symop_operation_xyz",
    ...group.operations.map((operation) => `'${operation}'`),
    "loop_",
    "_atom_site_label",
    "_atom_site_type_symbol",
    ...(group.hall ? ["_atom_site_site_symmetry_multiplicity"] : []),
    "_atom_site_fract_x",
    "_atom_site_fract_y",
    "_atom_site_fract_z",
    "_atom_site_occupancy",
    ...lines,
    "",
  ].join("\n");
  ensureInputSize(content);
  return { filename: safeFilename(name), mimeType: "chemical/x-cif;charset=utf-8", content };
}
