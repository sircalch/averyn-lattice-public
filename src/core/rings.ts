import type { Bond } from "./bonds";
import { possibleBonds, readDisorder, type Disorder } from "./disorder";
import { principalAxes } from "./displacements";
import { applied, composed, fileLabel, inverted, listedAtoms, operationText, symmetryFrom, toListed, type Operation } from "./listedCrystal";
import { angleDegrees } from "./measurements";
import { isMetal } from "./polyhedra";
import { cartesianToFractional, fractionalToCartesian, type AtomicSite, type StructureData, type Vec3 } from "./structure";
import { csvOf } from "./studyExport";
import { withUncertainty, type MeasuredPoint, type Uncertainty } from "./uncertainties";

/** Largest distance of a ring atom to the mean plane, Å. */
export const FLAT_ANGSTROM = 0.1;
/** Limits of stacked rings: distance between centroids (Å), angle between planes and angle between the normal and the line of centroids (degrees). */
export const STACKING = { distance: 4.5, planes: 20, slip: 45 } as const;
/** Limits of X–H···π: H to centroid (Å), angle between that line and the normal, and smallest angle at the hydrogen (degrees). */
export const HYDROGEN_RING = { distance: 3, slip: 30, angle: 110 } as const;
/** Two flat rings closer than this are alternatives of a disordered group, not neighbours. */
const MINIMUM_SEPARATION_ANGSTROM = 2.5;

const RING_ELEMENTS: ReadonlySet<string> = new Set(["B", "C", "N", "O", "Si", "P", "S", "As", "Se", "Te"]);
const HYDROGEN_DONORS: ReadonlySet<string> = new Set(["C", "N", "O"]);
const SAME_PLACE_ANGSTROM = 0.05;
const NONE: Vec3 = [0, 0, 0];

const plus = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const close = (a: Vec3, b: Vec3) => Math.hypot(...minus(a, b)) < SAME_PLACE_ANGSTROM;
const degreesOf = (cosine: number) => Math.acos(Math.min(1, Math.abs(cosine))) * 180 / Math.PI;

export interface Ring {
  readonly sites: readonly AtomicSite[];
  /** The atoms in one piece, in the order of the ring. */
  readonly points: readonly MeasuredPoint[];
  readonly centre: Vec3;
  readonly normal: Vec3;
  /** Metals bonded to its face, as in ferrocene. */
  readonly capped: readonly Vec3[];
}

export const centreOf = (points: readonly Vec3[]): Vec3 => points.reduce<Vec3>(plus, NONE).map((value) => value / points.length) as unknown as Vec3;

/** Normal of the least-squares plane, every atom with the same weight. */
export function normalOf(points: readonly Vec3[], centre: Vec3): Vec3 {
  let [xx, yy, zz, yz, xz, xy] = [0, 0, 0, 0, 0, 0];
  for (const [x, y, z] of points.map((point) => minus(point, centre))) {
    xx += y * y + z * z; yy += x * x + z * z; zz += x * x + y * y;
    yz -= y * z; xz -= x * z; xy -= x * y;
  }
  // The moment of inertia is largest about the normal.
  return principalAxes([xx, yy, zz, yz, xz, xy])!.axes[2];
}

/** Flat rings of five or six atoms in which no atom has more than three neighbours, metals aside: aromatic rings and other unsaturated ones. */
export function flatRings(structure: StructureData, disorder: Disorder | undefined = readDisorder(structure)): Ring[] {
  const { sites, cell, pbc } = structure;
  const indexOf = new Map(sites.map((site, index) => [site.id, index]));
  const metals: Vec3[][] = sites.map(() => []);
  const around: { index: number; shift: Vec3 }[][] = sites.map(() => []);
  for (const [first, second, shift = NONE] of possibleBonds(structure, disorder) as Bond[]) {
    const [i, j] = [indexOf.get(first.id)!, indexOf.get(second.id)!];
    if (isMetal(first.element) || isMetal(second.element)) {
      metals[i]!.push(plus(second.position, shift));
      metals[j]!.push(minus(first.position, shift));
      continue;
    }
    around[i]!.push({ index: j, shift });
    around[j]!.push({ index: i, shift: minus(NONE, shift) });
  }
  const eligible = sites.map((site, index) => RING_ELEMENTS.has(site.element) && around[index]!.length >= 2 && around[index]!.length <= 3);
  const rings: Ring[] = [];
  const known = new Map<string, Vec3[]>();
  const keep = (path: readonly { index: number; shift: Vec3 }[]) => {
    const positions = path.map(({ index, shift }) => plus(sites[index]!.position, shift));
    // A bond across the ring: it is made of two smaller ones.
    const crossed = path.some(({ index, shift }, i) => around[index]!.some((next) => path.some((other, j) => {
      const gap = Math.abs(i - j);
      return gap > 1 && gap < path.length - 1 && other.index === next.index && close(plus(shift, next.shift), other.shift);
    })));
    if (crossed) return;
    const centre = centreOf(positions);
    // The same ring is met from each of its atoms, in both directions and, in a crystal, in other cells.
    const members = path.map(({ index }) => index).sort((a, b) => a - b).join();
    const before = known.get(members) ?? [];
    if (before.some((other) => {
      const gap = minus(centre, other);
      return close(cell ? fractionalToCartesian(cartesianToFractional(gap, cell).map((value, axis) => pbc[axis] ? value - Math.round(value) : value) as unknown as Vec3, cell) : gap, NONE);
    })) return;
    known.set(members, [...before, centre]);
    const normal = normalOf(positions, centre);
    if (positions.some((position) => Math.abs(dot(minus(position, centre), normal)) > FLAT_ANGSTROM)) return;
    const bonded = path.flatMap(({ index, shift }) => metals[index]!.map((metal) => plus(metal, shift)));
    const capped = bonded.filter((metal, i) => bonded.findIndex((other) => close(metal, other)) === i && bonded.filter((other) => close(metal, other)).length >= 3);
    rings.push({ capped, sites: path.map(({ index }) => sites[index]!), points: path.map(({ index }, i) => ({ id: sites[index]!.id, position: positions[i]! })), centre, normal });
  };
  const follow = (path: { index: number; shift: Vec3 }[]) => {
    const last = path[path.length - 1]!;
    for (const { index, shift } of around[last.index]!) {
      const there = plus(last.shift, shift);
      if (path.length >= 5 && index === path[0]!.index && close(there, NONE)) keep(path);
      // The smallest index of the ring is its start.
      if (path.length < 6 && index >= path[0]!.index && eligible[index] && !path.some((item) => item.index === index && close(item.shift, there))) follow([...path, { index, shift: there }]);
    }
  };
  sites.forEach((_, index) => { if (eligible[index]) follow([{ index, shift: NONE }]); });
  return rings;
}

const moved = (ring: Ring, shift: Vec3): Ring => shift.every((value) => value === 0) ? ring
  : { ...ring, points: ring.points.map(({ id, position }) => ({ id, position: plus(position, shift) })), centre: plus(ring.centre, shift), capped: ring.capped.map((metal) => plus(metal, shift)) };

/** Whole-cell shifts that bring `to` within `reach` of `from`. */
function nearbyShifts({ cell, pbc }: StructureData, heights: readonly number[], from: Vec3, to: Vec3, reach: number): Vec3[] {
  if (!cell) return [NONE];
  const gap = cartesianToFractional(minus(to, from), cell);
  const ranges = gap.map((value, axis) => {
    if (!pbc[axis]) return [0];
    const span = reach / heights[axis]!;
    const first = Math.ceil(-span - value);
    return Array.from({ length: Math.max(0, Math.floor(span - value) - first + 1) }, (_, i) => first + i);
  });
  return ranges[0]!.flatMap((i) => ranges[1]!.flatMap((j) => ranges[2]!.map((k) => fractionalToCartesian([i, j, k], cell))));
}

/** Distance between opposite faces of the cell, along each axis. */
function cellHeights({ cell }: StructureData): number[] {
  if (!cell) return [];
  const [a, b, c] = cell.vectors;
  const cross = (u: Vec3, v: Vec3): Vec3 => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const volume = Math.abs(dot(a, cross(b, c)));
  return [cross(b, c), cross(c, a), cross(a, b)].map((face) => volume / Math.hypot(...face));
}

export interface RingStacking {
  readonly first: Ring;
  readonly second: Ring;
  /** Between centroids, Å. */
  readonly distance: number;
  /** Between planes, degrees. */
  readonly degrees: number;
  /** Distance from the centroid of the second ring to the plane of the first, and the other way round, Å. */
  readonly separations: readonly [number, number];
}
export interface HydrogenRing {
  readonly donor: AtomicSite;
  readonly hydrogen: AtomicSite;
  readonly ring: Ring;
  readonly donorPoint: MeasuredPoint;
  /** From the hydrogen to the centroid, Å. */
  readonly distance: number;
  /** From the hydrogen to the plane, Å. */
  readonly separation: number;
  /** X–H···centroid, degrees. */
  readonly degrees: number;
}
export interface RingContacts { readonly rings: readonly Ring[]; readonly stacked: readonly RingStacking[]; readonly hydrogens: readonly HydrogenRing[] }

/** Atoms of different groups of one assembly are never present together. */
function excluded(first: readonly AtomicSite[], second: readonly AtomicSite[], disorder: Disorder | undefined): boolean {
  if (!disorder) return false;
  return first.some((a) => second.some((b) => {
    const [x, y] = [disorder.get(a.id), disorder.get(b.id)];
    return Boolean(x && y && x.assembly === y.assembly && x.group !== y.group && (a.occupancy ?? 1) + (b.occupancy ?? 1) <= 1.02);
  }));
}

/** Parallel rings on top of each other and X–H groups (X = C, N, O) that point at a ring. Each contact appears once per cell. */
export function ringContacts(structure: StructureData): RingContacts {
  const disorder = readDisorder(structure);
  const rings = flatRings(structure, disorder);
  const heights = cellHeights(structure);
  const stacked: RingStacking[] = [];
  rings.forEach((first, i) => rings.slice(i).forEach((other, k) => {
    const degrees = degreesOf(dot(first.normal, other.normal));
    if (degrees > STACKING.planes || excluded(first.sites, other.sites, disorder)) return;
    for (const shift of nearbyShifts(structure, heights, first.centre, other.centre, STACKING.distance)) {
      // A ring with its own images: one of each pair of opposite ones.
      if (k === 0 && !(shift[0] > 1e-6 || (Math.abs(shift[0]) <= 1e-6 && (shift[1] > 1e-6 || (Math.abs(shift[1]) <= 1e-6 && shift[2] > 1e-6))))) continue;
      const second = moved(other, shift);
      const line = minus(second.centre, first.centre);
      const distance = Math.hypot(...line);
      const separations = [Math.abs(dot(line, first.normal)), Math.abs(dot(line, second.normal))] as const;
      if (distance > STACKING.distance || Math.min(...separations) < MINIMUM_SEPARATION_ANGSTROM) continue;
      // Both are bonded to one metal: a sandwich compound.
      if (first.capped.some((metal) => second.capped.some((same) => close(metal, same)))) continue;
      if (separations.some((value) => degreesOf(value / distance) > STACKING.slip)) continue;
      stacked.push({ first, second, distance, degrees, separations });
    }
  }));
  const hydrogens: HydrogenRing[] = [];
  if (rings.length) {
    const sites = new Map(structure.sites.map((site) => [site.id, site]));
    const donors = new Map<string, { donor: AtomicSite; position: Vec3; length: number }>();
    for (const [first, second, shift = NONE] of possibleBonds(structure, disorder)) {
      if ((first.element === "H") === (second.element === "H")) continue;
      const [hydrogen, donor, position] = first.element === "H" ? [first, second, plus(second.position, shift)] : [second, first, minus(first.position, shift)];
      const length = Math.hypot(...minus(position, hydrogen.position));
      if (!(length >= (donors.get(hydrogen.id)?.length ?? Infinity))) donors.set(hydrogen.id, { donor, position, length });
    }
    for (const [id, { donor, position }] of donors) {
      if (!HYDROGEN_DONORS.has(donor.element)) continue;
      const hydrogen = sites.get(id)!;
      for (const own of rings) for (const shift of nearbyShifts(structure, heights, hydrogen.position, own.centre, HYDROGEN_RING.distance)) {
        const ring = moved(own, shift);
        const line = minus(ring.centre, hydrogen.position);
        const distance = Math.hypot(...line);
        const separation = Math.abs(dot(line, ring.normal));
        if (distance > HYDROGEN_RING.distance || degreesOf(separation / distance) > HYDROGEN_RING.slip) continue;
        // The ring that carries the hydrogen, or the one its carbon is bonded to, is not a neighbour.
        if (ring.points.some((point) => Math.hypot(...minus(point.position, position)) < 1.7) || excluded([hydrogen, donor], own.sites, disorder)) continue;
        const degrees = angleDegrees(position, hydrogen.position, ring.centre);
        if (degrees >= HYDROGEN_RING.angle) hydrogens.push({ donor, hydrogen, ring, donorPoint: { id: donor.id, position }, distance, separation, degrees });
      }
    }
    const order = new Map(structure.sites.map((site, index) => [site.id, index]));
    hydrogens.sort((a, b) => order.get(a.hydrogen.id)! - order.get(b.hydrogen.id)! || a.distance - b.distance);
  }
  return { rings, stacked, hydrogens };
}

/** Lateral shift of two stacked rings, Å. */
export const offsetOf = (distance: number, separation: number) => Math.sqrt(Math.max(0, distance ** 2 - separation ** 2));

export interface NamedRing { readonly name: string; readonly atoms: readonly string[]; readonly ring: Ring }
export interface StackingRow extends RingStacking { readonly names: readonly [string, string]; readonly symmetry: string }
export interface HydrogenRingRow extends HydrogenRing { readonly labels: readonly [string, string, string]; readonly symmetry: string; readonly donorSymmetry: string }
export interface RingTable {
  readonly rings: readonly NamedRing[];
  readonly stacked: readonly StackingRow[];
  readonly hydrogens: readonly HydrogenRingRow[];
  /** Only what does not follow from the symmetry, with the operation of each second ring. */
  readonly independent: boolean;
}

/**
 * Rows of a table for publication. For a crystal as it is in its CIF, the rings of the file are Cg1, Cg2… and each
 * contact appears once, with the symmetry operation of its second ring. For any other structure, every ring and contact.
 */
export function ringTable(structure: StructureData, contacts: RingContacts): RingTable {
  const listed = structure.cell && listedAtoms(structure);
  if (!listed) {
    const rings = contacts.rings.map((ring, i) => ({ name: `Cg${i + 1}`, atoms: ring.sites.map((site) => site.label), ring }));
    // The images of a ring share its list of sites.
    const nameOf = new Map(rings.map(({ ring, name }) => [ring.sites, name]));
    return {
      independent: false, rings,
      stacked: contacts.stacked.map((item) => ({ ...item, names: [nameOf.get(item.first.sites)!, nameOf.get(item.second.sites)!], symmetry: "" })),
      hydrogens: contacts.hydrogens.map((item) => ({ ...item, labels: [item.donor.label, item.hydrogen.label, nameOf.get(item.ring.sites)!], symmetry: "", donorSymmetry: "" })),
    };
  }
  const { cell, sites } = listed;
  const rowOf = (id: string) => sites.get(id)!.row;
  const isListed = (id: string) => id.endsWith(":0");
  const back = ({ id, position }: MeasuredPoint): Operation => toListed(sites.get(id)!, cartesianToFractional(position, cell));
  const kindOf = (ring: Ring) => ring.points.map(({ id }) => rowOf(id)).sort((a, b) => a - b).join();
  const chosen = new Map<string, Ring>();
  const count = (ring: Ring) => ring.points.filter(({ id }) => isListed(id)).length;
  for (const ring of contacts.rings) {
    const kind = kindOf(ring);
    if (count(ring) > (chosen.has(kind) ? count(chosen.get(kind)!) : -1)) chosen.set(kind, ring);
  }
  const first = (ring: Ring) => Math.min(...ring.points.map(({ id }) => rowOf(id)));
  const kinds = [...chosen].sort(([, a], [, b]) => first(a) - first(b));
  const numberOf = new Map(kinds.map(([kind], i) => [kind, i]));
  const nameOf = (ring: Ring) => `Cg${numberOf.get(kindOf(ring))! + 1}`;
  /** Puts a ring where its first listed atom is in the file. */
  const homes = new Map(kinds.map(([kind, ring]) => {
    const atoms = ring.points.filter(({ id }) => isListed(id));
    return [kind, back((atoms.length ? atoms : ring.points).reduce((best, point) => rowOf(point.id) < rowOf(best.id) ? point : best))];
  }));
  const fractional = ({ position }: MeasuredPoint) => cartesianToFractional(position, cell);
  /** Operation that takes the ring of the file to `ring`, seen after `home` puts the first partner in the file. */
  const symmetryOf = (ring: Ring, home: Operation): string => {
    const kind = kindOf(ring);
    const own = chosen.get(kind)!;
    const texts = own.points.flatMap((from) => ring.points.filter(({ id }) => rowOf(id) === rowOf(from.id)).flatMap((to) => {
      const move = composed(inverted(back(to)), back(from));
      const fits = own.points.every((point) => {
        const there = fractionalToCartesian(applied(move, fractional(point)), cell);
        return ring.points.some((other) => rowOf(other.id) === rowOf(point.id) && close(other.position, there));
      });
      return fits ? [operationText(composed(composed(home, move), inverted(homes.get(kind)!)))] : [];
    }));
    // On a symmetry element several operations give the same ring.
    return texts.includes("") ? "" : texts[0] ?? "?";
  };
  const stacked: StackingRow[] = [];
  const ordered = contacts.stacked.flatMap((item): RingStacking[] => {
    const turned = { ...item, first: item.second, second: item.first, separations: [item.separations[1], item.separations[0]] as const };
    // The first ring is that of the file, moved by whole cells at most.
    return [item, turned].filter((pair) => pair.first.sites === chosen.get(kindOf(pair.first))!.sites && numberOf.get(kindOf(pair.first))! <= numberOf.get(kindOf(pair.second))!);
  }).sort((a, b) => numberOf.get(kindOf(a.first))! - numberOf.get(kindOf(b.first))! || a.distance - b.distance);
  for (const item of ordered) {
    const names = [nameOf(item.first), nameOf(item.second)] as const;
    const [low, high] = [...item.separations].sort((a, b) => a - b);
    // The same contact seen from its other ring, or repeated by a symmetry element of the first one.
    if (stacked.some((row) => {
      const [otherLow, otherHigh] = [...row.separations].sort((a, b) => a - b);
      return row.names.join() === names.join() && Math.abs(row.distance - item.distance) < 2e-3 && Math.abs(row.degrees - item.degrees) < 0.05 && Math.abs(otherLow! - low!) < 2e-3 && Math.abs(otherHigh! - high!) < 2e-3;
    })) continue;
    const own = chosen.get(kindOf(item.first))!;
    const shift = minus(own.centre, item.first.centre);
    const second = moved(item.second, shift);
    stacked.push({ ...item, first: own, second, names, symmetry: symmetryOf(second, homes.get(kindOf(own))!) });
  }
  return {
    independent: true,
    rings: kinds.map(([, ring], i) => ({ name: `Cg${i + 1}`, atoms: ring.sites.map(fileLabel), ring })),
    stacked,
    hydrogens: contacts.hydrogens.filter(({ hydrogen }) => isListed(hydrogen.id)).map((item) => ({
      ...item, labels: [fileLabel(item.donor), fileLabel(item.hydrogen), nameOf(item.ring)], symmetry: symmetryOf(item.ring, back(item.hydrogen)), donorSymmetry: symmetryFrom(back(item.hydrogen), item.donorPoint, listed),
    })),
  };
}

const splitAt = (count: number, measure: (first: readonly Vec3[], second: readonly Vec3[]) => number) => (positions: readonly Vec3[]) => measure(positions.slice(0, count), positions.slice(count));
const planeDistance = (ring: readonly Vec3[], point: Vec3) => { const centre = centreOf(ring); return Math.abs(dot(minus(point, centre), normalOf(ring, centre))); };
const centreDistance = (a: readonly Vec3[], b: readonly Vec3[]) => Math.hypot(...minus(centreOf(b), centreOf(a)));

export interface StackingTexts { readonly distance: string; readonly degrees: string; readonly separations: readonly [string, string]; readonly offsets: readonly [string, string] }

/** Values of two stacked rings as text, with their uncertainties. */
export function stackingTexts({ first, second, distance, degrees, separations }: RingStacking, uncertainty: Uncertainty | undefined): StackingTexts {
  const points = [...first.points, ...second.points];
  const su = (measure: (a: readonly Vec3[], b: readonly Vec3[]) => number) => uncertainty?.(points, splitAt(first.points.length, measure));
  const between = su((a, b) => degreesOf(dot(normalOf(a, centreOf(a)), normalOf(b, centreOf(b)))));
  const offsets = separations.map((separation) => offsetOf(distance, separation));
  const slip = (ring: readonly Vec3[], a: readonly Vec3[], b: readonly Vec3[]) => offsetOf(centreDistance(a, b), planeDistance(ring, centreOf(ring === a ? b : a)));
  return {
    distance: withUncertainty(distance, su(centreDistance), 3),
    // Close to zero the angle can only grow, and the linear formula does not hold.
    degrees: withUncertainty(degrees, between !== undefined && between * 3 < degrees ? between : undefined, 1),
    separations: [withUncertainty(separations[0], su((a, b) => planeDistance(a, centreOf(b))), 3), withUncertainty(separations[1], su((a, b) => planeDistance(b, centreOf(a))), 3)],
    offsets: [withUncertainty(offsets[0]!, offsets[0]! > 0.05 ? su((a, b) => slip(a, a, b)) : undefined, 3), withUncertainty(offsets[1]!, offsets[1]! > 0.05 ? su((a, b) => slip(b, a, b)) : undefined, 3)],
  };
}

/** H···Cg, X···Cg, H to plane (Å) and X–H···Cg (degrees). */
export function hydrogenRingTexts({ hydrogen, donorPoint, ring, distance, separation, degrees }: HydrogenRing, uncertainty: Uncertainty | undefined): readonly [string, string, string, string] {
  const own = [{ id: hydrogen.id, position: hydrogen.position }, ...ring.points];
  const donor = [donorPoint, ...ring.points];
  const toCentre = splitAt(1, centreDistance);
  return [
    withUncertainty(distance, uncertainty?.(own, toCentre), 2),
    withUncertainty(Math.hypot(...minus(ring.centre, donorPoint.position)), uncertainty?.(donor, toCentre), 3),
    withUncertainty(separation, uncertainty?.(own, splitAt(1, ([point], atoms) => planeDistance(atoms, point!))), 2),
    withUncertainty(degrees, uncertainty?.([donorPoint, ...own], splitAt(2, ([from, vertex], atoms) => angleDegrees(from!, vertex!, centreOf(atoms)))), 0),
  ];
}

export function stackingCsv(table: RingTable, uncertainty: Uncertainty | undefined): string {
  const atoms = new Map(table.rings.map((ring) => [ring.name, ring.atoms.join(" ")]));
  return csvOf(["ring_1", "ring_2", "symmetry_2", "d_centroids_angstrom", "angle_planes_degrees", "d_centroid2_plane1_angstrom", "d_centroid1_plane2_angstrom", "offset_1_angstrom", "offset_2_angstrom", "atoms_1", "atoms_2"], table.stacked.map((row) => {
    const { distance, degrees, separations, offsets } = stackingTexts(row, uncertainty);
    return { ring_1: row.names[0], ring_2: row.names[1], symmetry_2: row.symmetry, d_centroids_angstrom: distance, angle_planes_degrees: degrees, d_centroid2_plane1_angstrom: separations[0], d_centroid1_plane2_angstrom: separations[1], offset_1_angstrom: offsets[0], offset_2_angstrom: offsets[1], atoms_1: atoms.get(row.names[0]), atoms_2: atoms.get(row.names[1]) };
  }));
}

export function hydrogenRingsCsv(table: RingTable, uncertainty: Uncertainty | undefined): string {
  const atoms = new Map(table.rings.map((ring) => [ring.name, ring.atoms.join(" ")]));
  return csvOf(["donor", "hydrogen", "ring", "symmetry_donor", "symmetry_ring", "d_H_centroid_angstrom", "d_X_centroid_angstrom", "d_H_plane_angstrom", "angle_XH_centroid_degrees", "atoms_ring"], table.hydrogens.map((row) => {
    const [hydrogen, donor, plane, angle] = hydrogenRingTexts(row, uncertainty);
    return { donor: row.labels[0], hydrogen: row.labels[1], ring: row.labels[2], symmetry_donor: row.donorSymmetry, symmetry_ring: row.symmetry, d_H_centroid_angstrom: hydrogen, d_X_centroid_angstrom: donor, d_H_plane_angstrom: plane, angle_XH_centroid_degrees: angle, atoms_ring: atoms.get(row.labels[2]) };
  }));
}

/** Lines between centroids, or from a hydrogen to a centroid, where every atom of the rings is drawn. */
export function ringLines({ stacked, hydrogens }: RingContacts, drawn: readonly AtomicSite[], originalOf: (id: string) => string): { readonly from: Vec3; readonly to: Vec3 }[] {
  const places = new Map<string, Vec3[]>();
  for (const site of drawn) {
    const id = originalOf(site.id);
    const list = places.get(id);
    if (list) list.push(site.position); else places.set(id, [site.position]);
  }
  const line = (points: readonly MeasuredPoint[], from: Vec3, to: Vec3) => (places.get(points[0]!.id) ?? []).flatMap((place) => {
    const shift = minus(place, points[0]!.position);
    return points.every(({ id, position }) => places.get(id)?.some((other) => close(other, plus(position, shift)))) ? [{ from: plus(from, shift), to: plus(to, shift) }] : [];
  });
  return [
    ...stacked.flatMap(({ first, second }) => line([...first.points, ...second.points], first.centre, second.centre)),
    ...hydrogens.flatMap(({ hydrogen, ring }) => line([hydrogen, ...ring.points], hydrogen.position, ring.centre)),
  ];
}
