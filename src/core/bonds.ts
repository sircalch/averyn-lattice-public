import { ELEMENT_SYMBOLS } from "./elements";
import type { AtomicSite, Cell, Vec3 } from "./structure";

/** Covalent radii in Å, atomic-number order H to Cm (Cordero et al., 2008, as tabulated by ASE). */
const RADII = "0.31 0.28 1.28 0.96 0.84 0.76 0.71 0.66 0.57 0.58 1.66 1.41 1.21 1.11 1.07 1.05 1.02 1.06 2.03 1.76 1.70 1.60 1.53 1.39 1.39 1.32 1.26 1.24 1.32 1.22 1.22 1.20 1.19 1.20 1.20 1.16 2.20 1.95 1.90 1.75 1.64 1.54 1.47 1.46 1.42 1.39 1.45 1.44 1.42 1.39 1.39 1.38 1.39 1.40 2.44 2.15 2.07 2.04 2.03 2.01 1.99 1.98 1.98 1.96 1.94 1.92 1.92 1.89 1.90 1.87 1.87 1.75 1.70 1.62 1.51 1.44 1.41 1.36 1.36 1.32 1.45 1.46 1.48 1.40 1.50 1.50 2.60 2.21 2.15 2.06 2.00 1.96 1.90 1.87 1.80 1.69".split(" ").map(Number);
export function covalentRadius(element: string): number | undefined {
  return RADII[ELEMENT_SYMBOLS.indexOf(element)];
}

export const BOND_TOLERANCE_ANGSTROM = 0.4;
const MINIMUM_BOND_ANGSTROM = 0.4;

/** Two bonded sites; `shift` moves the second to the periodic image that is bonded. */
export type Bond = readonly [AtomicSite, AtomicSite, Vec3?];

interface Point { readonly index: number; readonly position: Vec3; readonly shift?: Vec3; readonly positive?: boolean }

/**
 * Visits each pair of sites closer than `reach` once per periodic image, with the shift that takes the
 * second site to that image.
 */
export function forEachPair(sites: readonly AtomicSite[], cell: Cell | undefined, pbc: readonly [boolean, boolean, boolean], reach: number, visit: (first: number, second: number, distance: number, shift?: Vec3) => void): void {
  const points: Point[] = sites.map((site, index) => ({ index, position: site.position }));
  if (cell) {
    // Copies of the atoms in the neighbouring cells, kept only where one could reach an original.
    const min = [0, 1, 2].map((axis) => sites.reduce((value, site) => Math.min(value, site.position[axis]!), Infinity) - reach);
    const max = [0, 1, 2].map((axis) => sites.reduce((value, site) => Math.max(value, site.position[axis]!), -Infinity) + reach);
    const steps = pbc.map((periodic) => periodic ? [-1, 0, 1] : [0]);
    for (const i of steps[0]!) for (const j of steps[1]!) for (const k of steps[2]!) {
      if (!i && !j && !k) continue;
      const shift = [0, 1, 2].map((axis) => i * cell.vectors[0][axis]! + j * cell.vectors[1][axis]! + k * cell.vectors[2][axis]!) as unknown as Vec3;
      sites.forEach((site, index) => {
        const position = [0, 1, 2].map((axis) => site.position[axis]! + shift[axis]!) as unknown as Vec3;
        if (position.every((value, axis) => value >= min[axis]! && value <= max[axis]!)) points.push({ index, position, shift, positive: (i || j || k) > 0 });
      });
    }
  }
  points.sort((a, b) => a.position[0] - b.position[0]);
  for (let i = 0; i < points.length; i += 1) {
    for (let j = i + 1; j < points.length; j += 1) {
      let first = points[i]!;
      let second = points[j]!;
      if (second.position[0] - first.position[0] > reach) break;
      if (first.shift && second.shift) continue;
      if (first.shift) [first, second] = [second, first];
      // A bond across the boundary is met from both ends; keep one.
      if (second.shift && (first.index > second.index || (first.index === second.index && !second.positive))) continue;
      const distance = Math.hypot(second.position[0] - first.position[0], second.position[1] - first.position[1], second.position[2] - first.position[2]);
      if (distance <= reach) visit(first.index, second.index, distance, second.shift);
    }
  }
}

/**
 * Pairs drawn as bonds when the user asks for bonds by distance. A display aid only:
 * it is not stored, exported or used by any calculation. With a cell, neighbours across a
 * periodic boundary are found in the adjacent cells.
 */
export function bondsByDistance(sites: readonly AtomicSite[], cell?: Cell, pbc: readonly [boolean, boolean, boolean] = [false, false, false]): Bond[] {
  const radii = sites.map((site) => RADII[ELEMENT_SYMBOLS.indexOf(site.element)]);
  const largest = Math.max(0, ...radii.map((radius) => radius ?? 0));
  const bonds: Bond[] = [];
  forEachPair(sites, cell, pbc, 2 * largest + BOND_TOLERANCE_ANGSTROM, (first, second, distance, shift) => {
    const radius = radii[first];
    const other = radii[second];
    if (radius === undefined || other === undefined) return;
    if (distance < MINIMUM_BOND_ANGSTROM || distance > radius + other + BOND_TOLERANCE_ANGSTROM) return;
    bonds.push(shift ? [sites[first]!, sites[second]!, shift] : [sites[first]!, sites[second]!]);
  });
  return bonds;
}

/** No chemical bond is this short (H–H is 0.74 Å). */
export const OVERLAP_ANGSTROM = 0.5;

/** Pairs of atoms on nearly the same place. Species or disordered positions that share a site up to full occupancy do not count. */
export function overlappingAtoms(sites: readonly AtomicSite[], cell?: Cell, pbc: readonly [boolean, boolean, boolean] = [false, false, false]): { readonly first: AtomicSite; readonly second: AtomicSite; readonly distance: number }[] {
  const pairs = new Map<string, { first: AtomicSite; second: AtomicSite; distance: number }>();
  forEachPair(sites, cell, pbc, OVERLAP_ANGSTROM, (i, j, distance) => {
    const first = sites[i]!;
    const second = sites[j]!;
    if (i === j || (first.occupancy ?? 1) + (second.occupancy ?? 1) <= 1.02) return; // 0.775 + 0.225 is often printed as 0.78 + 0.23
    const known = pairs.get(`${i}:${j}`);
    if (!known || distance < known.distance) pairs.set(`${i}:${j}`, { first, second, distance });
  });
  return [...pairs.values()].sort((a, b) => a.distance - b.distance);
}
