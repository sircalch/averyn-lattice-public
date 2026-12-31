import { cifDisplacements } from "./cif";
import type { StructureData, Vec3 } from "./structure";

/** Mean-square displacement tensor in Å², on the same Cartesian axes as the positions: xx, yy, zz, yz, xz, xy. */
export type DisplacementTensor = readonly [number, number, number, number, number, number];
export interface Displacement { readonly tensor: DisplacementTensor; readonly isotropic: boolean }

/** B = 8π²U. */
export const B_PER_U = 8 * Math.PI ** 2;

export const isotropicDisplacement = (u: number): Displacement => ({ tensor: [u, u, u, 0, 0, 0], isotropic: true });

/** ANISOU holds U × 10⁴ on the axes of the coordinates. B alone is not used: predicted models store a confidence there. */
function pdbDisplacements(structure: StructureData): Map<string, Displacement> {
  const bySerial = new Map<string, Displacement>();
  const isotropic = new Map<string, Displacement>();
  for (const line of structure.sourceText.split(/\r?\n/)) {
    const record = line.slice(0, 6).trim();
    if (record === "ENDMDL") break;
    const serial = line.slice(6, 11).trim();
    if (record === "ANISOU") {
      const fields = [0, 1, 2, 3, 4, 5].map((index) => line.slice(28 + 7 * index, 35 + 7 * index).trim());
      if (fields.some((field) => !/^-?\d+$/.test(field))) continue;
      const [xx, yy, zz, xy, xz, yz] = fields.map((field) => Number(field) / 1e4) as [number, number, number, number, number, number];
      bySerial.set(serial, { tensor: [xx, yy, zz, yz, xz, xy], isotropic: false });
    } else if (record === "ATOM" || record === "HETATM") {
      const b = Number(line.slice(60, 66).trim() || NaN);
      if (b > 0) isotropic.set(serial, isotropicDisplacement(b / B_PER_U));
    }
  }
  const found = new Map<string, Displacement>();
  for (const site of structure.sites) {
    const serial = site.id.split(":")[1] ?? "";
    const value = bySerial.get(serial) ?? isotropic.get(serial);
    if (value) found.set(site.id, value);
  }
  return found;
}

/**
 * Displacements of a structure as it is in its file, by site id, or nothing when the file has no anisotropic ones.
 * They describe the measured atoms, so an edited structure has none.
 */
export function readDisplacements(structure: StructureData): ReadonlyMap<string, Displacement> | undefined {
  // Choosing one alternative moves no atom, so the tensors of the file are still those of the atoms that stay.
  const chosen = structure.operations?.[0]?.type === "keep-main-alternative" ? structure.operations[0] : undefined;
  if ((structure.operations?.length ?? 0) > (chosen ? 1 : 0)) return undefined;
  let found: Map<string, Displacement> | undefined;
  if (structure.format === "pdb" && /^ANISOU/m.test(structure.sourceText)) found = pdbDisplacements(structure);
  if (structure.format === "cif" && /_atom_site_aniso/i.test(structure.sourceText)) {
    try {
      found = cifDisplacements(structure.sourceText, structure.metadata.record ? Number(structure.metadata.record) - 1 : undefined);
    } catch {
      return undefined;
    }
    const ids = new Set((chosen?.previousSites ?? structure.sites).map((site) => site.id));
    for (const id of found.keys()) if (!ids.has(id)) return undefined;
  }
  return found && [...found.values()].some((item) => !item.isotropic) ? found : undefined;
}

export interface PrincipalAxes {
  /** Unit vectors, right-handed, in the order of `rms`. */
  readonly axes: readonly [Vec3, Vec3, Vec3];
  /** Root-mean-square displacement along each axis in Å, smallest first. */
  readonly rms: Vec3;
}

/** Axes of the displacement ellipsoid, or nothing if the tensor is not positive definite and has no ellipsoid. */
export function principalAxes([xx, yy, zz, yz, xz, xy]: DisplacementTensor): PrincipalAxes | undefined {
  const a = [[xx, xy, xz], [xy, yy, yz], [xz, yz, zz]];
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const size = Math.max(...a.flat().map(Math.abs));
  if (!Number.isFinite(size) || size === 0) return undefined;
  // Jacobi rotations: for a 3 × 3 symmetric matrix a few sweeps reach machine precision.
  for (let sweep = 0; sweep < 50 && Math.abs(a[0]![1]!) + Math.abs(a[0]![2]!) + Math.abs(a[1]![2]!) > size * 1e-15; sweep += 1) {
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]] as const) {
      const off = a[p]![q]!;
      if (off === 0) continue;
      const theta = (a[q]![q]! - a[p]![p]!) / (2 * off);
      const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.hypot(theta, 1));
      const c = 1 / Math.hypot(t, 1);
      const s = t * c;
      for (let k = 0; k < 3; k += 1) [a[k]![p], a[k]![q]] = [c * a[k]![p]! - s * a[k]![q]!, s * a[k]![p]! + c * a[k]![q]!];
      for (let k = 0; k < 3; k += 1) [a[p]![k], a[q]![k]] = [c * a[p]![k]! - s * a[q]![k]!, s * a[p]![k]! + c * a[q]![k]!];
      for (let k = 0; k < 3; k += 1) [v[k]![p], v[k]![q]] = [c * v[k]![p]! - s * v[k]![q]!, s * v[k]![p]! + c * v[k]![q]!];
    }
  }
  const order = [0, 1, 2].sort((i, j) => a[i]![i]! - a[j]![j]!);
  const values = order.map((i) => a[i]![i]!);
  if (values[0]! <= size * 1e-9) return undefined;
  const [first, second] = order.map((i) => v.map((row) => row[i]!) as unknown as Vec3) as [Vec3, Vec3];
  const third: Vec3 = [first[1] * second[2] - first[2] * second[1], first[2] * second[0] - first[0] * second[2], first[0] * second[1] - first[1] * second[0]];
  return { axes: [first, second, third], rms: values.map(Math.sqrt) as unknown as Vec3 };
}

/** Probability that a trivariate normal displacement stays within `k` standard deviations. */
export function enclosedProbability(k: number): number {
  // Simpson's rule on the Maxwell density: smooth, so 200 intervals give more digits than are drawn.
  const density = (x: number) => Math.sqrt(2 / Math.PI) * x * x * Math.exp(-x * x / 2);
  let sum = density(k);
  for (let index = 1; index < 200; index += 1) sum += density(k * index / 200) * (index % 2 ? 4 : 2);
  return sum * k / 600;
}

/** Semi-axis, in rms displacements, of the ellipsoid that holds the atom with that probability: 1.5382 for 0.5. */
export function probabilityScale(probability: number): number {
  let low = 0;
  let high = 10;
  for (let step = 0; step < 60; step += 1) {
    const middle = (low + high) / 2;
    if (enclosedProbability(middle) < probability) low = middle; else high = middle;
  }
  return (low + high) / 2;
}
