import type { Vec3 } from "./structure";

export type Rotation = readonly [Vec3, Vec3, Vec3];
export interface RigidFit {
  /** Proper rotation and then translation that take the moving points onto the fixed ones. */
  readonly rotation: Rotation;
  readonly translation: Vec3;
  readonly rmsd: number;
}

/** Largest eigenvalue and its unit vector of a symmetric 4×4 matrix, by Jacobi rotations; nothing if it does not converge. */
export function largestEigenvector4(matrix: readonly (readonly number[])[]): { readonly value: number; readonly vector: readonly [number, number, number, number] } | undefined {
  const values: number[][] = matrix.map((row) => [...row]);
  const vectors: number[][] = Array.from({ length: 4 }, (_, row) => Array.from({ length: 4 }, (_, column) => row === column ? 1 : 0));
  let converged = false;
  for (let iteration = 0; iteration < 96; iteration += 1) {
    let p = 0;
    let q = 1;
    let largest = Math.abs(values[p]![q]!);
    for (let row = 0; row < 4; row += 1) {
      for (let column = row + 1; column < 4; column += 1) {
        const candidate = Math.abs(values[row]![column]!);
        if (candidate > largest) { largest = candidate; p = row; q = column; }
      }
    }
    const scale = Math.max(1, ...values.map((row, index) => Math.abs(row[index]!)));
    if (largest <= scale * 1e-14) { converged = true; break; }
    const app = values[p]![p]!;
    const aqq = values[q]![q]!;
    const apq = values[p]![q]!;
    const tau = (aqq - app) / (2 * apq);
    const t = Math.sign(tau || 1) / (Math.abs(tau) + Math.sqrt(1 + tau * tau));
    const cosine = 1 / Math.sqrt(1 + t * t);
    const sine = t * cosine;
    for (let index = 0; index < 4; index += 1) {
      if (index !== p && index !== q) {
        const aip = values[index]![p]!;
        const aiq = values[index]![q]!;
        values[index]![p] = values[p]![index] = cosine * aip - sine * aiq;
        values[index]![q] = values[q]![index] = sine * aip + cosine * aiq;
      }
      const vip = vectors[index]![p]!;
      const viq = vectors[index]![q]!;
      vectors[index]![p] = cosine * vip - sine * viq;
      vectors[index]![q] = sine * vip + cosine * viq;
    }
    values[p]![p] = app - t * apq;
    values[q]![q] = aqq + t * apq;
    values[p]![q] = values[q]![p] = 0;
  }
  if (!converged) return undefined;
  const largest = values.reduce((best, row, index, all) => row[index]! > all[best]![best]! ? index : best, 0);
  const vector = vectors.map((row) => row[largest]!) as [number, number, number, number];
  const norm = Math.hypot(...vector);
  if (!Number.isFinite(norm) || norm === 0) return undefined;
  return { value: values[largest]![largest]!, vector: vector.map((value) => value / norm) as unknown as readonly [number, number, number, number] };
}

/** Quaternion matrix of Horn (1987) for a covariance between moving (rows) and fixed (columns) centred points. */
export function quaternionMatrix(c: readonly (readonly number[])[]): number[][] {
  const [xx, xy, xz] = c[0] as [number, number, number], [yx, yy, yz] = c[1] as [number, number, number], [zx, zy, zz] = c[2] as [number, number, number];
  return [
    [xx + yy + zz, yz - zy, zx - xz, xy - yx],
    [yz - zy, xx - yy - zz, xy + yx, zx + xz],
    [zx - xz, xy + yx, -xx + yy - zz, yz + zy],
    [xy - yx, zx + xz, yz + zy, -xx - yy + zz],
  ];
}

export function rotationOf([w, x, y, z]: readonly [number, number, number, number]): Rotation {
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
  ];
}

export const rotated = (r: Rotation, p: Vec3): Vec3 => [
  r[0][0] * p[0] + r[0][1] * p[1] + r[0][2] * p[2],
  r[1][0] * p[0] + r[1][1] * p[1] + r[1][2] * p[2],
  r[2][0] * p[0] + r[2][1] * p[1] + r[2][2] * p[2],
];
export const placed = ({ rotation, translation }: Pick<RigidFit, "rotation" | "translation">, p: Vec3): Vec3 => {
  const q = rotated(rotation, p);
  return [q[0] + translation[0], q[1] + translation[1], q[2] + translation[2]];
};

/** Least-squares superposition of `moving[i]` onto `fixed[i]`, all with the same weight. */
export function rigidFit(moving: readonly Vec3[], fixed: readonly Vec3[]): RigidFit | undefined {
  const n = moving.length;
  if (!n || n !== fixed.length) return undefined;
  const from = [0, 0, 0], to = [0, 0, 0];
  for (let i = 0; i < n; i += 1) for (let k = 0; k < 3; k += 1) { from[k]! += moving[i]![k]! / n; to[k]! += fixed[i]![k]! / n; }
  const c = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j < 3; j += 1) for (let k = 0; k < 3; k += 1) c[j]![k]! += (moving[i]![j]! - from[j]!) * (fixed[i]![k]! - to[k]!);
  }
  const best = largestEigenvector4(quaternionMatrix(c));
  if (!best) return undefined;
  const rotation = rotationOf(best.vector);
  const centre = rotated(rotation, from as unknown as Vec3);
  const translation: Vec3 = [to[0]! - centre[0], to[1]! - centre[1], to[2]! - centre[2]];
  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    const p = placed({ rotation, translation }, moving[i]!);
    sum += (p[0] - fixed[i]![0]) ** 2 + (p[1] - fixed[i]![1]) ** 2 + (p[2] - fixed[i]![2]) ** 2;
  }
  return { rotation, translation, rmsd: Math.sqrt(sum / n) };
}
