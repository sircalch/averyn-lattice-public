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

/** Closer than any bond, so they cannot be present together. */
const tooClose = (first: AtomicSite, second: AtomicSite, distance: number) => distance < 0.7 * ((covalentRadius(first.element) ?? 0) + (covalentRadius(second.element) ?? 0));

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
  return isPartialSite(first) && isPartialSite(second) && tooClose(first, second, distance);
}

/** Elements whose neighbours, unless bonded to each other, are never at a small angle. */
const DIRECTED_BONDS: ReadonlySet<string> = new Set(["C", "N", "O", "Si", "P", "S"]);
const MINIMUM_BOND_ANGLE_DEGREES = 75;

function angleAt(centre: Vec3, a: Vec3, b: Vec3): number {
  const u = a.map((value, axis) => value - centre[axis]!), v = b.map((value, axis) => value - centre[axis]!);
  const cosine = u.reduce((sum, value, axis) => sum + value * v[axis]!, 0) / (Math.hypot(...u) * Math.hypot(...v));
  return (Math.acos(Math.max(-1, Math.min(1, cosine))) * 180) / Math.PI;
}

const bondLength = ([first, second, shift = [0, 0, 0]]: Bond) => separation(first.position, [second.position[0] + shift[0], second.position[1] + shift[1], second.position[2] + shift[2]]);

/** Bonds without those that join two alternatives. */
export function withoutAlternativeBonds(bonds: readonly Bond[], disorder: Disorder | undefined, idOf?: (id: string) => string): Bond[] {
  return bonds.filter((bond) => !cannotBond(bond[0], bond[1], bondLength(bond), disorder, idOf));
}

/**
 * Sites left when, wherever the file declares alternatives, only the most occupied one is kept.
 * Atoms of one group are kept or left out together if their occupancies agree and they come from the same symmetry copy,
 * are bonded, or are bonded to the same ordered atom. Atoms too close to be bonded exclude each other whatever their groups.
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
  const joins: [number, number][] = [];
  const equalOccupancy = (i: number, j: number) => Math.abs(sites[i]!.occupancy! - sites[j]!.occupancy!) < 0.02;
  const relate = (i: number, j: number, distance: number, joined: boolean) => {
    if (tooClose(sites[i]!, sites[j]!, distance) && canExclude(sites[i]!, sites[j]!)) {
      clashes.push([i, j]);
      return;
    }
    if (!sameSet(part[i]!, part[j]!)) return;
    if (apart(part[i], part[j], distance)) {
      if (canExclude(sites[i]!, sites[j]!)) clashes.push([i, j]);
    } else if (joined && equalOccupancy(i, j)) joins.push([i, j]);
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
  const copyOf = (index: number) => sites[index]!.id.split(":")[1];
  for (const [centre, list] of attached) list.forEach((first, k) => {
    for (const second of list.slice(k + 1)) {
      const i = first.index, j = second.index, distance = separation(first.position, second.position);
      // Two orientations of a group about a symmetry element, which some files do not mark with a negative number.
      if (part[i]!.group === part[j]!.group && copyOf(i) !== copyOf(j) && canExclude(sites[i]!, sites[j]!) && DIRECTED_BONDS.has(sites[centre]!.element)
        && (distance > radius(i) + radius(j) + BOND_TOLERANCE_ANGSTROM || (sites[i]!.element === "H" && sites[j]!.element === "H"))
        && angleAt(sites[centre]!.position, first.position, second.position) < MINIMUM_BOND_ANGLE_DEGREES) clashes.push([i, j]);
      else relate(i, j, distance, true);
    }
  });
  const rivals = new Map<number, Set<number>>();
  for (const [i, j] of clashes) for (const [a, b] of [[i, j], [j, i]] as const) rivals.set(a, (rivals.get(a) ?? new Set()).add(b));
  /** Two sets of atoms become one, unless some atom of one excludes some atom of the other. */
  const unite = (i: number, j: number) => {
    const a = root(i), b = root(j);
    if (a === b || rivals.get(a)?.has(b)) return;
    parent[a] = b;
    const merged = rivals.get(b) ?? new Set<number>();
    for (const rival of rivals.get(a) ?? []) {
      merged.add(rival);
      rivals.get(rival)!.delete(a);
      rivals.get(rival)!.add(b);
    }
    rivals.delete(a);
    if (merged.size) rivals.set(b, merged);
  };
  // The site id is "row:copy". Atoms on special positions have fewer copies, numbered differently, and are left to their bonds.
  const copies = new Map<string, number>();
  const rowOf = (index: number) => sites[index]!.id.split(":")[0]!;
  sites.forEach((_, index) => copies.set(rowOf(index), (copies.get(rowOf(index)) ?? 0) + 1));
  const general = Math.max(...copies.values());
  const units = new Map<string, number[]>();
  part.forEach((value, index) => {
    if (!value || copies.get(rowOf(index)) !== general) return;
    const key = `${value.assembly} ${value.group} ${sites[index]!.id.split(":")[1]}`;
    const leaders = units.get(key) ?? [];
    const leader = leaders.find((other) => equalOccupancy(other, index));
    if (leader === undefined) units.set(key, [...leaders, index]);
    else unite(index, leader);
  });
  for (const [i, j] of joins) unite(i, j);
  const fragments = new Map<number, number[]>();
  part.forEach((value, index) => { if (value) fragments.set(root(index), [...(fragments.get(root(index)) ?? []), index]); });
  const order = [...fragments].map(([id, members]) => ({
    id, members,
    occupancy: members.reduce((sum, index) => sum + sites[index]!.occupancy!, 0) / members.length,
    group: Math.abs(part[members[0]!]!.group),
  })).sort((a, b) => (Math.abs(a.occupancy - b.occupancy) > 1e-3 ? b.occupancy - a.occupancy : a.group - b.group || a.members[0]! - b.members[0]!));
  const kept = new Set<number>();
  for (const { id } of order) if (![...(rivals.get(id) ?? [])].some((rival) => kept.has(rival))) kept.add(id);
  return new Set(sites.filter((_, index) => !part[index] || kept.has(root(index))).map((site) => site.id));
}

/** What changes when only the main alternative is left as a real structure. */
export interface OrderedChoice {
  readonly removedIds: readonly string[];
  readonly completedIds: readonly string[];
  /** Partial atoms that the file puts in no group: they stay partial. */
  readonly undeclared: number;
  /** Atoms per element, counting occupancy, where the choice changes them. */
  readonly changes: readonly { readonly element: string; readonly before: number; readonly after: number }[];
}

export function orderedChoice(structure: StructureData, disorder: Disorder): OrderedChoice | undefined {
  const kept = mainAlternative(structure, disorder);
  const removedIds = structure.sites.filter((site) => !kept.has(site.id)).map((site) => site.id);
  const completed = new Set(structure.sites.filter((site) => kept.has(site.id) && isPartialSite(site) && disorder.has(site.id)).map((site) => site.id));
  if (!removedIds.length && !completed.size) return undefined;
  const counts = new Map<string, { before: number; after: number }>();
  let undeclared = 0;
  for (const site of structure.sites) {
    const count = counts.get(site.element) ?? { before: 0, after: 0 };
    const occupancy = site.occupancy ?? 1;
    count.before += occupancy;
    if (completed.has(site.id)) count.after += 1;
    else if (kept.has(site.id)) {
      count.after += occupancy;
      if (isPartialSite(site)) undeclared += 1;
    }
    counts.set(site.element, count);
  }
  // Rounded occupancies of a complete set of alternatives do not add up to exactly one.
  const changes = [...counts].filter(([, { before, after }]) => Math.abs(after - before) > 0.1).map(([element, count]) => ({ element, ...count }));
  return { removedIds, completedIds: [...completed], undeclared, changes };
}

export const possibleBonds = (structure: Pick<StructureData, "sites" | "cell" | "pbc">, disorder: Disorder | undefined): Bond[] =>
  withoutAlternativeBonds(bondsByDistance(structure.sites, structure.cell, structure.pbc), disorder);
