import { ELEMENT_SYMBOLS } from "./elements";
import type { AtomicSite } from "./structure";

/** Covalent radii in Å, atomic-number order H to Cm (Cordero et al., 2008, as tabulated by ASE). */
const RADII = "0.31 0.28 1.28 0.96 0.84 0.76 0.71 0.66 0.57 0.58 1.66 1.41 1.21 1.11 1.07 1.05 1.02 1.06 2.03 1.76 1.70 1.60 1.53 1.39 1.39 1.32 1.26 1.24 1.32 1.22 1.22 1.20 1.19 1.20 1.20 1.16 2.20 1.95 1.90 1.75 1.64 1.54 1.47 1.46 1.42 1.39 1.45 1.44 1.42 1.39 1.39 1.38 1.39 1.40 2.44 2.15 2.07 2.04 2.03 2.01 1.99 1.98 1.98 1.96 1.94 1.92 1.92 1.89 1.90 1.87 1.87 1.75 1.70 1.62 1.51 1.44 1.41 1.36 1.36 1.32 1.45 1.46 1.48 1.40 1.50 1.50 2.60 2.21 2.15 2.06 2.00 1.96 1.90 1.87 1.80 1.69".split(" ").map(Number);
export const BOND_TOLERANCE_ANGSTROM = 0.4;
const MINIMUM_BOND_ANGSTROM = 0.4;

/**
 * Pairs drawn as bonds when the user asks for bonds by distance. A display aid only:
 * it is not stored, exported or used by any calculation. Periodic images are not considered.
 */
export function bondsByDistance(sites: readonly AtomicSite[]): (readonly [AtomicSite, AtomicSite])[] {
  const radii = sites.map((site) => RADII[ELEMENT_SYMBOLS.indexOf(site.element)]);
  const largest = Math.max(0, ...radii.map((radius) => radius ?? 0));
  const order = sites.map((_, index) => index).sort((a, b) => sites[a]!.position[0] - sites[b]!.position[0]);
  const bonds: (readonly [AtomicSite, AtomicSite])[] = [];
  for (let i = 0; i < order.length; i += 1) {
    const first = order[i]!;
    const radius = radii[first];
    if (radius === undefined) continue;
    const a = sites[first]!.position;
    for (let j = i + 1; j < order.length; j += 1) {
      const second = order[j]!;
      const b = sites[second]!.position;
      if (b[0] - a[0] > radius + largest + BOND_TOLERANCE_ANGSTROM) break;
      const other = radii[second];
      if (other === undefined) continue;
      const distance = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      if (distance >= MINIMUM_BOND_ANGSTROM && distance <= radius + other + BOND_TOLERANCE_ANGSTROM) bonds.push([sites[first]!, sites[second]!]);
    }
  }
  return bonds;
}
