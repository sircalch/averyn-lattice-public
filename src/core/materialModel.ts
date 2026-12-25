// Material records derived from a parsed structure (StructureData). Pure functions: no I/O, no rendering.
//
// What this module does: composition, reduced formula, atom count, cell volume and lattice vectors, periodicity, and two
// different notions of structural identity:
//   - exactIdentityKey: a canonical text key. Two materials share it only when composition, atom count, lattice matrix and
//     every site's fractional coordinates agree after rounding to EXACT_DECIMALS. It is an identity of the stored
//     representation, not a physical equivalence.
//   - approximatelyEquivalent: a geometric comparison under explicit tolerances (volume per atom, cell lengths and angles,
//     and a minimum-image pair-distance histogram). It can say "equivalent within tolerance" for two different
//     representations of the same structure, and it can miss equivalences that need a different cell choice, origin
//     shift, or symmetry operation beyond the tolerance. It never claims symmetry equivalence.
//
// What this module does NOT do: it never computes or stores energies, forces, band gaps or any other calculated property.
// Those belong to engine results and are not invented here.

import { cartesianToFractional, type Cell, type StructureData, type Vec3 } from "./structure";
import { ELEMENT_SYMBOLS } from "./elements";

export const MATERIAL_SCHEMA = "averyn.material/1";
export const EXACT_DECIMALS = 8;
export const DEFAULT_LENGTH_TOLERANCE_ANGSTROM = 0.05;
export const DEFAULT_RELATIVE_VOLUME_TOLERANCE = 0.01;
export const DEFAULT_ANGLE_TOLERANCE_DEGREES = 0.5;
export const DISTANCE_BIN_ANGSTROM = 0.05;
export const DISTANCE_CUTOFF_ANGSTROM = 6;

export type Periodicity = readonly [boolean, boolean, boolean];

export interface CompositionEntry {
  readonly element: string;
  readonly count: number;
  /** Atomic fraction of this element, between 0 and 1. */
  readonly fraction: number;
}

export interface MaterialSite {
  readonly element: string;
  readonly fractional: Vec3 | null;
  readonly cartesian: Vec3;
}

export interface MaterialRecord {
  readonly schema: typeof MATERIAL_SCHEMA;
  readonly name: string;
  readonly source: { readonly filename: string; readonly format: StructureData["format"] };
  readonly formula: string;
  readonly reducedFormula: string;
  readonly composition: readonly CompositionEntry[];
  readonly atomCount: number;
  /** Null when the structure has no cell (for example a molecule or a cluster). */
  readonly volumeAngstrom3: number | null;
  readonly volumePerAtomAngstrom3: number | null;
  readonly latticeVectors: readonly [Vec3, Vec3, Vec3] | null;
  readonly periodicity: Periodicity;
  readonly sites: readonly MaterialSite[];
  readonly warnings: readonly string[];
}

export class MaterialInputError extends Error {}

const ELEMENT_SET = new Set(ELEMENT_SYMBOLS);

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) [x, y] = [y, x % y];
  return x;
}

/** Hill order: carbon first, then hydrogen when carbon is present, then alphabetical. */
function hillOrder(elements: string[]): string[] {
  const hasCarbon = elements.includes("C");
  return [...elements].sort((left, right) => {
    if (hasCarbon) {
      if (left === "C") return -1;
      if (right === "C") return 1;
      if (left === "H") return -1;
      if (right === "H") return 1;
    }
    return left.localeCompare(right);
  });
}

function formulaOf(counts: ReadonlyMap<string, number>): string {
  return hillOrder([...counts.keys()])
    .map((element) => {
      const count = counts.get(element) ?? 0;
      return count === 1 ? element : `${element}${count}`;
    })
    .join("");
}

/** Hill formula with the counts as given, and the reduced form dividing by the greatest common divisor. */
export function formulasOf(counts: ReadonlyMap<string, number>): { formula: string; reducedFormula: string } {
  const divisor = [...counts.values()].reduce((acc, value) => gcd(acc, value), 0) || 1;
  const reduced = new Map<string, number>();
  for (const [element, count] of counts) reduced.set(element, count / divisor);
  return { formula: formulaOf(counts), reducedFormula: formulaOf(reduced) };
}

function wrapFraction(value: number): number {
  const wrapped = value - Math.floor(value);
  return Math.abs(wrapped - 1) < 1e-12 ? 0 : wrapped;
}

function determinant(vectors: readonly [Vec3, Vec3, Vec3]): number {
  const [a, b, c] = vectors;
  return a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
}

/**
 * Builds a material record from a parsed structure. Throws MaterialInputError for structures without sites or with an
 * unknown element symbol: such a record would be a guess.
 */
export function materialFromStructure(structure: StructureData): MaterialRecord {
  if (structure.sites.length === 0) throw new MaterialInputError("The structure has no atom sites.");
  const warnings: string[] = [];
  const counts = new Map<string, number>();
  for (const site of structure.sites) {
    const element = site.element.trim();
    if (!ELEMENT_SET.has(element)) throw new MaterialInputError(`Unknown element symbol: ${site.element}`);
    counts.set(element, (counts.get(element) ?? 0) + 1);
  }
  const atomCount = structure.sites.length;
  const { formula, reducedFormula } = formulasOf(counts);
  const composition: CompositionEntry[] = hillOrder([...counts.keys()]).map((element) => ({
    element,
    count: counts.get(element) ?? 0,
    fraction: (counts.get(element) ?? 0) / atomCount,
  }));

  const cell = structure.cell;
  const periodicity = structure.pbc;
  const anyPeriodic = periodicity.some(Boolean);
  if (anyPeriodic && !cell) warnings.push("Periodic boundary flags are set but the structure has no cell.");
  if (cell && determinant(cell.vectors) <= 0) warnings.push("The cell vectors are left-handed or degenerate.");

  const sites: MaterialSite[] = structure.sites.map((site) => {
    const fractional = site.fractional ?? null;
    const cartesian: Vec3 = site.position;
    return { element: site.element.trim(), fractional, cartesian };
  });

  return {
    schema: MATERIAL_SCHEMA,
    name: structure.name || structure.filename,
    source: { filename: structure.filename, format: structure.format },
    formula,
    reducedFormula,
    composition,
    atomCount,
    volumeAngstrom3: cell ? cell.volume : null,
    volumePerAtomAngstrom3: cell ? cell.volume / atomCount : null,
    latticeVectors: cell ? cell.vectors : null,
    periodicity,
    sites,
    warnings,
  };
}

function fractionalOf(site: MaterialSite, cell: Cell | null): Vec3 | null {
  if (site.fractional) return site.fractional;
  if (!cell) return null;
  return cartesianToFractional(site.cartesian, cell);
}

function roundKey(value: number): string {
  const rounded = Number(value.toFixed(EXACT_DECIMALS));
  return rounded === 0 ? "0" : rounded.toFixed(EXACT_DECIMALS);
}

/**
 * Canonical identity key. Sites are sorted by element and then by coordinates, so the key does not depend on the order in
 * which the file lists atoms. With a cell, coordinates are wrapped fractional coordinates. Without a cell (molecules), the
 * exact cartesian coordinates are used, so a translated molecule is a different exact representation. Returns null only
 * when a periodic structure has no usable coordinates.
 */
export function exactIdentityKey(material: MaterialRecord): string | null {
  const cellLike = material.latticeVectors ? ({ vectors: material.latticeVectors } as Cell) : null;
  const rows: string[] = [];
  for (const site of material.sites) {
    if (cellLike) {
      const fractional = fractionalOf(site, cellLike);
      if (!fractional) return null;
      rows.push(`${site.element}|${fractional.map((value) => roundKey(wrapFraction(value))).join(",")}`);
    } else {
      rows.push(`${site.element}|${site.cartesian.map(roundKey).join(",")}`);
    }
  }
  rows.sort();
  const lattice = material.latticeVectors
    ? material.latticeVectors.map((vector) => vector.map(roundKey).join(",")).join(";")
    : "no-cell";
  const pbc = material.periodicity.map((flag) => (flag ? "1" : "0")).join("");
  return [
    `formula=${material.formula}`,
    `atoms=${material.atomCount}`,
    `pbc=${pbc}`,
    `lattice=${lattice}`,
    `sites=${rows.join(";")}`,
  ].join("\n");
}

export type EquivalenceResult =
  | { status: "equivalent_within_tolerance"; notes: string[] }
  | { status: "different"; reasons: string[] }
  | { status: "undetermined"; reasons: string[] };

export interface EquivalenceTolerances {
  readonly relativeVolume?: number;
  readonly angleDegrees?: number;
  readonly distanceBinAngstrom?: number;
  readonly histogramDifference?: number;
}

function cellParameters(vectors: readonly [Vec3, Vec3, Vec3]): { lengths: Vec3; angles: Vec3 } {
  const len = (v: Vec3) => Math.hypot(v[0], v[1], v[2]);
  const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const [a, b, c] = vectors;
  const angle = (u: Vec3, v: Vec3) => (Math.acos(Math.min(1, Math.max(-1, dot(u, v) / (len(u) * len(v))))) * 180) / Math.PI;
  return { lengths: [len(a), len(b), len(c)], angles: [angle(b, c), angle(a, c), angle(a, b)] };
}

/** Minimum-image pair-distance histogram per atom, in bins of distanceBinAngstrom up to DISTANCE_CUTOFF_ANGSTROM. */
function distanceHistogram(material: MaterialRecord, binAngstrom: number): Map<string, number> | null {
  if (!material.latticeVectors) return null;
  const cell = { vectors: material.latticeVectors } as Cell;
  const fractionals: Array<{ element: string; f: Vec3 }> = [];
  for (const site of material.sites) {
    const f = fractionalOf(site, cell);
    if (!f) return null;
    fractionals.push({ element: site.element, f });
  }
  const histogram = new Map<string, number>();
  const n = fractionals.length;
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j < n; j += 1) {
      const [fi, fj] = [fractionals[i]!, fractionals[j]!];
      const diff = [0, 1, 2].map((axis) => fj.f[axis]! - fi.f[axis]! - Math.round(fj.f[axis]! - fi.f[axis]!)) as unknown as Vec3;
      // Minimum image over the 27 neighbouring translations; exact for orthogonal cells with cell lengths above the cutoff.
      let best = Infinity;
      for (const sa of [-1, 0, 1]) for (const sb of [-1, 0, 1]) for (const sc of [-1, 0, 1]) {
        const shifted: Vec3 = [diff[0] + sa, diff[1] + sb, diff[2] + sc];
        const cart = [0, 1, 2].map((axis) => shifted[0] * cell.vectors[0][axis]! + shifted[1] * cell.vectors[1][axis]! + shifted[2] * cell.vectors[2][axis]!);
        const d = Math.hypot(cart[0]!, cart[1]!, cart[2]!);
        if (!(i === j && d < 1e-9) && d < best) best = d;
      }
      if (best === Infinity || best > DISTANCE_CUTOFF_ANGSTROM) continue;
      const key = `${fi.element}-${fj.element}:${Math.floor(best / binAngstrom)}`;
      histogram.set(key, (histogram.get(key) ?? 0) + 1 / n);
    }
  }
  return histogram;
}

/**
 * Approximate geometric equivalence under explicit tolerances. Reports "undetermined" when a comparison needs data that is
 * absent (for example no lattice). A "different" result is a reason-bearing rejection under the tolerances.
 */
export function approximatelyEquivalent(a: MaterialRecord, b: MaterialRecord, tolerances: EquivalenceTolerances = {}): EquivalenceResult {
  const relativeVolume = tolerances.relativeVolume ?? DEFAULT_RELATIVE_VOLUME_TOLERANCE;
  const angleDegrees = tolerances.angleDegrees ?? DEFAULT_ANGLE_TOLERANCE_DEGREES;
  const binAngstrom = tolerances.distanceBinAngstrom ?? DISTANCE_BIN_ANGSTROM;
  const histogramDifference = tolerances.histogramDifference ?? 0.05;
  const reasons: string[] = [];

  if (a.reducedFormula !== b.reducedFormula) reasons.push(`reduced formula differs (${a.reducedFormula} vs ${b.reducedFormula})`);
  if (a.formula !== b.formula) reasons.push(`formula differs (${a.formula} vs ${b.formula})`);
  if (a.atomCount !== b.atomCount) reasons.push(`atom count differs (${a.atomCount} vs ${b.atomCount}); a supercell or primitive cell is a different representation`);
  if (reasons.length > 0) return { status: "different", reasons };

  if (!a.latticeVectors || !b.latticeVectors) {
    return { status: "undetermined", reasons: ["at least one structure has no cell; geometric equivalence is not defined for it"] };
  }
  const va = a.volumePerAtomAngstrom3 ?? 0;
  const vb = b.volumePerAtomAngstrom3 ?? 0;
  if (Math.abs(va - vb) > relativeVolume * Math.max(va, vb)) {
    reasons.push(`volume per atom differs by more than ${(relativeVolume * 100).toFixed(1)}% (${va.toFixed(4)} vs ${vb.toFixed(4)} Å³)`);
  }
  const pa = cellParameters(a.latticeVectors);
  const pb = cellParameters(b.latticeVectors);
  // Lengths and angles are compared in sorted order: an axis permutation is a different representation, not a difference.
  const sortedLengths = (lengths: Vec3) => [...lengths].sort((x, y) => x - y);
  const sortedAngles = (angles: Vec3) => [...angles].sort((x, y) => x - y);
  const la = sortedLengths(pa.lengths);
  const lb = sortedLengths(pb.lengths);
  const lengthDelta = Math.max(...la.map((value, index) => Math.abs(value - lb[index]!)));
  if (lengthDelta > DEFAULT_LENGTH_TOLERANCE_ANGSTROM) {
    reasons.push(`sorted cell lengths differ by up to ${lengthDelta.toFixed(4)} Å (tolerance ${DEFAULT_LENGTH_TOLERANCE_ANGSTROM} Å)`);
  }
  const aa = sortedAngles(pa.angles);
  const ab = sortedAngles(pb.angles);
  const angleDelta = Math.max(...aa.map((value, index) => Math.abs(value - ab[index]!)));
  if (angleDelta > angleDegrees) reasons.push(`sorted cell angles differ by up to ${angleDelta.toFixed(3)}° (tolerance ${angleDegrees}°)`);

  const ha = distanceHistogram(a, binAngstrom);
  const hb = distanceHistogram(b, binAngstrom);
  if (!ha || !hb) return { status: "undetermined", reasons: ["distance histogram needs fractional or cartesian site data"] };
  const keys = new Set([...ha.keys(), ...hb.keys()]);
  let maxDelta = 0;
  for (const key of keys) maxDelta = Math.max(maxDelta, Math.abs((ha.get(key) ?? 0) - (hb.get(key) ?? 0)));
  if (maxDelta > histogramDifference) reasons.push(`pair-distance histogram differs by up to ${maxDelta.toFixed(3)} per atom`);

  if (reasons.length > 0) return { status: "different", reasons };
  return {
    status: "equivalent_within_tolerance",
    notes: [
      "Approximate geometric match only. It does not search symmetry operations, origin shifts or alternative cell settings.",
      "Use exactIdentityKey to test whether the stored representations are identical.",
    ],
  };
}
