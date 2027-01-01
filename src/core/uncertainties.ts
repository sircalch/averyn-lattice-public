import { cifPrecision, type ListedPrecision } from "./cif";
import { angleDegrees, dihedralDegrees, measurementOf } from "./measurements";
import { cartesianToFractional, cellFromParameters, type StructureData, type Vec3 } from "./structure";

/** An atom of a measurement, at the position of the periodic image that is measured. */
export interface MeasuredPoint { readonly id: string; readonly position: Vec3 }
/**
 * Standard uncertainty (Å or degrees) of a distance, angle or dihedral. Zero if symmetry fixes it; undefined if the file does not allow it.
 * With `value`, that of any other quantity calculated from the positions, such as the distance between two centroids.
 */
export type Uncertainty = (points: readonly MeasuredPoint[], value?: (positions: readonly Vec3[]) => number) => number | undefined;

const RADIAN = Math.PI / 180;
const dot = (a: readonly number[], b: readonly number[]) => a.reduce((sum, value, i) => sum + value * b[i]!, 0);
const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const unit = (a: Vec3): Vec3 => { const size = Math.hypot(...a); return [a[0] / size, a[1] / size, a[2] / size]; };

/**
 * Independent directions of `size` parameters tied by `rows` · p = 0. Parameters without uncertainty are written in
 * terms of the others when there is a choice. Each direction has 1 in its own free parameter.
 */
function independentDirections(rows: readonly (readonly number[])[], su: readonly number[], tolerance: number): { free: number[]; directions: number[][] } {
  const size = su.length;
  const order = su.map((_, i) => i).sort((a, b) => su[a]! - su[b]! || b - a);
  const left = rows.map((row) => [...row]);
  const pivots = new Map<number, number[]>();
  for (const column of order) {
    const best = left.reduce((found, row, i) => Math.abs(row[column]!) > Math.abs(left[found]?.[column] ?? 0) ? i : found, 0);
    if (!left.length || Math.abs(left[best]![column]!) < tolerance) continue;
    const [row] = left.splice(best, 1);
    const scaled = row!.map((value) => value / row![column]!);
    for (const other of [...left, ...pivots.values()]) {
      const factor = other[column]!;
      scaled.forEach((value, i) => { other[i] = other[i]! - factor * value; });
    }
    pivots.set(column, scaled);
  }
  const free = su.map((_, i) => i).filter((i) => !pivots.has(i));
  return { free, directions: free.map((own) => Array.from({ length: size }, (_, i) => i === own ? 1 : pivots.has(i) ? -pivots.get(i)![own]! : 0)) };
}

function inverse(matrix: readonly (readonly number[])[]): number[][] {
  const n = matrix.length;
  const work = matrix.map((row, i) => [...row, ...matrix.map((_, j) => Number(i === j))]);
  for (let column = 0; column < n; column += 1) {
    // Positive definite: the diagonal is never zero.
    const pivot = work[column]!.map((value) => value / work[column]![column]!);
    work.forEach((row, i) => { if (i !== column) { const factor = row[column]!; work[i] = row.map((value, j) => value - factor * pivot[j]!); } });
    work[column] = pivot;
  }
  return work.map((row) => row.slice(n));
}

/** Σ over pairs of independent parameters, as a function of the gradient with respect to all of them. */
interface Block { readonly directions: readonly (readonly number[])[]; readonly covariance: readonly (readonly number[])[] }
function varianceOf({ directions, covariance }: Block, gradient: readonly number[]): number {
  const own = directions.map((direction) => dot(direction, gradient));
  return own.reduce((sum, value, i) => sum + value * dot(covariance[i]!, own), 0);
}

/** Cell lengths and angles, tied as the rotations of the crystal require (a = b and γ = 120°, for example). */
function cellBlock({ cell, cellSu, rotations }: ListedPrecision): Block {
  const cosines = [[1, Math.cos(cell.angles[2] * RADIAN), Math.cos(cell.angles[1] * RADIAN)], [0, 1, Math.cos(cell.angles[0] * RADIAN)], [0, 0, 1]];
  // Relative change of each product of cell vectors with ln a, ln b, ln c, α, β, γ.
  const products = [[0, 0], [1, 1], [2, 2], [1, 2], [0, 2], [0, 1]] as const;
  const changes = products.map(([i, j]) => {
    const row = [0, 0, 0, 0, 0, 0];
    row[i] = row[i]! + cosines[i]![j]!;
    row[j] = row[j]! + cosines[i]![j]!;
    if (i !== j) row[6 - i - j] = -Math.sin(cell.angles[3 - i - j]! * RADIAN);
    return row;
  });
  const place = (i: number, j: number) => products.findIndex(([p, q]) => (p === i && q === j) || (p === j && q === i));
  const rows = rotations.flatMap((rotation) => products.map(([p, q], own) => {
    const row = changes[own]!.map((value) => -value);
    for (let i = 0; i < 3; i += 1) for (let j = 0; j < 3; j += 1) {
      const factor = rotation[i]![p]! * rotation[j]![q]! * cell.lengths[i]! * cell.lengths[j]! / (cell.lengths[p]! * cell.lengths[q]!);
      if (factor) changes[place(i, j)]!.forEach((value, k) => { row[k] = row[k]! + factor * value; });
    }
    return row;
  }));
  const su = cellSu.map((value, i) => i < 3 ? value / cell.lengths[i]! : value * RADIAN);
  const { free, directions } = independentDirections(rows, su, 1e-3);
  return { directions, covariance: free.map((i) => free.map((j) => i === j ? su[i]! ** 2 : 0)) };
}

/** Coordinates of one listed atom. Those of a special position move together or not at all. */
function atomBlock({ su, siteRotations }: ListedPrecision["sites"] extends ReadonlyMap<string, infer Site> ? Site : never, metric: readonly (readonly number[])[]): Block | undefined {
  const known = su.map((value) => value ?? 0);
  const rows = siteRotations.flatMap((rotation) => rotation.map((row, i) => row.map((value, j) => value - Number(i === j))));
  const { free, directions } = independentDirections(rows, known, 1e-6);
  // A hydrogen placed by geometry has no uncertainty of its own: it moves with its atom, so nothing can be said.
  if (free.length && !free.some((i) => known[i]! > 0)) return undefined;
  // An error that is the same in every direction of space is correlated on oblique axes.
  const shape = free.length ? inverse(directions.map((a) => directions.map((b) => dot(a, metric.map((row) => dot(row, b)))))) : [];
  return { directions, covariance: free.map((i, m) => free.map((j, n) => known[i]! * known[j]! * shape[m]![n]! / Math.sqrt(shape[m]![m]! * shape[n]![n]!))) };
}

/** Derivatives of the measurement with respect to each position, per Å. */
function gradients(points: readonly Vec3[]): Vec3[] | undefined {
  const [first, second, third] = points;
  if (points.length === 2) {
    const along = unit(minus(second!, first!));
    return [along.map((value) => -value) as unknown as Vec3, along];
  }
  if (points.length === 3) {
    const [a, b] = [minus(first!, second!), minus(third!, second!)];
    const [ua, ub] = [unit(a), unit(b)];
    const cosine = dot(ua, ub);
    const sine = Math.sqrt(Math.max(0, 1 - cosine * cosine));
    // Three atoms on a line: the angle can only decrease, and the linear formula does not hold.
    if (!(sine > 1e-6)) return undefined;
    const arm = (own: Vec3, other: Vec3, length: number) => own.map((value, i) => (cosine * value - other[i]!) / (length * sine * RADIAN)) as unknown as Vec3;
    const [ga, gb] = [arm(ua, ub, Math.hypot(...a)), arm(ub, ua, Math.hypot(...b))];
    return [ga, ga.map((value, i) => -value - gb[i]!) as unknown as Vec3, gb];
  }
  return numericGradients(points, (moved) => dihedralDegrees(...moved as [Vec3, Vec3, Vec3, Vec3]), 360);
}

function numericGradients(points: readonly Vec3[], value: (positions: readonly Vec3[]) => number, period?: number): Vec3[] {
  const step = 1e-5;
  return points.map((_, k) => [0, 1, 2].map((axis) => {
    const moved = (by: number) => value(points.map((point, i) => i === k ? point.map((own, j) => j === axis ? own + by : own) as unknown as Vec3 : point));
    const change = moved(step) - moved(-step);
    return (period ? change - period * Math.round(change / period) : change) / (2 * step);
  }) as unknown as Vec3);
}

const known = new WeakMap<StructureData, { readonly found: Uncertainty | undefined }>();

/**
 * Uncertainties of the distances and angles of a crystal, from those of its cell and coordinates in the CIF.
 * Undefined if the file has none, or if the structure was edited: they describe the measured atoms.
 */
export function readUncertainties(structure: StructureData): Uncertainty | undefined {
  const before = known.get(structure);
  if (before) return before.found;
  const found = calculator(structure);
  known.set(structure, { found });
  return found;
}

function calculator(structure: StructureData): Uncertainty | undefined {
  // Choosing one alternative moves no atom.
  const chosen = structure.operations?.[0]?.type === "keep-main-alternative" ? structure.operations[0] : undefined;
  if (structure.format !== "cif" || !structure.cell || !/_atom_site[_.]fract_x/i.test(structure.sourceText) || (structure.operations?.length ?? 0) > (chosen ? 1 : 0)) return undefined;
  let listed: ListedPrecision | undefined;
  try {
    listed = cifPrecision(structure.sourceText, structure.metadata.record ? Number(structure.metadata.record) - 1 : undefined);
  } catch {
    return undefined;
  }
  if (!listed || ![...listed.sites.values()].some(({ su }) => su.some((value) => value)) || structure.sites.some((site) => !listed.sites.has(site.id))) return undefined;
  const { cell, sites } = listed;
  const metric = cell.vectors.map((a) => cell.vectors.map((b) => dot(a, b)));
  const cellPart = cellBlock(listed);
  // Change of the cell vectors with ln a, ln b, ln c, α, β, γ.
  const step = 1e-5;
  const cellChanges = [0, 1, 2, 3, 4, 5].map((parameter) => {
    const moved = (by: number) => cellFromParameters(
      cell.lengths.map((value, i) => i === parameter ? value * Math.exp(by) : value) as unknown as Vec3,
      cell.angles.map((value, i) => i + 3 === parameter ? value + by / RADIAN : value) as unknown as Vec3,
    ).vectors;
    const [more, less] = [moved(step), moved(-step)];
    return more.map((vector, i) => vector.map((value, axis) => (value - less[i]![axis]!) / (2 * step)));
  });
  const blocks = new Map<number, Block | undefined>();
  const uncertainty: Uncertainty = (points, value) => {
    const parts = points.map(({ id }) => sites.get(id));
    if (points.length < 2 || (!value && points.length > 4) || parts.some((part) => !part || part.placed === "riding")) return undefined;
    // Within a rigid group the distances and angles were imposed, not measured.
    if (new Set(parts.filter((part) => part!.placed === "group").map((part) => part!.row)).size > 1) return undefined;
    if (!value && points.length === 4) {
      // If three atoms may be on a line, the dihedral may have any value.
      for (const arm of [points.slice(0, 3), points.slice(1)]) {
        const bend = angleDegrees(...arm.map((point) => point.position) as [Vec3, Vec3, Vec3]);
        if (Math.min(bend, 180 - bend) < 3 * (uncertainty(arm) ?? Infinity)) return undefined;
      }
    }
    const positions = points.map((point) => point.position);
    const slopes = value ? numericGradients(positions, value) : gradients(positions);
    if (!slopes) return undefined;
    // Images of the same listed atom share its coordinates, so their changes are added before squaring.
    const perAtom = new Map<number, number[]>();
    const perCell = [0, 0, 0, 0, 0, 0];
    for (const [k, part] of parts.entries()) {
      const slope = slopes[k]!;
      const onAxes = cell.vectors.map((vector) => dot(vector, slope));
      const total = perAtom.get(part!.row) ?? [0, 0, 0];
      for (let j = 0; j < 3; j += 1) total[j] = total[j]! + dot(part!.rotation.map((row) => row[j]!), onAxes);
      perAtom.set(part!.row, total);
      if (!blocks.has(part!.row)) blocks.set(part!.row, atomBlock(part!, metric));
      const fractional = cartesianToFractional(points[k]!.position, cell);
      cellChanges.forEach((change, p) => { perCell[p] = perCell[p]! + fractional.reduce((sum, value, i) => sum + value * dot(change[i]!, slope), 0); });
    }
    let variance = varianceOf(cellPart, perCell);
    for (const [row, gradient] of perAtom) {
      const block = blocks.get(row);
      if (!block) return undefined;
      variance += varianceOf(block, gradient);
    }
    const su = Math.sqrt(Math.max(0, variance));
    return su < 1e-9 ? 0 : su;
  };
  return uncertainty;
}

const MAX_DECIMALS = 6;

/** 1.5234(12): the uncertainty in the last digits, with two of them up to 19, as journals of crystallography ask. */
export function withUncertainty(value: number, su: number | undefined, digits: number): string {
  let decimals = digits;
  let last = 0;
  if (su && Number.isFinite(su)) {
    decimals = 0;
    while (decimals < MAX_DECIMALS && Math.round(su * 10 ** (decimals + 1)) <= 19) decimals += 1;
    last = Math.round(su * 10 ** decimals);
    if (!last) decimals = digits;
  }
  return value.toFixed(decimals) + (last ? `(${last})` : "");
}

/** Distance, angle or dihedral with its unit and, if known, its uncertainty: "1.523(4) Å", "109.5(2)°". */
export function measurementText(points: readonly MeasuredPoint[], uncertainty: Uncertainty | undefined, digits: number): string {
  const text = withUncertainty(measurementOf(points.map((point) => point.position)), uncertainty?.(points), digits);
  if (points.length === 2) return `${text} Å`;
  // −180° and 180° are the same angle, and there is no −0°.
  return `${text.replace(/^-(?=180(?:\.0*)?(?:\(|$)|0(?:\.0*)?(?:\(|$))/, "")}°`;
}
