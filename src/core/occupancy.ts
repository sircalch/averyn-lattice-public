import { fractionalToCartesian, type AtomicSite, type StructureData, type Vec3 } from "./structure";

/** Sites closer than this are drawn and reported as one shared position. */
const SHARED_POSITION_ANGSTROM = 0.1;

export const isPartialSite = (site: AtomicSite): boolean => site.occupancy !== undefined && site.occupancy < 1 - 1e-6;

/**
 * Groups of partially occupied sites that sit on the same position (mixed or disordered sites).
 * Only partial sites are compared: fully occupied atoms never share a position in a valid structure.
 */
export function sharedPositionGroups(structure: StructureData): AtomicSite[][] {
  const groups: AtomicSite[][] = [];
  const { cell } = structure;
  const separation = (left: AtomicSite, right: AtomicSite): number => {
    if (cell && left.fractional && right.fractional && structure.pbc.every(Boolean)) {
      const difference = left.fractional.map((value, axis) => {
        const delta = value - right.fractional![axis]!;
        return delta - Math.round(delta);
      }) as unknown as Vec3;
      return Math.hypot(...fractionalToCartesian(difference, cell));
    }
    return Math.hypot(...left.position.map((value, axis) => value - right.position[axis]!));
  };
  for (const site of structure.sites) {
    if (!isPartialSite(site)) continue;
    // Two copies of one atom site on opposite cell faces are not a shared position.
    const group = groups.find((members) => separation(members[0]!, site) < SHARED_POSITION_ANGSTROM
      && Math.hypot(...members[0]!.position.map((value, axis) => value - site.position[axis]!)) < SHARED_POSITION_ANGSTROM);
    if (group) group.push(site);
    else groups.push([site]);
  }
  return groups;
}
