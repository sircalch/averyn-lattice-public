import { VAN_DER_WAALS } from "./atomRadii";
import { covalentRadius } from "./bonds";
import { possibleBonds, readDisorder } from "./disorder";
import { wholeMolecules } from "./molecules";
import { withoutMetalContacts } from "./polyhedra";
import { compositionText } from "./singleMolecule";
import { cartesianToFractional, fractionalToCartesian, type AtomicSite, type Cell, type StructureData, type Vec3 } from "./structure";
import type { VolumetricGrid } from "./volumetric";

/** Radius in Å of the sphere that is rolled by default: 1.2 Å, as in the programs of crystallography. */
export const DEFAULT_PROBE = 1.2;
export const PROBE_LIMITS = [0.5, 3] as const;
const MAX_POINTS = 1_000_000;
/** Small cells can have a finer grid at no cost. */
const USUAL_POINTS = 200_000;

export interface Sphere { readonly position: Vec3; readonly radius: number }

export interface VoidRegion {
  /** Å³ per cell that the probe can fill without touching an atom. */
  readonly volume: number;
  /** In how many directions it runs through the crystal: 0 is a closed cavity, 1 a channel. */
  readonly dimensions: 0 | 1 | 2 | 3;
  /** Of a channel, as lattice indices [u v w]. */
  readonly direction?: Vec3 | undefined;
  /** Largest sphere that fits in it. */
  readonly largest: Sphere;
}

export interface Voids {
  readonly probe: number;
  /** Å between grid points, at most. */
  readonly spacing: number;
  /** Å³ per cell, of all the regions. */
  readonly volume: number;
  /** Å³ per cell where the centre of the probe can be. */
  readonly centreVolume: number;
  /** From the largest to the smallest. */
  readonly regions: readonly VoidRegion[];
  /** Largest sphere that fits in the crystal; undefined if atoms leave no gap. */
  readonly largest: Sphere | undefined;
  /** Radius of the largest sphere that can go through the crystal without end; undefined if none can. */
  readonly passing: number | undefined;
  /** To draw the regions: they are where it is greater than `level`. */
  readonly grid: VolumetricGrid;
  readonly level: number;
}

export const voidRadius = (element: string): number => VAN_DER_WAALS[element] ?? (covalentRadius(element) ?? 1.5) + 0.8;

interface Ball { readonly at: Vec3; readonly radius: number }

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const plus = (a: Vec3, b: Vec3, factor = 1): Vec3 => [a[0] + b[0] * factor, a[1] + b[1] * factor, a[2] + b[2] * factor];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const clamp = (value: number) => Math.min(1, Math.max(0, value));

/** Å between neighbouring lattice planes of each face of the cell. */
function cellHeights({ vectors: [a, b, c] }: Cell): Vec3 {
  const [bc, ca, ab] = [cross(b, c), cross(c, a), cross(a, b)];
  const volume = Math.abs(dot(a, bc));
  return [volume / Math.hypot(...bc), volume / Math.hypot(...ca), volume / Math.hypot(...ab)];
}

type Dims = readonly [number, number, number];
type Steps = readonly [Vec3, Vec3, Vec3];

/** Visits the points of the periodic grid within `reach` of a place given in grid units. */
function visitBall(dims: Dims, steps: Steps, extent: Vec3, place: Vec3, reach: number, visit: (index: number, squared: number) => void) {
  const [nx, ny, nz] = dims, [a, b, c] = steps;
  const cc = dot(c, c), limit = reach * reach;
  const range = (axis: 0 | 1) => [Math.ceil(place[axis] - reach * extent[axis]), Math.floor(place[axis] + reach * extent[axis])] as const;
  const [firstI, lastI] = range(0), [firstJ, lastJ] = range(1);
  for (let i = firstI; i <= lastI; i += 1) {
    const di = i - place[0], row = (((i % nx) + nx) % nx) * ny;
    for (let j = firstJ; j <= lastJ; j += 1) {
      const dj = j - place[1];
      const x = di * a[0] + dj * b[0], y = di * a[1] + dj * b[1], z = di * a[2] + dj * b[2];
      // |p + t c|² ≤ reach² gives the stretch of this row that is inside.
      const half = (x * c[0] + y * c[1] + z * c[2]) / cc, pp = x * x + y * y + z * z;
      const inside = half * half - (pp - limit) / cc;
      if (inside < 0) continue;
      const width = Math.sqrt(inside);
      const start = (row + (((j % ny) + ny) % ny)) * nz;
      const last = Math.floor(place[2] - half + width);
      let k = Math.ceil(place[2] - half - width);
      let wrapped = ((k % nz) + nz) % nz;
      for (; k <= last; k += 1) {
        const t = k - place[2];
        visit(start + wrapped, pp + cc * t * (2 * half + t));
        wrapped = wrapped + 1 === nz ? 0 : wrapped + 1;
      }
    }
  }
}

/** Distance from every grid point to the nearest atom surface. */
function surfaceDistances(atoms: readonly Ball[], cell: Cell, dims: Dims, steps: Steps, extent: Vec3): Float32Array {
  const values = new Float32Array(dims[0] * dims[1] * dims[2]);
  for (let reach = 3; ; reach *= 2) {
    values.fill(Infinity);
    for (const { at, radius } of atoms) {
      const place = cartesianToFractional(at, cell).map((value, i) => value * dims[i]!) as unknown as Vec3;
      visitBall(dims, steps, extent, place, reach + radius, (index, squared) => {
        const distance = Math.sqrt(squared) - radius;
        if (distance < values[index]!) values[index] = distance;
      });
    }
    if (!values.includes(Infinity)) return values;
  }
}

/** Lattice translations found in a region, kept independent. */
function withTranslation(basis: readonly Vec3[], found: Vec3): readonly Vec3[] {
  if (basis.length === 3) return basis;
  if (basis.length === 2) return dot(cross(basis[0]!, basis[1]!), found) ? [...basis, found] : basis;
  if (basis.length === 1) return cross(basis[0]!, found).some(Boolean) ? [...basis, found] : basis;
  return [found];
}

const greatestDivisor = (a: number, b: number): number => b ? greatestDivisor(b, a % b) : Math.abs(a);

/** Smallest indices of a lattice direction, with its first non-zero one positive. */
function directionOf(vector: Vec3): Vec3 {
  const sign = vector.find(Boolean)! < 0 ? -1 : 1;
  const divisor = vector.reduce(greatestDivisor) * sign;
  return vector.map((value) => value / divisor + 0) as unknown as Vec3;
}

interface Connected {
  /** Region of each point at `probe` or farther from the atoms; −1 in the others. */
  readonly region: Int32Array;
  readonly translations: readonly (readonly Vec3[])[];
  /** Grid point and distance at which the crystal is first crossed from side to side. */
  readonly passing: { readonly index: number; readonly distance: number } | undefined;
}

/**
 * Adds the points from the farthest to the nearest to the atoms, joining neighbours. When a region meets itself
 * in another cell it runs through the crystal, and the last point added is its narrowest place.
 */
function connect(distances: Float32Array, dims: Dims, probe: number): Connected {
  const [nx, ny, nz] = dims, size = distances.length;
  const width = 0.001;
  const bin = (distance: number) => Math.floor(distance / width);
  const top = distances.reduce((most, value) => Math.max(most, value), 0);
  // Order by counting: nearer than one bin makes no difference.
  const counts = new Uint32Array(bin(top) + 2);
  for (const value of distances) if (value > 0) counts[bin(top) - bin(value) + 1]! += 1;
  for (let i = 1; i < counts.length; i += 1) counts[i]! += counts[i - 1]!;
  const order = new Uint32Array(counts[counts.length - 1]!);
  for (let index = 0; index < size; index += 1) if (distances[index]! > 0) order[counts[bin(top) - bin(distances[index]!)]!++] = index;

  const parent = new Int32Array(size).fill(-1);
  // Cell of each point as seen from its parent.
  const shift = new Int16Array(size * 3);
  const translations = new Map<number, readonly Vec3[]>();
  const find = (start: number) => {
    let point = start;
    while (parent[point] !== point) {
      const up = parent[point]!, above = parent[up]!;
      if (above !== up) for (let x = 0; x < 3; x += 1) shift[point * 3 + x]! += shift[up * 3 + x]!;
      parent[point] = above;
      point = above;
    }
    // One step is left at most.
    return point;
  };
  const cellOf = (point: number, root: number, x: number) => {
    let total = 0;
    for (let at = point; at !== root; at = parent[at]!) total += shift[at * 3 + x]!;
    return total;
  };
  const region = new Int32Array(size).fill(-1);
  const found: (readonly Vec3[])[] = [];
  const keepRegions = (count: number) => {
    const numbers = new Map<number, number>();
    for (let n = 0; n < count; n += 1) {
      const root = find(order[n]!);
      if (!numbers.has(root)) { numbers.set(root, numbers.size); found.push(translations.get(root) ?? []); }
      region[order[n]!] = numbers.get(root)!;
    }
  };
  let passing: Connected["passing"];
  let kept = false;
  for (let n = 0; n < order.length && !(kept && passing); n += 1) {
    const point = order[n]!, distance = distances[point]!;
    // Within a bin the order is not exact, so the region is closed when its whole bin is.
    if (!kept && bin(distance) < bin(probe)) { keepRegions(n); kept = true; }
    parent[point] = point;
    const i = Math.floor(point / (ny * nz)), j = Math.floor(point / nz) % ny, k = point % nz;
    for (let di = -1; di <= 1; di += 1) for (let dj = -1; dj <= 1; dj += 1) for (let dk = -1; dk <= 1; dk += 1) {
      if (!di && !dj && !dk) continue;
      const wi = i + di < 0 ? -1 : i + di >= nx ? 1 : 0, wj = j + dj < 0 ? -1 : j + dj >= ny ? 1 : 0, wk = k + dk < 0 ? -1 : k + dk >= nz ? 1 : 0;
      const other = ((i + di - wi * nx) * ny + j + dj - wj * ny) * nz + k + dk - wk * nz;
      if (parent[other]! < 0) continue;
      const own = find(point), theirs = find(other);
      const gap: Vec3 = [cellOf(point, own, 0) + wi - cellOf(other, theirs, 0), cellOf(point, own, 1) + wj - cellOf(other, theirs, 1), cellOf(point, own, 2) + wk - cellOf(other, theirs, 2)];
      if (own !== theirs) {
        parent[theirs] = own;
        for (let x = 0; x < 3; x += 1) shift[theirs * 3 + x] = gap[x]!;
        const more = translations.get(theirs);
        if (more) translations.set(own, more.reduce(withTranslation, translations.get(own) ?? []));
      } else if (gap[0] || gap[1] || gap[2]) {
        translations.set(own, withTranslation(translations.get(own) ?? [], gap));
        passing ??= { index: point, distance };
      }
    }
  }
  if (!kept) keepRegions(order.length);
  return { region, translations: found, passing };
}

/** Atoms and their images whose surface is within `reach` of a point, from the nearest. */
function ballsNear(atoms: readonly Ball[], cell: Cell, heights: Vec3, point: Vec3, reach: number): Ball[] {
  const centre = cartesianToFractional(point, cell);
  const near: { ball: Ball; gap: number }[] = [];
  for (const { at, radius } of atoms) {
    const place = cartesianToFractional(at, cell);
    const [low, high] = [-1, 1].map((side) => place.map((value, i) => side < 0
      ? Math.ceil(centre[i]! - value - (reach + radius) / heights[i]!) : Math.floor(centre[i]! - value + (reach + radius) / heights[i]!))) as [number[], number[]];
    for (let i = low[0]!; i <= high[0]!; i += 1) for (let j = low[1]!; j <= high[1]!; j += 1) for (let k = low[2]!; k <= high[2]!; k += 1) {
      const image = plus(at, fractionalToCartesian([i, j, k], cell));
      const gap = Math.hypot(...minus(image, point)) - radius;
      if (gap <= reach) near.push({ ball: { at: image, radius }, gap });
    }
  }
  return near.sort((a, b) => a.gap - b.gap).map(({ ball }) => ball);
}

/** Atoms and images that can stop a probe from touching an atom. */
function neighbours(atoms: readonly Ball[], places: readonly Vec3[], cell: Cell, heights: Vec3, own: number, probe: number): (Ball & { readonly index: number })[] {
  const [x, y, z] = places[own]!, { at, radius } = atoms[own]!;
  const found: (Ball & { readonly index: number })[] = [];
  for (let n = 0; n < atoms.length; n += 1) {
    const other = atoms[n]!, place = places[n]!, reach = radius + other.radius + 2 * probe;
    const [di, dj, dk] = [reach / heights[0], reach / heights[1], reach / heights[2]];
    for (let i = Math.ceil(x - place[0] - di); i <= x - place[0] + di; i += 1) for (let j = Math.ceil(y - place[1] - dj); j <= y - place[1] + dj; j += 1) for (let k = Math.ceil(z - place[2] - dk); k <= z - place[2] + dk; k += 1) {
      const image = plus(other.at, fractionalToCartesian([i, j, k], cell));
      const length = Math.hypot(...minus(image, at));
      if (length > 0 && length < reach) found.push({ at: image, radius: other.radius, index: n });
    }
  }
  return found;
}

/** Centres of the probe that touch three balls; the first is given by its centre and its radius plus that of the probe. */
function cornersOf(at: Vec3, reach: number, second: Ball, third: Ball, probe: number): Vec3[] {
  const u = minus(second.at, at), v = minus(third.at, at), w = cross(u, v);
  const ww = dot(w, w), uu = dot(u, u), vv = dot(v, v);
  if (ww < 1e-6 * uu * vv) return [];
  const p = (uu + reach ** 2 - (second.radius + probe) ** 2) / 2, q = (vv + reach ** 2 - (third.radius + probe) ** 2) / 2;
  const [vw, wu] = [cross(v, w), cross(w, u)];
  const foot: Vec3 = [(p * vw[0] + q * wu[0]) / ww, (p * vw[1] + q * wu[1]) / ww, (p * vw[2] + q * wu[2]) / ww];
  const rest = reach ** 2 - dot(foot, foot);
  if (rest < 0) return [];
  const middle = plus(at, foot), side = Math.sqrt(rest / ww);
  return [plus(middle, w, side), plus(middle, w, -side)];
}

/** Whether a point is at `distance` or farther from every ball. */
function isFree(balls: readonly Ball[], [x, y, z]: Vec3, distance: number): boolean {
  for (const { at, radius } of balls) if ((at[0] - x) ** 2 + (at[1] - y) ** 2 + (at[2] - z) ** 2 < (radius + distance) ** 2) return false;
  return true;
}

const clearance = (balls: readonly Ball[], point: Vec3) => balls.reduce((least, { at, radius }) => Math.min(least, Math.hypot(at[0] - point[0], at[1] - point[1], at[2] - point[2]) - radius), Infinity);

/** Sphere that touches four balls from outside. */
function touchingFour(balls: readonly [Ball, Ball, Ball, Ball]): Sphere | undefined {
  const [first, ...others] = balls;
  const [u, v, w] = others.map((ball) => minus(ball.at, first.at)) as [Vec3, Vec3, Vec3];
  const [vw, wu, uv] = [cross(v, w), cross(w, u), cross(u, v)];
  const determinant = dot(u, vw);
  if (Math.abs(determinant) < 1e-4 * Math.hypot(...u) * Math.hypot(...v) * Math.hypot(...w)) return undefined;
  const solve = (x: number, y: number, z: number): Vec3 => plus(plus(plus([0, 0, 0], vw, x / determinant), wu, y / determinant), uv, z / determinant);
  const squares = others.map((ball, i) => (dot([u, v, w][i]!, [u, v, w][i]!) + first.radius ** 2 - ball.radius ** 2) / 2) as [number, number, number];
  const still = solve(...squares), moving = solve(...others.map((ball) => first.radius - ball.radius) as [number, number, number]);
  const radius = touchingRadius(still, moving, first.radius);
  return radius === undefined ? undefined : { position: plus(plus(first.at, still), moving, radius), radius };
}

/** Smallest positive r with |still + r · moving| = r + own. */
function touchingRadius(still: Vec3, moving: Vec3, own: number): number | undefined {
  const a = dot(moving, moving) - 1, b = dot(still, moving) - own, c = dot(still, still) - own ** 2;
  const root = Math.sqrt(b * b - a * c);
  return (Math.abs(a) < 1e-12 ? [-c / (2 * b)] : [(-b + root) / a, (-b - root) / a]).filter((value) => value > 0).sort((x, y) => x - y)[0];
}

/** Top of the free space around a grid point. */
function climb(balls: readonly Ball[], start: Vec3, step: number): Sphere {
  let position = start, radius = clearance(balls, start);
  for (let size = step; size > step / 20; size /= 2) for (let moved = true; moved;) {
    moved = false;
    const from = position;
    for (let i = -1; i <= 1; i += 1) for (let j = -1; j <= 1; j += 1) for (let k = -1; k <= 1; k += 1) {
      const next: Vec3 = [from[0] + i * size, from[1] + j * size, from[2] + k * size];
      // Farther away other atoms would be needed, and another grid point is nearer.
      if (Math.hypot(...minus(next, start)) > 2.5 * step) continue;
      const own = clearance(balls, next);
      if (own > radius + size / 50) { radius = own; position = next; moved = true; }
    }
  }
  // At the top, the sphere touches four atoms or more. A higher top may be next to this one.
  for (let better = true; better;) {
    better = false;
    const reached = position, lowest = radius;
    const close = balls.map((ball) => ({ ball, gap: Math.hypot(...minus(ball.at, reached)) - ball.radius })).filter(({ gap }) => gap < lowest + step).sort((a, b) => a.gap - b.gap).slice(0, 16).map(({ ball }) => ball);
    for (let i = 0; i < close.length; i += 1) for (let j = i + 1; j < close.length; j += 1) for (let k = j + 1; k < close.length; k += 1) for (let l = k + 1; l < close.length; l += 1) {
      const sphere = touchingFour([close[i]!, close[j]!, close[k]!, close[l]!]);
      if (sphere && sphere.radius > radius + 1e-9 && Math.hypot(...minus(sphere.position, reached)) < 2 * step && Math.hypot(...minus(sphere.position, start)) < 3 * step && clearance(balls, sphere.position) > sphere.radius - 1e-6) {
        ({ position, radius } = sphere);
        better = true;
      }
    }
  }
  return { position, radius };
}

/** Sphere with its centre in the plane of three balls that touches them all. */
function touching(first: Ball, second: Ball, third: Ball): Sphere | undefined {
  const u = minus(second.at, first.at), v = minus(third.at, first.at);
  const [uu, uv, vv] = [dot(u, u), dot(u, v), dot(v, v)];
  const determinant = uu * vv - uv * uv;
  if (!(determinant > 1e-6 * uu * vv)) return undefined;
  // centre = first + s u + t v, with s and t linear in the radius.
  const solve = (p: number, q: number) => [(p * vv - q * uv) / determinant, (q * uu - p * uv) / determinant] as const;
  const [s0, t0] = solve((uu + first.radius ** 2 - second.radius ** 2) / 2, (vv + first.radius ** 2 - third.radius ** 2) / 2);
  const [s1, t1] = solve(first.radius - second.radius, first.radius - third.radius);
  const still = plus(plus([0, 0, 0], u, s0), v, t0), moving = plus(plus([0, 0, 0], u, s1), v, t1);
  const radius = touchingRadius(still, moving, first.radius);
  if (radius === undefined) return undefined;
  const [s, t] = [s0 + s1 * radius, t0 + t1 * radius];
  // Outside the triangle the gap is not the narrowest place.
  if (s < -1e-6 || t < -1e-6 || s + t > 1 + 1e-6) return undefined;
  return { position: plus(plus(first.at, u, s), v, t), radius };
}

/** The narrowest place is a window between three atoms or more: its radius, from the grid point closest to it. */
function windowRadius(balls: readonly Ball[], point: Vec3, distance: number, spacing: number): number {
  const nearest = balls.slice(0, 14);
  let best = { radius: distance, away: 2 * spacing };
  for (let i = 0; i < nearest.length; i += 1) for (let j = i + 1; j < nearest.length; j += 1) for (let k = j + 1; k < nearest.length; k += 1) {
    const sphere = touching(nearest[i]!, nearest[j]!, nearest[k]!);
    if (!sphere || sphere.radius < distance - 0.005) continue;
    const away = Math.hypot(...minus(sphere.position, point));
    if (away < best.away && clearance(balls, sphere.position) > sphere.radius - 1e-6) best = { radius: sphere.radius, away };
  }
  return best.radius;
}

/** Free space of a crystal for a sphere of radius `probe`, with the atoms as van der Waals spheres. */
export function findVoids(structure: Pick<StructureData, "sites"> & { readonly cell: Cell }, probe = DEFAULT_PROBE): Voids {
  const { cell } = structure;
  const atoms: Ball[] = structure.sites.map((site) => ({ at: site.position, radius: voidRadius(site.element) }));
  const heights = cellHeights(cell);
  const spacing = Math.max(Math.min(0.35, probe / 6, Math.max(probe / 9, Math.cbrt(cell.volume / USUAL_POINTS))), Math.cbrt(cell.volume / MAX_POINTS));
  const dims = cell.lengths.map((length) => Math.max(4, Math.ceil(length / spacing))) as unknown as Dims;
  const steps = cell.vectors.map((vector, i) => vector.map((value) => value / dims[i]!)) as unknown as Steps;
  // Grid steps per Å across the planes of each axis.
  const extent = heights.map((height, i) => dims[i]! / height) as unknown as Vec3;
  const [nx, ny, nz] = dims, size = nx * ny * nz, pointVolume = cell.volume / size;
  const distances = surfaceDistances(atoms, cell, dims, steps, extent);
  const { region, translations, passing } = connect(distances, dims, probe);
  const diagonal = Math.max(...[[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([j, k]) => Math.hypot(...plus(plus(steps[0], steps[1], j), steps[2], k))));
  const positionOf = (index: number): Vec3 => {
    const i = Math.floor(index / (ny * nz)), j = Math.floor(index / nz) % ny, k = index % nz;
    return plus(plus(plus([0, 0, 0], steps[0], i), steps[1], j), steps[2], k);
  };

  const near = (point: Vec3, distance: number) => ballsNear(atoms, cell, heights, point, distance + 6 * spacing);
  /** Not lower than its 26 neighbours. */
  const isPeak = (index: number) => {
    const i = Math.floor(index / (ny * nz)), j = Math.floor(index / nz) % ny, k = index % nz;
    for (let n = 0; n < 27; n += 1) {
      const other = (((i + Math.floor(n / 9) - 1 + nx) % nx) * ny + (j + Math.floor(n / 3) % 3 - 1 + ny) % ny) * nz + (k + n % 3 - 1 + nz) % nz;
      if (distances[other]! > distances[index]!) return false;
    }
    return true;
  };
  const tight: Sphere[] = [];
  const extra: { readonly sphere: Sphere; readonly number: number }[] = [];
  const nearestImage = (from: Vec3, to: Vec3) => fractionalToCartesian(cartesianToFractional(minus(to, from), cell).map((value) => value - Math.round(value)) as unknown as Vec3, cell);
  /** Region with a grid point close to a place, and allowed; the closest one. */
  const regionNear = (position: Vec3, reach: number, allowed: (way: Vec3) => boolean): number => {
    const [i, j, k] = cartesianToFractional(position, cell).map((value, axis) => Math.round(value * dims[axis]!)) as [number, number, number];
    const wrap = (value: number, n: number) => ((value % n) + n) % n;
    let closest = Infinity, number = -1;
    for (let di = -reach; di <= reach; di += 1) for (let dj = -reach; dj <= reach; dj += 1) for (let dk = -reach; dk <= reach; dk += 1) {
      const other = (wrap(i + di, nx) * ny + wrap(j + dj, ny)) * nz + wrap(k + dk, nz);
      if (region[other]! < 0) continue;
      const way = minus(plus(plus(plus([0, 0, 0], steps[0], i + di), steps[1], j + dj), steps[2], k + dk), position);
      const length = Math.hypot(...way);
      if (length < closest && allowed(way)) { closest = length; number = region[other]!; }
    }
    return number;
  };
  /** Gives a place where the probe fits to the region it can go to straight, or to a new one. */
  const claim = (sphere: Sphere, balls: readonly Ball[]) => {
    const joined = (way: Vec3) => [1, 2, 3, 4, 5, 6, 7, 8].every((n) => clearance(balls, plus(sphere.position, way, n / 8)) > probe - 1e-3);
    let number = regionNear(sphere.position, 1, joined);
    if (number < 0) {
      const same = tight.findIndex(({ position }) => { const way = nearestImage(sphere.position, position); return Math.hypot(...way) < 2 * spacing && joined(way); });
      number = translations.length + (same < 0 ? tight.push(sphere) - 1 : same);
    }
    extra.push({ sphere, number });
  };
  // Cavities where the probe fits so tightly that its centre falls between the points of the grid.
  for (let index = 0; index < size; index += 1) {
    const distance = distances[index]!;
    if (distance >= probe || distance < probe - diagonal / 2 || region[index]! >= 0 || !isPeak(index)) continue;
    const balls = near(positionOf(index), distance);
    const sphere = climb(balls, positionOf(index), spacing);
    if (sphere.radius >= probe) claim(sphere, balls);
  }
  // Centres of a probe that touches the atoms, which limit where it can go: the grid alone is coarse for small voids.
  const contacts: { readonly position: Vec3; readonly number: number }[] = [];
  const places = atoms.map(({ at }) => cartesianToFractional(at, cell));
  for (const [own, { at, radius }] of atoms.entries()) {
    const around = neighbours(atoms, places, cell, heights, own, probe);
    const touch = (position: Vec3) => {
      const [i, j, k] = cartesianToFractional(position, cell).map((value, axis) => ((Math.round(value * dims[axis]!) % dims[axis]!) + dims[axis]!) % dims[axis]!) as [number, number, number];
      if (distances[(i * ny + j) * nz + k]! < probe - diagonal / 2 || !isFree(around, position, probe - 1e-6)) return;
      let number = regionNear(position, 1, () => true);
      if (number < 0) {
        const close = extra.find(({ sphere }) => Math.hypot(...nearestImage(position, sphere.position)) < 2 * spacing);
        if (close) number = close.number;
        else {
          const balls = near(position, probe);
          claim(climb(balls, position, spacing), balls);
          number = extra[extra.length - 1]!.number;
        }
      }
      contacts.push({ position, number });
    };
    // Corners: the probe touches three atoms at once. Each one is found from its first atom.
    const later = around.filter(({ index }) => index >= own);
    for (let m = 0; m < later.length; m += 1) for (let n = m + 1; n < later.length; n += 1) cornersOf(at, radius + probe, later[m]!, later[n]!, probe).forEach(touch);
    // Points evenly spread over the sphere of contact.
    const reach = radius + probe, count = Math.ceil(4 * Math.PI * reach * reach / (probe / 4) ** 2);
    for (let n = 0; n < count; n += 1) {
      const z = 1 - (2 * n + 1) / count, ring = Math.sqrt(1 - z * z), turn = Math.PI * (1 + Math.sqrt(5)) * (n + 0.5);
      touch([at[0] + reach * ring * Math.cos(turn), at[1] + reach * ring * Math.sin(turn), at[2] + reach * z]);
    }
  }

  // The probe fills what is within its radius of the places where its centre can be.
  const margin = 1.5 * spacing;
  const away = new Float32Array(size).fill(probe + margin);
  const owner = new Int32Array(size).fill(-1);
  let centreVolume = 0;
  const fill = (place: Vec3, number: number) => visitBall(dims, steps, extent, place, probe + margin, (point, squared) => {
    const length = Math.sqrt(squared);
    if (region[point]! < 0 && length < away[point]!) { away[point] = length; owner[point] = number; }
  });
  for (const { position, number } of [...extra.map(({ sphere, number: own }) => ({ position: sphere.position, number: own })), ...contacts]) fill(cartesianToFractional(position, cell).map((value, i) => value * dims[i]!) as unknown as Vec3, number);
  for (let index = 0; index < size; index += 1) {
    const distance = distances[index]!;
    centreVolume += clamp(0.5 + (distance - probe) / spacing) * pointVolume;
    if (region[index]! < 0) continue;
    away[index] = 0;
    owner[index] = region[index]!;
  }
  const volumes = [...translations, ...tight].map(() => 0);
  const tops = translations.map(() => 0);
  for (let index = 0; index < size; index += 1) {
    if (owner[index]! >= 0) volumes[owner[index]!]! += clamp(0.5 + (probe - away[index]!) / spacing) * pointVolume;
    if (region[index]! >= 0) tops[region[index]!] = Math.max(tops[region[index]!]!, distances[index]!);
  }

  // Grid points higher than their neighbours, by region: the highest one on the grid may be the second in fact.
  const peaks = new Map<number, number[]>();
  const top = distances.reduce((most, value) => Math.max(most, value), -Infinity);
  for (let index = 0; index < size; index += 1) {
    const own = distances[index]!, number = region[index]!;
    if (own < (number < 0 ? top : tops[number]!) - diagonal / 2) continue;
    if (!isPeak(index)) continue;
    const list = peaks.get(number);
    if (list) list.push(index); else peaks.set(number, [index]);
  }
  const highest = (number: number): Sphere | undefined => {
    let best: Sphere | undefined;
    for (const index of (peaks.get(number) ?? []).sort((a, b) => distances[b]! - distances[a]!).slice(0, 200)) {
      // Moving away from a grid point cannot gain more than the length of the move.
      if (best && distances[index]! + diagonal / 2 < best.radius) break;
      const sphere = climb(near(positionOf(index), distances[index]!), positionOf(index), spacing);
      if (!best || sphere.radius > best.radius + 1e-6) best = sphere;
    }
    for (const { sphere, number: own } of extra) if (own === number && (!best || sphere.radius > best.radius)) best = sphere;
    return best;
  };
  const regions = [...translations.map((found, number): VoidRegion => ({
    volume: volumes[number]!,
    dimensions: found.length as VoidRegion["dimensions"],
    ...(found.length === 1 ? { direction: directionOf(found[0]!) } : {}),
    largest: highest(number)!,
  })), ...tight.map((_, n): VoidRegion => ({ volume: volumes[translations.length + n]!, dimensions: 0, largest: highest(translations.length + n)! }))].sort((a, b) => b.volume - a.volume);
  const largest = regions.length ? regions.reduce((best, { largest: own }) => own.radius > best.radius ? own : best, regions[0]!.largest) : highest(-1);
  const fits = largest && largest.radius > 0 ? largest : undefined;
  const values = away.map((value) => probe + margin - value);
  return {
    probe, spacing, centreVolume, regions, largest: fits,
    volume: volumes.reduce((sum, value) => sum + value, 0),
    passing: passing && windowRadius(near(positionOf(passing.index), passing.distance), positionOf(passing.index), passing.distance, spacing),
    grid: { label: "voids", dims, origin: [0, 0, 0], steps, values, periodic: true, min: 0, max: probe + margin, integral: 0, squareIntegral: 0 },
    level: margin,
  };
}

/** One row per region, largest first. */
export function voidsCsv({ regions, probe }: Voids, cell: Cell): string {
  const rows = regions.map(({ volume, dimensions, direction, largest }, i) => [
    i + 1, probe, volume.toFixed(1), (100 * volume / cell.volume).toFixed(2), dimensions, direction ? direction.join(" ") : "",
    (2 * largest.radius).toFixed(2), ...cartesianToFractional(largest.position, cell).map((value) => (value - Math.floor(value)).toFixed(4)),
  ].join(","));
  return ["region,probe_radius_A,volume_A3,percent_of_cell,dimensions,channel_direction,largest_sphere_diameter_A,x,y,z", ...rows].join("\n") + "\n";
}

export interface LooseKind { readonly formula: string; readonly count: number; readonly ids: ReadonlySet<string> }

/** Kinds of molecules not joined to the rest, from the lightest composition; empty if everything is of one kind. */
export function looseKinds(structure: StructureData): LooseKind[] {
  const { moleculeOf, endless } = wholeMolecules(structure, withoutMetalContacts(possibleBonds(structure, readDisorder(structure))));
  const molecules = new Map<number, AtomicSite[]>();
  for (const site of structure.sites) {
    const number = moleculeOf.get(site.id)!;
    const list = molecules.get(number);
    if (list) list.push(site); else molecules.set(number, [site]);
  }
  const kinds = new Map<string, { formula: string; count: number; ids: Set<string>; size: number; endless: boolean }>();
  for (const [number, sites] of molecules) {
    const formula = compositionText(sites), key = `${formula} ${endless.has(number)}`;
    const kind = kinds.get(key) ?? { formula, count: 0, ids: new Set<string>(), size: sites.length, endless: endless.has(number) };
    kind.count += 1;
    sites.forEach((site) => kind.ids.add(site.id));
    kinds.set(key, kind);
  }
  return kinds.size < 2 ? [] : [...kinds.values()].filter((kind) => !kind.endless).sort((a, b) => a.size - b.size).map(({ formula, count, ids }) => ({ formula, count, ids }));
}
