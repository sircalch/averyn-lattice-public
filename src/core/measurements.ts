import { cartesianToFractional, fractionalToCartesian, StructureInputError, type Cell, type Vec3 } from "./structure";

function vectorBetween(from: Vec3, to: Vec3): Vec3 {
  const vector: Vec3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  if (vector.some((value) => !Number.isFinite(value))) throw new StructureInputError("Measurement coordinates must be finite.");
  return vector;
}

function norm(vector: Vec3): number {
  return Math.hypot(...vector);
}

/** Direct Cartesian distance in Å; periodic minimum-image conventions are intentionally not applied. */
export function distanceAngstrom(first: Vec3, second: Vec3): number {
  return norm(vectorBetween(first, second));
}

/** Exact closest-lattice-image search for the declared periodic axes, with a bounded candidate count. */
export function minimumImageDisplacement(first: Vec3, second: Vec3, cell: Cell, pbc: readonly [boolean, boolean, boolean]): Vec3 {
  const delta = vectorBetween(first, second);
  const fractional = cartesianToFractional(delta, cell);
  const initialShift: Vec3 = fractional.map((value, axis) => pbc[axis] ? -Math.round(value) : 0) as unknown as Vec3;
  if (initialShift.some((shift) => !Number.isSafeInteger(shift))) {
    throw new StructureInputError("Periodic image shift exceeds supported numeric precision; use direct Cartesian mode.");
  }
  let best = fractionalToCartesian([
    fractional[0] + initialShift[0], fractional[1] + initialShift[1], fractional[2] + initialShift[2],
  ], cell);
  let bestNorm = norm(best);

  const inverseBasisColumns = [
    cartesianToFractional([1, 0, 0], cell),
    cartesianToFractional([0, 1, 0], cell),
    cartesianToFractional([0, 0, 1], cell),
  ];
  const rowNorms = [0, 1, 2].map((axis) => Math.hypot(...inverseBasisColumns.map((column) => column[axis]!)));
  // Any candidate no longer than the current best is bounded in each fractional
  // coordinate by ||row_i(cell^-1)|| × bestNorm; enumerate that finite box.
  const ranges = [0, 1, 2].map((axis) => {
    if (!pbc[axis]) return [0, 0] as const;
    const reach = rowNorms[axis]! * bestNorm + 1e-10;
    return [Math.ceil(-fractional[axis]! - reach), Math.floor(-fractional[axis]! + reach)] as const;
  });
  if (ranges.some(([low, high]) => !Number.isSafeInteger(low) || !Number.isSafeInteger(high) || low > high)) {
    throw new StructureInputError("Periodic measurement could not establish a safe lattice search bound; use direct Cartesian mode.");
  }
  const candidateCount = ranges.reduce((product, [low, high]) => product * (high - low + 1), 1);
  if (!Number.isSafeInteger(candidateCount) || candidateCount > 250_000) {
    throw new StructureInputError("Periodic measurement is unsupported for this ill-conditioned cell; use direct Cartesian mode.");
  }

  for (let i = ranges[0]![0]; i <= ranges[0]![1]; i += 1) {
    for (let j = ranges[1]![0]; j <= ranges[1]![1]; j += 1) {
      for (let k = ranges[2]![0]; k <= ranges[2]![1]; k += 1) {
        const shift: Vec3 = [i, j, k];
        const candidate = fractionalToCartesian([
          fractional[0] + shift[0], fractional[1] + shift[1], fractional[2] + shift[2],
        ], cell);
        const candidateNorm = norm(candidate);
        if (candidateNorm < bestNorm) {
          best = candidate;
          bestNorm = candidateNorm;
        }
      }
    }
  }
  return best;
}

export function minimumImageDistanceAngstrom(first: Vec3, second: Vec3, cell: Cell, pbc: readonly [boolean, boolean, boolean]): number {
  return norm(minimumImageDisplacement(first, second, cell, pbc));
}

/** Cartesian angle in degrees at the middle point; no periodic image selection is applied. */
export function angleDegrees(first: Vec3, vertex: Vec3, last: Vec3): number {
  return angleFromVectors(vectorBetween(vertex, first), vectorBetween(vertex, last));
}

export function minimumImageAngleDegrees(first: Vec3, vertex: Vec3, last: Vec3, cell: Cell, pbc: readonly [boolean, boolean, boolean]): number {
  return angleFromVectors(minimumImageDisplacement(vertex, first, cell, pbc), minimumImageDisplacement(vertex, last, cell, pbc));
}

function angleFromVectors(left: Vec3, right: Vec3): number {
  const leftNorm = norm(left);
  const rightNorm = norm(right);
  if (leftNorm === 0 || rightNorm === 0) throw new StructureInputError("An angle requires three points with nonzero vertex arms.");
  const cosine = (left[0] * right[0] + left[1] * right[1] + left[2] * right[2]) / (leftNorm * rightNorm);
  return Math.acos(Math.max(-1, Math.min(1, cosine))) * (180 / Math.PI);
}

/** Signed dihedral angle in degrees, −180 to 180: positive when, looking from the second point to the third, the fourth is clockwise from the first (IUPAC). */
export function dihedralDegrees(first: Vec3, second: Vec3, third: Vec3, fourth: Vec3): number {
  return dihedralFromVectors(vectorBetween(first, second), vectorBetween(second, third), vectorBetween(third, fourth));
}

/** Dihedral angle along the chain of closest periodic images. */
export function minimumImageDihedralDegrees(first: Vec3, second: Vec3, third: Vec3, fourth: Vec3, cell: Cell, pbc: readonly [boolean, boolean, boolean]): number {
  return dihedralFromVectors(minimumImageDisplacement(first, second, cell, pbc), minimumImageDisplacement(second, third, cell, pbc), minimumImageDisplacement(third, fourth, cell, pbc));
}

function dihedralFromVectors(a: Vec3, b: Vec3, c: Vec3): number {
  const cross = (u: Vec3, v: Vec3): Vec3 => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const dot = (u: Vec3, v: Vec3) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const left = cross(a, b);
  const right = cross(b, c);
  // The sine of each bond angle: three atoms on a line leave the plane undefined.
  if (!(norm(left) > 1e-6 * norm(a) * norm(b)) || !(norm(right) > 1e-6 * norm(b) * norm(c))) throw new StructureInputError("A dihedral angle requires that no three consecutive atoms are on a line.");
  return Math.atan2(norm(b) * dot(a, right), dot(left, right)) * (180 / Math.PI);
}

/** Positions of the atoms, each in the periodic image nearest to the one before. */
export function nearestChain(points: readonly Vec3[], cell: Cell, pbc: readonly [boolean, boolean, boolean]): Vec3[] {
  const chain = points.slice(0, 1);
  for (const [i, point] of points.slice(1).entries()) {
    const step = minimumImageDisplacement(points[i]!, point, cell, pbc);
    chain.push(chain[i]!.map((value, axis) => value + step[axis]!) as unknown as Vec3);
  }
  return chain;
}

/** Distance (Å) of two points, angle (°) of three or dihedral (°) of four. */
export function measurementOf(points: readonly Vec3[]): number {
  const [a, b, c, d] = points as [Vec3, Vec3, Vec3?, Vec3?];
  return d ? dihedralDegrees(a, b, c!, d) : c ? angleDegrees(a, b, c) : distanceAngstrom(a, b);
}
