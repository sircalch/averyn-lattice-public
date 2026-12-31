import { BOND_TOLERANCE_ANGSTROM, covalentRadius } from "./bonds";
import { angleDegrees } from "./measurements";
import { isMetal } from "./polyhedra";
import { cartesianToFractional, fractionalToCartesian, type AtomicSite, type StructureData, type Vec3 } from "./structure";
import { csvOf } from "./studyExport";
import type { Uncertainty } from "./uncertainties";

/** Closer than this, two sites are alternatives for one atom, not neighbours. */
const MINIMUM_ANGSTROM = 0.4;
export const MAX_REACH_ANGSTROM = 6;
export const MAX_ANGLES = 200_000;

type Geometry = Pick<StructureData, "sites" | "cell" | "pbc">;
export interface Neighbour {
  readonly index: number;
  readonly site: AtomicSite;
  readonly position: Vec3;
  /** Cell of the neighbour, counted from the cell of the centre. */
  readonly cell: Vec3;
  readonly distance: number;
}
export interface NeighbourAngle { readonly first: Neighbour; readonly last: Neighbour; readonly degrees: number }

/**
 * Finds the neighbours of an atom, nearest first, in every periodic image that is close enough.
 * Without `reach`, neighbours are the atoms closer than the sum of covalent radii + 0.4 Å; in a compound,
 * metal–metal contacts are left out, as in the polyhedra. With `reach` (Å), every atom closer than it.
 */
export function neighbourFinder({ sites, cell, pbc }: Geometry, reach?: number): (index: number) => Neighbour[] {
  const fractional = cell ? sites.map((site) => cartesianToFractional(site.position, cell)) : [];
  const inverse = cell ? ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as const).map((axis) => cartesianToFractional(axis, cell)) : [];
  // Largest change of each fractional coordinate along 1 Å.
  const perAngstrom = [0, 1, 2].map((axis) => Math.hypot(...inverse.map((column) => column[axis]!)));
  const radii = sites.map((site) => covalentRadius(site.element));
  const find = (index: number, skipMetals: boolean): Neighbour[] => {
    const centre = sites[index]!;
    const found: Neighbour[] = [];
    sites.forEach((site, other) => {
      if (skipMetals && isMetal(centre.element) && isMetal(site.element)) return;
      const limit = reach ?? (radii[index] ?? NaN) + (radii[other] ?? NaN) + BOND_TOLERANCE_ANGSTROM;
      if (!(limit > 0)) return;
      const add = (shift: Vec3, translation: Vec3) => {
        const position: Vec3 = [site.position[0] + translation[0], site.position[1] + translation[1], site.position[2] + translation[2]];
        const distance = Math.hypot(position[0] - centre.position[0], position[1] - centre.position[1], position[2] - centre.position[2]);
        if (distance >= MINIMUM_ANGSTROM && distance <= limit) found.push({ index: other, site, position, cell: shift, distance });
      };
      if (!cell) { if (other !== index) add([0, 0, 0], [0, 0, 0]); return; }
      const [i, j, k] = [0, 1, 2].map((axis) => {
        if (!pbc[axis]) return [0, 0] as const;
        const delta = fractional[other]![axis]! - fractional[index]![axis]!;
        const margin = limit * perAngstrom[axis]! + 1e-9;
        return [Math.ceil(-delta - margin), Math.floor(-delta + margin)] as const;
      }) as [readonly [number, number], readonly [number, number], readonly [number, number]];
      for (let a = i[0]; a <= i[1]; a += 1) for (let b = j[0]; b <= j[1]; b += 1) for (let c = k[0]; c <= k[1]; c += 1) {
        if (other !== index || a || b || c) add([a, b, c], a || b || c ? fractionalToCartesian([a, b, c], cell) : [0, 0, 0]);
      }
    });
    return found.sort((a, b) => a.distance - b.distance || a.index - b.index);
  };
  // As in the polyhedra: with a metal bonded to a nonmetal anywhere, metal–metal contacts are not bonds.
  const compound = reach === undefined && sites.some((site) => !isMetal(site.element))
    && sites.some((site, index) => isMetal(site.element) && find(index, false).some((item) => !isMetal(item.site.element)));
  return (index) => find(index, compound);
}

export function neighbourAngles(centre: AtomicSite, neighbours: readonly Neighbour[]): NeighbourAngle[] {
  return neighbours.flatMap((first, i) => neighbours.slice(i + 1).map((last) => ({ first, last, degrees: angleDegrees(first.position, centre.position, last.position) })));
}

export interface Shape {
  readonly mean: number;
  /** Baur distortion index: mean |l − l̄| / l̄. */
  readonly distortion: number;
  /** τ₄ (Yang, Powell and Houser, 2007): 1 tetrahedral, 0 square planar. */
  readonly tau4?: number;
  /** τ₅ (Addison et al., 1984): 1 trigonal bipyramidal, 0 square pyramidal. */
  readonly tau5?: number;
  /** Bond angle variance of an octahedron, degrees² (Robinson et al., 1971). */
  readonly angleVariance?: number;
}

export function coordinationShape(neighbours: readonly Neighbour[], angles: readonly NeighbourAngle[]): Shape | undefined {
  const count = neighbours.length;
  if (!count) return undefined;
  const mean = neighbours.reduce((sum, item) => sum + item.distance, 0) / count;
  const distortion = neighbours.reduce((sum, item) => sum + Math.abs(item.distance - mean), 0) / count / mean;
  const sorted = [...angles].sort((a, b) => b.degrees - a.degrees);
  const [largest, second] = sorted.map((item) => item.degrees);
  const base = { mean, distortion };
  if (count === 4) return { ...base, tau4: (360 - largest! - second!) / 141 };
  if (count === 5) return { ...base, tau5: (largest! - second!) / 60 };
  if (count === 6) {
    // Three separate pairs of opposite atoms make an octahedron; a trigonal prism has none.
    const opposite = sorted.slice(0, 3);
    if (new Set(opposite.flatMap((item) => [item.first, item.last])).size === 6 && opposite[2]!.degrees > 145) {
      return { ...base, angleVariance: sorted.slice(3).reduce((sum, item) => sum + (item.degrees - 90) ** 2, 0) / 11 };
    }
  }
  return base;
}

/** Empty when the file does not allow it: 0 means fixed by symmetry. */
const suText = (su: number | undefined, digits: number) => su === undefined ? "" : su === 0 ? "0" : su.toFixed(digits);
const cellText = (cell: Vec3) => cell.some(Boolean) ? cell.join(" ") : "";

/** Distances around the chosen atoms. For several atoms, each distance is written once. */
export function distancesCsv(structure: Geometry, indices: readonly number[], reach?: number, uncertainty?: Uncertainty): string {
  const find = neighbourFinder(structure, reach);
  const done = new Set<string>();
  const rows = indices.flatMap((index) => find(index).flatMap((item) => {
    const back = [item.index, index, ...item.cell.map((value) => -value)].map(Number).join();
    if (done.has(back)) return [];
    done.add([index, item.index, ...item.cell].join());
    const centre = structure.sites[index]!;
    return [{ atom_1: centre.label, element_1: centre.element, atom_2: item.site.label, element_2: item.site.element, cell_2: cellText(item.cell), distance_angstrom: item.distance.toFixed(4), ...(uncertainty ? { distance_su: suText(uncertainty([centre, { id: item.site.id, position: item.position }]), 5) } : {}), occupancy_1: centre.occupancy ?? 1, occupancy_2: item.site.occupancy ?? 1 }];
  }));
  return csvOf(["atom_1", "element_1", "atom_2", "element_2", "cell_2", "distance_angstrom", ...(uncertainty ? ["distance_su"] : []), "occupancy_1", "occupancy_2"], rows);
}

/** Undefined when there are more than `MAX_ANGLES`, as with a long distance in a large structure. */
export function anglesCsv(structure: Geometry, indices: readonly number[], reach?: number, uncertainty?: Uncertainty): string | undefined {
  const find = neighbourFinder(structure, reach);
  const shells = indices.map((index) => [index, find(index)] as const);
  if (shells.reduce((sum, [, { length }]) => sum + length * (length - 1) / 2, 0) > MAX_ANGLES) return undefined;
  const rows = shells.flatMap(([index, neighbours]) => {
    const centre = structure.sites[index]!;
    return neighbourAngles(centre, neighbours).map(({ first, last, degrees }) => ({ atom_1: first.site.label, cell_1: cellText(first.cell), vertex: centre.label, atom_2: last.site.label, cell_2: cellText(last.cell), angle_degrees: degrees.toFixed(3), ...(uncertainty ? { angle_su: suText(uncertainty([{ id: first.site.id, position: first.position }, centre, { id: last.site.id, position: last.position }]), 4) } : {}) }));
  });
  return csvOf(["atom_1", "cell_1", "vertex", "atom_2", "cell_2", "angle_degrees", ...(uncertainty ? ["angle_su"] : [])], rows);
}
