import type { ProteinChain, ProteinFitResult, ProteinSequenceAlignment } from "./protein";
import { proteinResidueKey } from "./protein";
import type { AtomicSite, StructureData, Vec3 } from "./structure";

export interface ProteinCloudAtom {
  readonly id: string;
  readonly source: "a" | "b";
  readonly element: string;
  readonly position: Vec3;
  readonly residueKey: string;
  readonly sequenceMapped: boolean;
  readonly cAlphaDisplacementAngstrom?: number;
}

export interface ProteinAtomCloud {
  readonly atoms: readonly ProteinCloudAtom[];
  readonly atomCountA: number;
  readonly atomCountB: number;
  readonly sequenceMappedAtomCountA: number;
  readonly sequenceMappedAtomCountB: number;
  readonly maximumDisplacementAngstrom: number;
  readonly spanAngstrom: number;
}

function transformBtoA(position: Vec3, fit: ProteinFitResult): Vec3 {
  const rotated = fit.rotationBtoA.map((row) => row[0] * position[0] + row[1] * position[1] + row[2] * position[2]) as unknown as Vec3;
  return [
    rotated[0] + fit.translationBtoA[0],
    rotated[1] + fit.translationBtoA[1],
    rotated[2] + fit.translationBtoA[2],
  ];
}

function heavyAtomsForChain(structure: StructureData, chain: ProteinChain): readonly AtomicSite[] {
  const residueKeys = new Set(chain.residues.map((residue) => residue.key));
  return structure.sites.filter((site) => {
    const identity = site.residue;
    const element = site.element.toUpperCase();
    return identity?.recordType === "ATOM"
      && element !== "H"
      && element !== "D"
      && residueKeys.has(proteinResidueKey(identity));
  });
}

/** All-atom positional context, with B rigidly transformed by the Cα fit. */
export function buildProteinAtomCloud(
  structureA: StructureData,
  chainA: ProteinChain,
  structureB: StructureData,
  chainB: ProteinChain,
  alignment: ProteinSequenceAlignment,
  fit: ProteinFitResult,
): ProteinAtomCloud {
  const fittedReferenceCoordinates = fit.perResidueDisplacement
    .map((pair) => pair.a.alphaCarbon)
    .filter((position): position is Vec3 => position !== undefined);
  if (fittedReferenceCoordinates.length < 3) throw new Error("Protein atom cloud requires at least three fitted Cα pairs.");
  const center = [0, 1, 2].map((axis) =>
    fittedReferenceCoordinates.reduce((sum, position) => sum + position[axis]!, 0) / fittedReferenceCoordinates.length,
  ) as unknown as Vec3;
  const mappedA = new Set(alignment.pairs.map((pair) => pair.a.key));
  const mappedB = new Set(alignment.pairs.map((pair) => pair.b.key));
  const displacementByB = new Map(fit.perResidueDisplacement.map((pair) => [pair.b.key, pair.distanceAngstrom]));
  const atomsA = heavyAtomsForChain(structureA, chainA);
  const atomsB = heavyAtomsForChain(structureB, chainB);
  const cloudA = atomsA.map((site): ProteinCloudAtom => {
    const residueKey = proteinResidueKey(site.residue!);
    return {
      id: `a:${site.id}`, source: "a", element: site.element,
      position: [site.position[0] - center[0], site.position[1] - center[1], site.position[2] - center[2]],
      residueKey, sequenceMapped: mappedA.has(residueKey),
    };
  });
  const cloudB = atomsB.map((site): ProteinCloudAtom => {
    const residueKey = proteinResidueKey(site.residue!);
    const fitted = transformBtoA(site.position, fit);
    const displacement = displacementByB.get(residueKey);
    return {
      id: `b:${site.id}`, source: "b", element: site.element,
      position: [fitted[0] - center[0], fitted[1] - center[1], fitted[2] - center[2]],
      residueKey, sequenceMapped: mappedB.has(residueKey),
      ...(displacement === undefined ? {} : { cAlphaDisplacementAngstrom: displacement }),
    };
  });
  const atoms = [...cloudA, ...cloudB];
  const minimum: [number, number, number] = [Infinity, Infinity, Infinity];
  const maximum: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const atom of atoms) for (let axis = 0; axis < 3; axis += 1) {
    minimum[axis] = Math.min(minimum[axis]!, atom.position[axis]!);
    maximum[axis] = Math.max(maximum[axis]!, atom.position[axis]!);
  }
  const displacementValues = [...displacementByB.values()];
  return {
    atoms,
    atomCountA: cloudA.length,
    atomCountB: cloudB.length,
    sequenceMappedAtomCountA: cloudA.filter((atom) => atom.sequenceMapped).length,
    sequenceMappedAtomCountB: cloudB.filter((atom) => atom.sequenceMapped).length,
    maximumDisplacementAngstrom: Math.max(0, ...displacementValues),
    spanAngstrom: atoms.length ? Math.max(1, ...maximum.map((value, axis) => value - minimum[axis]!)) : 1,
  };
}
