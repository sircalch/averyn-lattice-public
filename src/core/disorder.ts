import { VAN_DER_WAALS } from "./atomRadii";
import { bondsByDistance, BOND_TOLERANCE_ANGSTROM, covalentRadius, forEachPair, type Bond } from "./bonds";
import { cifDisorder } from "./cif";
import { isPartialSite } from "./occupancy";
import type { AtomicSite, StructureData, Vec3 } from "./structure";

/** Alternative that an atom belongs to, as the CIF declares it. */
export interface DisorderPart {
  /** Set of alternatives, or "." when the file gives none. */
  readonly assembly: string;
  /** Atoms of different groups are never present together. A negative group excludes its own symmetry copies too. */
  readonly group: number;
  /** Position of the listed atom, Å, before any symmetry operation. */
  readonly listed: Vec3;
}
export type Disorder = ReadonlyMap<string, DisorderPart>;

/** Declared alternatives of a structure as it is in its file, by site id, or nothing if there are none. */
export function readDisorder(structure: StructureData): Disorder | undefined {
  if (structure.operations?.length || structure.format !== "cif" || !/_atom_site_disorder_group/i.test(structure.sourceText)) return undefined;
  let found: Map<string, DisorderPart>;
  try {
    found = cifDisorder(structure.sourceText, structure.metadata.record ? Number(structure.metadata.record) - 1 : undefined);
  } catch {
    return undefined;
  }
  const ids = new Set(structure.sites.map((site) => site.id));
  return found.size && [...found.keys()].every((id) => ids.has(id)) ? found : undefined;
}

const LISTED_TOLERANCE_ANGSTROM = 0.01;
const separation = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const sameSet = (a: DisorderPart, b: DisorderPart) => a.assembly === b.assembly || a.assembly === "." || b.assembly === ".";

/** With a sum above 1, both are present at least some of the time, whatever the groups say. */
const canExclude = (first: AtomicSite, second: AtomicSite) => (first.occupancy ?? 1) + (second.occupancy ?? 1) <= 1.02;

/** Whether two atoms at that distance belong to different alternatives. */
function apart(a: DisorderPart | undefined, b: DisorderPart | undefined, distance: number): boolean {
  if (!a || !b) return false;
  if (a.group !== b.group) return true;
  // The copies that belong together keep the distance of the listed atoms.
  return a.group < 0 && Math.abs(separation(a.listed, b.listed) - distance) > LISTED_TOLERANCE_ANGSTROM;
}

/**
 * Whether two atoms cannot be bonded: they are of different alternatives, or both partial and closer than any bond.
 * As in SHELXL, groups with different numbers are not bonded, even in different assemblies.
 */
export function cannotBond(first: AtomicSite, second: AtomicSite, distance: number, disorder: Disorder | undefined, idOf: (id: string) => string = (id) => id): boolean {
  if (!canExclude(first, second)) return false;
  if (apart(disorder?.get(idOf(first.id)), disorder?.get(idOf(second.id)), distance)) return true;
  return isPartialSite(first) && isPartialSite(second)
    && distance < 0.7 * ((covalentRadius(first.element) ?? 0) + (covalentRadius(second.element) ?? 0));
}

const bondLength = ([first, second, shift = [0, 0, 0]]: Bond) => separation(first.position, [second.position[0] + shift[0], second.position[1] + shift[1], second.position[2] + shift[2]]);

/** Bonds without those that join two alternatives. */
export function withoutAlternativeBonds(bonds: readonly Bond[], disorder: Disorder | undefined, idOf?: (id: string) => string): Bond[] {
  return bonds.filter((bond) => !cannotBond(bond[0], bond[1], bondLength(bond), disorder, idOf));
}

/**
 * Sites left when, wherever the file declares alternatives, only the most occupied one is kept.
 * Atoms of one group that are bonded, or bonded to the same ordered atom, are kept or left out together if their occupancies agree.
 */
export function mainAlternative({ sites, cell, pbc }: StructureData, disorder: Disorder): ReadonlySet<string> {
  const part = sites.map((site) => (isPartialSite(site) ? disorder.get(site.id) : undefined));
  const parent = sites.map((_, index) => index);
  const root = (index: number): number => {
    let at = index;
    while (parent[at] !== at) at = parent[at] = parent[parent[at]!]!;
    return at;
  };
  const clashes: [number, number][] = [];
  const relate = (i: number, j: number, distance: number, joined: boolean) => {
    if (!sameSet(part[i]!, part[j]!)) return;
    if (apart(part[i], part[j], distance)) {
      if (canExclude(sites[i]!, sites[j]!)) clashes.push([i, j]);
    } else if (joined && Math.abs(sites[i]!.occupancy! - sites[j]!.occupancy!) < 0.02) parent[root(i)] = root(j);
  };
  const radius = (index: number) => covalentRadius(sites[index]!.element) ?? 0;
  const wide = (index: number) => VAN_DER_WAALS[sites[index]!.element] ?? radius(index) + 0.8;
  const attached = new Map<number, { index: number; position: Vec3 }[]>();
  const reach = 2 * Math.max(0, ...sites.map((_, index) => Math.max(radius(index) + BOND_TOLERANCE_ANGSTROM / 2, 0.35 * wide(index))));
  forEachPair(sites, cell, pbc, reach, (i, j, distance, shift = [0, 0, 0]) => {
    if (!part[i] && !part[j]) return;
    const bonded = distance >= 0.4 && distance <= radius(i) + radius(j) + BOND_TOLERANCE_ANGSTROM;
    if (part[i] && part[j]) {
      // Alternatives also exclude each other at distances that no contact reaches.
      if (bonded || distance < 0.7 * (wide(i) + wide(j))) relate(i, j, distance, bonded);
    } else if (bonded) {
      const [ordered, other, sign] = part[i] ? [j, i, -1] : [i, j, 1];
      const at = sites[other]!.position;
      const position: Vec3 = [at[0] + sign * shift[0], at[1] + sign * shift[1], at[2] + sign * shift[2]];
      attached.set(ordered, [...(attached.get(ordered) ?? []), { index: other, position }]);
    }
  });
  for (const list of attached.values()) list.forEach((first, k) => {
    for (const second of list.slice(k + 1)) relate(first.index, second.index, separation(first.position, second.position), true);
  });
  const fragments = new Map<number, number[]>();
  part.forEach((value, index) => { if (value) fragments.set(root(index), [...(fragments.get(root(index)) ?? []), index]); });
  const rivals = new Map<number, Set<number>>();
  for (const [i, j] of clashes) for (const [a, b] of [[root(i), root(j)], [root(j), root(i)]] as const) if (a !== b) rivals.set(a, (rivals.get(a) ?? new Set()).add(b));
  const order = [...fragments].map(([id, members]) => ({
    id, members,
    occupancy: members.reduce((sum, index) => sum + sites[index]!.occupancy!, 0) / members.length,
    group: Math.abs(part[members[0]!]!.group),
  })).sort((a, b) => (Math.abs(a.occupancy - b.occupancy) > 1e-3 ? b.occupancy - a.occupancy : a.group - b.group || a.members[0]! - b.members[0]!));
  const kept = new Set<number>();
  for (const { id } of order) if (![...(rivals.get(id) ?? [])].some((rival) => kept.has(rival))) kept.add(id);
  return new Set(sites.filter((_, index) => !part[index] || kept.has(root(index))).map((site) => site.id));
}

export const possibleBonds = (structure: Pick<StructureData, "sites" | "cell" | "pbc">, disorder: Disorder | undefined): Bond[] =>
  withoutAlternativeBonds(bondsByDistance(structure.sites, structure.cell, structure.pbc), disorder);
