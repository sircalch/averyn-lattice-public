import { cartesianToFractional, fractionalToCartesian, type Cell, type Vec3 } from "./structure";

export const MAX_PLANES = 4;
export const MAX_MILLER = 16;
/** Told apart from the usual colours of the elements and from each other. */
export const PLANE_COLORS = ["#0f8a7e", "#d98a1f", "#7a4fa3", "#3c6fb0"] as const;

export interface LatticePlane {
  readonly hkl: Vec3;
  /** Value of hx + ky + lz of a single plane; without it, every plane of the family: each integer. */
  readonly at?: number;
}
export interface DrawnPlane { readonly color: string; readonly polygons: readonly (readonly Vec3[])[] }

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Three integers from −16 to 16, not all zero, or nothing. */
export function readMiller(texts: readonly string[]): Vec3 | undefined {
  const values = texts.map((text) => text.trim() ? Number(text) : NaN);
  return values.length === 3 && values.every((value) => Number.isInteger(value) && Math.abs(value) <= MAX_MILLER) && values.some(Boolean)
    ? values.map((value) => value || 0) as unknown as Vec3 : undefined;
}

/** h a* + k b* + l c*, per Å: perpendicular to the planes, and as long as the inverse of their spacing. */
export function reciprocalVector({ vectors: [a, b, c] }: Cell, hkl: Vec3): Vec3 {
  const faces = [cross(b, c), cross(c, a), cross(a, b)] as const;
  const volume = dot(a, faces[0]);
  return [0, 1, 2].map((axis) => hkl.reduce((sum, index, i) => sum + index * faces[i]![axis]! / volume, 0)) as unknown as Vec3;
}

export const planeSpacing = (cell: Cell, hkl: Vec3) => 1 / Math.hypot(...reciprocalVector(cell, hkl));

/** Angle between two families of planes, 0–90°. */
export function planeAngle(cell: Cell, first: Vec3, second: Vec3): number {
  const [a, b] = [reciprocalVector(cell, first), reciprocalVector(cell, second)];
  return Math.atan2(Math.hypot(...cross(a, b)), Math.abs(dot(a, b))) * 180 / Math.PI;
}

/** Angle 2θ at which the planes reflect, degrees, or nothing if the wavelength is too long. */
export function braggAngle(spacing: number, wavelength: number): number | undefined {
  const sine = wavelength / (2 * spacing);
  return sine <= 1 ? 2 * Math.asin(sine) * 180 / Math.PI : undefined;
}

/** Value of hx + ky + lz at a point. */
export const planePosition = (cell: Cell, hkl: Vec3, point: Vec3) => dot(hkl, cartesianToFractional(point, cell));

/** Distance from a point to the plane, or to the nearest one of the family, Å. */
export function distanceToPlane(cell: Cell, { hkl, at }: LatticePlane, point: Vec3): number {
  const value = planePosition(cell, hkl, point);
  return Math.abs(value - (at ?? Math.round(value))) * planeSpacing(cell, hkl);
}

const CORNERS = [0, 1, 2, 3, 4, 5, 6, 7].map((n): Vec3 => [n & 1, (n >> 1) & 1, (n >> 2) & 1]);
const EDGES = CORNERS.flatMap((from, n) => [0, 1, 2].filter((axis) => !from[axis]).map((axis) => [from, CORNERS[n + 2 ** axis]!] as const));
const TOLERANCE = 1e-6;

/** The part of each plane inside the cell, as a convex polygon. Planes that only touch an edge or a corner are left out. */
export function planePolygons(cell: Cell, { hkl, at }: LatticePlane): Vec3[][] {
  const values = CORNERS.map((corner) => dot(hkl, corner));
  const [low, high] = [Math.min(...values), Math.max(...values)];
  const levels = at === undefined ? Array.from({ length: high - low + 1 }, (_, i) => low + i) : [at];
  const normal = reciprocalVector(cell, hkl);
  const along = cross(normal, Math.abs(normal[0]) < 0.9 * Math.hypot(...normal) ? [1, 0, 0] : [0, 1, 0]);
  const aside = cross(normal, along);
  const scale = Math.hypot(...along) / Math.hypot(...aside);
  return levels.flatMap((level) => {
    const points: Vec3[] = [];
    for (const [from, to] of EDGES) {
      const [a, b] = [dot(hkl, from) - level, dot(hkl, to) - level];
      // An edge that lies on the plane gives both ends, met again from the other edges.
      const places = Math.abs(a - b) < TOLERANCE ? (Math.abs(a) < TOLERANCE ? [0, 1] : []) : [a / (a - b)].filter((t) => t > -TOLERANCE && t < 1 + TOLERANCE);
      for (const t of places) {
        const point = from.map((value, i) => value + t * (to[i]! - value)) as unknown as Vec3;
        if (!points.some((other) => other.every((value, i) => Math.abs(value - point[i]!) < 10 * TOLERANCE))) points.push(point);
      }
    }
    if (points.length < 3) return [];
    const corners = points.map((point) => fractionalToCartesian(point, cell));
    const centre = [0, 1, 2].map((axis) => corners.reduce((sum, corner) => sum + corner[axis]!, 0) / corners.length);
    const turn = (corner: Vec3) => {
      const arm = corner.map((value, i) => value - centre[i]!) as unknown as Vec3;
      return Math.atan2(dot(arm, aside) * scale, dot(arm, along));
    };
    return [corners.sort((a, b) => turn(a) - turn(b))];
  });
}

/** The shortest translation of the lattice that lies on the planes, to look at them edge-on along a row of atoms. */
export function directionInPlane(cell: Cell, hkl: Vec3): Vec3 {
  const reach = Math.max(1, ...hkl.map(Math.abs));
  let best: Vec3 | undefined;
  let length = Infinity;
  for (let u = 0; u <= reach; u += 1) for (let v = u ? -reach : 0; v <= reach; v += 1) for (let w = u || v ? -reach : 1; w <= reach; w += 1) {
    if (u * hkl[0] + v * hkl[1] + w * hkl[2]) continue;
    const direction = fractionalToCartesian([u, v, w], cell);
    const size = Math.hypot(...direction);
    if (size < length - 1e-9) [best, length] = [direction, size];
  }
  return best!;
}
