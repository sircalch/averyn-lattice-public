import { centreOf, normalOf } from "./rings";
import { cartesianToFractional, fractionalToCartesian, type AtomicSite, type StructureData, type Vec3 } from "./structure";
import { csvOf } from "./studyExport";
import { withUncertainty, type MeasuredPoint, type Uncertainty } from "./uncertainties";

export const MAX_MEAN_PLANES = 4;
/** With more atoms the table and its uncertainties would take too long. */
export const MAX_PLANE_ATOMS = 60;
export const MEAN_PLANE_COLORS = ["#7a4fa3", "#0f8a7e", "#d98a1f", "#3c6fb0"] as const;

const MARGIN_ANGSTROM = 0.7;
const SAME_PLACE_ANGSTROM = 0.05;

const plus = (a: Vec3, b: Vec3, factor = 1): Vec3 => [a[0] + b[0] * factor, a[1] + b[1] * factor, a[2] + b[2] * factor];
const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

export interface MeanPlane {
  readonly sites: readonly AtomicSite[];
  /** The atoms in one piece. */
  readonly points: readonly MeasuredPoint[];
  readonly centre: Vec3;
  readonly normal: Vec3;
  /** Distance of each atom to the plane, Å, with sign. */
  readonly deviations: readonly number[];
  readonly rms: number;
}

type Periodic = Pick<StructureData, "cell" | "pbc">;

/** The image of a position closest to another one. */
function nearestTo(origin: Vec3, position: Vec3, { cell, pbc }: Periodic): Vec3 {
  if (!cell) return position;
  const gap = cartesianToFractional(minus(position, origin), cell).map((value, axis) => pbc[axis] ? value - Math.round(value) : value) as unknown as Vec3;
  let best = plus(origin, fractionalToCartesian(gap, cell)), length = Math.hypot(...minus(best, origin));
  // In a slanted cell the closest image may be one cell away from the rounded one.
  for (let n = 0; n < 27; n += 1) {
    const shift = [Math.floor(n / 9) - 1, Math.floor(n / 3) % 3 - 1, n % 3 - 1];
    if (shift.some((value, axis) => value && !pbc[axis])) continue;
    const other = plus(origin, fractionalToCartesian(gap.map((value, axis) => value + shift[axis]!) as unknown as Vec3, cell));
    const own = Math.hypot(...minus(other, origin));
    if (own < length - 1e-9) { best = other; length = own; }
  }
  return best;
}

/** Atoms of a crystal put together: each one next to the closest of those already placed. */
function inOnePiece(sites: readonly AtomicSite[], structure: Periodic): MeasuredPoint[] {
  const placed = new Map<string, Vec3>([[sites[0]!.id, sites[0]!.position]]);
  const next = new Map(sites.slice(1).map((site) => [site.id, { position: nearestTo(sites[0]!.position, site.position, structure), from: sites[0]!.position }]));
  while (next.size) {
    const [id, { position }] = [...next].reduce((best, item) => Math.hypot(...minus(item[1].position, item[1].from)) < Math.hypot(...minus(best[1].position, best[1].from)) ? item : best);
    placed.set(id, position);
    next.delete(id);
    for (const [other, now] of next) {
      const nearer = nearestTo(position, now.position, structure);
      if (Math.hypot(...minus(nearer, position)) < Math.hypot(...minus(now.position, now.from)) - 1e-6) next.set(other, { position: nearer, from: position });
    }
  }
  return sites.map(({ id }) => ({ id, position: placed.get(id)! }));
}

/** Largest sum of squares of the arms along a direction of the plane. */
function largestSpread(arms: readonly Vec3[], normal: Vec3): number {
  const u = cross(normal, Math.abs(normal[0]) < 0.6 ? [1, 0, 0] : [0, 1, 0]), size = Math.hypot(...u);
  const first = u.map((value) => value / size) as unknown as Vec3, second = cross(normal, first);
  let [xx, yy, xy] = [0, 0, 0];
  for (const arm of arms) { const x = dot(arm, first), y = dot(arm, second); xx += x * x; yy += y * y; xy += x * y; }
  return (xx + yy) / 2 + Math.hypot((xx - yy) / 2, xy);
}

/** Least-squares plane, every atom with the same weight; undefined with fewer than three atoms or if they do not define a single plane. */
export function meanPlane(structure: Pick<StructureData, "sites" | "cell" | "pbc">, ids: readonly string[]): MeanPlane | undefined {
  const sites = ids.flatMap((id) => structure.sites.find((site) => site.id === id) ?? []);
  if (sites.length < 3 || sites.length !== ids.length || sites.length > MAX_PLANE_ATOMS) return undefined;
  const points = inOnePiece(sites, structure);
  const positions = points.map(({ position }) => position);
  const centre = centreOf(positions);
  const arms = positions.map((position) => minus(position, centre));
  const longest = arms.reduce((best, arm) => Math.hypot(...arm) > Math.hypot(...best) ? arm : best);
  const length = Math.hypot(...longest);
  if (!(Math.max(...arms.map((arm) => Math.hypot(...cross(arm, longest)))) > 0.05 * length)) return undefined;
  const normal = normalOf(positions, centre);
  const deviations = arms.map((arm) => dot(arm, normal));
  // As spread across the plane as within it, like a tetrahedron: several planes would be equally good.
  const squares = (axis: Vec3) => arms.reduce((sum, arm) => sum + dot(arm, axis) ** 2, 0);
  const total = arms.reduce((sum, arm) => sum + dot(arm, arm), 0), across = squares(normal);
  const widest = largestSpread(arms, normal);
  if (total - across - widest < across * 1.05) return undefined;
  return { sites, points, centre, normal, deviations, rms: Math.sqrt(deviations.reduce((sum, value) => sum + value * value, 0) / deviations.length) };
}

const angleOf = (first: Vec3, second: Vec3) => Math.atan2(Math.hypot(...cross(first, second)), Math.abs(dot(first, second))) * 180 / Math.PI;
const signed = (text: string) => /^-0(\.0*)?(\(|$)/.test(text) ? text.slice(1) : text;

/** Distance of each atom to its plane, Å, with its uncertainty if the file allows it. */
export function deviationTexts(plane: MeanPlane, uncertainty: Uncertainty | undefined): string[] {
  return plane.deviations.map((value, index) => signed(withUncertainty(value, uncertainty?.(plane.points, (positions) => {
    const centre = centreOf(positions), normal = normalOf(positions, centre);
    return dot(minus(positions[index]!, centre), normal) * Math.sign(dot(normal, plane.normal));
  }), 3)));
}

/** Angle between two planes, from 0 to 90 degrees. */
export function planesAngleText(first: MeanPlane, second: MeanPlane, uncertainty: Uncertainty | undefined): string {
  const angle = angleOf(first.normal, second.normal), count = first.points.length;
  const su = uncertainty?.([...first.points, ...second.points], (positions) => {
    const [a, b] = [positions.slice(0, count), positions.slice(count)];
    return angleOf(normalOf(a, centreOf(a)), normalOf(b, centreOf(b)));
  });
  // Close to zero the angle can only grow, and the linear formula does not hold.
  return withUncertainty(angle, su !== undefined && su * 3 < angle ? su : undefined, 1);
}

/** Distance to the plane of an atom that is not in it, from its image closest to the centre. */
export function distanceText(plane: MeanPlane, site: AtomicSite, structure: Periodic, uncertainty: Uncertainty | undefined): string {
  const position = nearestTo(plane.centre, site.position, structure);
  const value = Math.abs(dot(minus(position, plane.centre), plane.normal));
  const su = value < 0.001 ? undefined : uncertainty?.([{ id: site.id, position }, ...plane.points], ([own, ...rest]) => {
    const centre = centreOf(rest);
    return Math.abs(dot(minus(own!, centre), normalOf(rest, centre)));
  });
  return withUncertainty(value, su, 3);
}

/** Rectangle on the plane that holds the atoms, wherever all of them are drawn. */
export function meanPlanePolygons(plane: MeanPlane, drawn: readonly AtomicSite[], originalOf: (id: string) => string): Vec3[][] {
  const places = new Map<string, Vec3[]>();
  for (const site of drawn) places.set(originalOf(site.id), [...places.get(originalOf(site.id)) ?? [], site.position]);
  const along = plane.points.map(({ position }) => minus(position, plane.centre)).reduce((best, arm) => Math.hypot(...arm) > Math.hypot(...best) ? arm : best);
  const flat = plus(along, plane.normal, -dot(along, plane.normal));
  const u = flat.map((value) => value / Math.hypot(...flat)) as unknown as Vec3, v = cross(plane.normal, u);
  const range = (axis: Vec3) => { const values = plane.points.map(({ position }) => dot(minus(position, plane.centre), axis)); return [Math.min(...values) - MARGIN_ANGSTROM, Math.max(...values) + MARGIN_ANGSTROM] as const; };
  const [[left, right], [low, high]] = [range(u), range(v)];
  const corners = ([[left, low], [right, low], [right, high], [left, high]] as const).map(([x, y]) => plus(plus(plane.centre, u, x), v, y));
  return (places.get(plane.points[0]!.id) ?? []).flatMap((place) => {
    const shift = minus(place, plane.points[0]!.position);
    const whole = plane.points.every(({ id, position }) => places.get(id)?.some((other) => Math.hypot(...minus(other, plus(position, shift))) < SAME_PLACE_ANGSTROM));
    return whole ? [corners.map((corner) => plus(corner, shift))] : [];
  });
}

export function meanPlanesCsv(planes: readonly MeanPlane[], uncertainty: Uncertainty | undefined): string {
  return csvOf(["plane", "atom", "deviation_angstrom", "rms_angstrom", "angle_with_plane_1_degrees"], planes.flatMap((plane, n) => {
    const angle = n ? planesAngleText(planes[0]!, plane, uncertainty) : "";
    return deviationTexts(plane, uncertainty).map((text, i) => ({ plane: n + 1, atom: plane.sites[i]!.label, deviation_angstrom: text, rms_angstrom: plane.rms.toFixed(4), angle_with_plane_1_degrees: angle }));
  }));
}
