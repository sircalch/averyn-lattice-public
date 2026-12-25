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
