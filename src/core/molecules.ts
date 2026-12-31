import type { Bond } from "./bonds";
import type { AtomicSite, StructureData, Vec3 } from "./structure";
import { cartesianToFractional } from "./structure";

export interface WholeMolecules {
  /** The same atoms, each moved by whole cells so that every molecule is in one piece. */
  readonly sites: readonly AtomicSite[];
  /** Molecule of each atom, by site id. */
  readonly moleculeOf: ReadonlyMap<string, number>;
  /** Molecules whose bonds go on from cell to cell (chains, layers, frameworks): their atoms are not moved. */
  readonly endless: ReadonlySet<number>;
  readonly count: number;
}

const NONE: Vec3 = [0, 0, 0];

/** Join the pieces that the cell boundaries cut, following `bonds` found with the cell. A display aid. */
export function wholeMolecules(structure: StructureData, bonds: readonly Bond[]): WholeMolecules {
  const { sites, cell } = structure;
  const neighbours = new Map<string, { id: string; shift: Vec3 }[]>(sites.map((site) => [site.id, []]));
  for (const [first, second, shift = NONE] of bonds) {
    neighbours.get(first.id)?.push({ id: second.id, shift });
    neighbours.get(second.id)?.push({ id: first.id, shift: [-shift[0], -shift[1], -shift[2]] });
  }
  const byId = new Map(sites.map((site) => [site.id, site]));
  const moleculeOf = new Map<string, number>();
  const moved = new Map<string, Vec3>();
  const endless = new Set<number>();
  let count = 0;
  for (const site of sites) {
    if (moleculeOf.has(site.id)) continue;
    const molecule = count;
    count += 1;
    const members = [site.id];
    moleculeOf.set(site.id, molecule);
    moved.set(site.id, NONE);
    for (let next = 0; next < members.length; next += 1) {
      const here = moved.get(members[next]!)!;
      for (const { id, shift } of neighbours.get(members[next]!)!) {
        const there: Vec3 = [here[0] + shift[0], here[1] + shift[1], here[2] + shift[2]];
        const known = moved.get(id);
        if (!known) {
          moved.set(id, there);
          moleculeOf.set(id, molecule);
          members.push(id);
        } else if (Math.hypot(known[0] - there[0], known[1] - there[1], known[2] - there[2]) > 0.01) {
          endless.add(molecule);
        }
      }
    }
    if (endless.has(molecule)) {
      for (const id of members) moved.set(id, NONE);
    } else if (cell && members.length > 1) {
      // The middle of the molecule goes inside the cell.
      const middle = [0, 1, 2].map((axis) => members.reduce((sum, id) => sum + byId.get(id)!.position[axis]! + moved.get(id)![axis]!, 0) / members.length) as unknown as Vec3;
      const whole = cartesianToFractional(middle, cell).map((value, axis) => (structure.pbc[axis] ? Math.floor(value + 1e-6) : 0));
      const back = [0, 1, 2].map((axis) => whole.reduce((sum, value, k) => sum + value * cell.vectors[k]![axis]!, 0));
      for (const id of members) moved.set(id, moved.get(id)!.map((value, axis) => value - back[axis]!) as unknown as Vec3);
    }
  }
  return {
    sites: sites.map((site) => {
      const by = moved.get(site.id)!;
      return by.every((value) => Math.abs(value) < 1e-9) ? site : { ...site, position: [site.position[0] + by[0], site.position[1] + by[1], site.position[2] + by[2]] };
    }),
    moleculeOf,
    endless,
    count,
  };
}
