import { distanceAngstrom } from "./measurements";
import type { Vec3 } from "./structure";

export type ProteinContactClass = "a-only" | "b-only" | "shared";

export interface ProteinContactDifference {
  /** Zero-based ordinal among corresponding Cα pairs with coordinates in both chains. */
  readonly i: number;
  readonly j: number;
  readonly classification: ProteinContactClass;
}

export interface ProteinPairDistanceDifference {
  /** Zero-based ordinal among corresponding Cα pairs with coordinates in both chains. */
  readonly i: number;
  readonly j: number;
  readonly distanceA: number;
  readonly distanceB: number;
  /** Positive means the pair is farther apart in A; negative means farther apart in B. */
  readonly deltaAminusB: number;
}

/** Compare direct, non-periodic Cα pair distances without fitting either structure. */
export function compareProteinPairDistances(
  coordinatesA: readonly Vec3[],
  coordinatesB: readonly Vec3[],
): ProteinPairDistanceDifference[] {
  if (coordinatesA.length !== coordinatesB.length) {
    throw new RangeError("Protein distance maps require equal-length corresponding coordinate arrays.");
  }
  const differences: ProteinPairDistanceDifference[] = [];
  for (let i = 0; i < coordinatesA.length; i += 1) {
    for (let j = i + 1; j < coordinatesA.length; j += 1) {
      const distanceA = distanceAngstrom(coordinatesA[i]!, coordinatesA[j]!);
      const distanceB = distanceAngstrom(coordinatesB[i]!, coordinatesB[j]!);
      differences.push({ i, j, distanceA, distanceB, deltaAminusB: distanceA - distanceB });
    }
  }
  return differences;
}

/**
 * Compare non-periodic intrachain Cα distances for already-corresponding pairs.
 * Self-pairs are excluded; a pair at exactly the cutoff is included.
 */
export function compareProteinContactMaps(
  coordinatesA: readonly Vec3[],
  coordinatesB: readonly Vec3[],
  cutoffAngstrom: number,
): ProteinContactDifference[] {
  if (coordinatesA.length !== coordinatesB.length) {
    throw new RangeError("Protein contact maps require equal-length corresponding coordinate arrays.");
  }
  if (!Number.isFinite(cutoffAngstrom) || cutoffAngstrom < 0) {
    throw new RangeError("Protein contact cutoff must be a finite non-negative value in Å.");
  }

  const differences: ProteinContactDifference[] = [];
  for (let i = 0; i < coordinatesA.length; i += 1) {
    for (let j = i + 1; j < coordinatesA.length; j += 1) {
      const inA = distanceAngstrom(coordinatesA[i]!, coordinatesA[j]!) <= cutoffAngstrom;
      const inB = distanceAngstrom(coordinatesB[i]!, coordinatesB[j]!) <= cutoffAngstrom;
      if (!inA && !inB) continue;
      differences.push({ i, j, classification: inA && inB ? "shared" : inA ? "a-only" : "b-only" });
    }
  }
  return differences;
}
