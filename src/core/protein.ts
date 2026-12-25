import type { AtomResidueIdentity, Mat3, PolymerResidueIdentity, StructureData, Vec3 } from "./structure";
import { StructureInputError } from "./structure";

const AMINO_ACIDS: Readonly<Record<string, string>> = {
  ALA: "A", ARG: "R", ASN: "N", ASP: "D", CYS: "C", GLN: "Q", GLU: "E",
  GLY: "G", HIS: "H", ILE: "I", LEU: "L", LYS: "K", MET: "M", PHE: "F",
  PRO: "P", SER: "S", THR: "T", TRP: "W", TYR: "Y", VAL: "V",
};

export interface ProteinResidue {
  readonly key: string;
  readonly chainId: string;
  readonly componentId: string;
  readonly oneLetterCode: string;
  readonly authSeqId?: string;
  readonly labelSeqId?: string;
  readonly insertionCode?: string;
  readonly alphaCarbon?: Vec3;
}

export interface ProteinChain {
  readonly id: string;
  readonly authAsymId?: string;
  readonly labelAsymId?: string;
  readonly sequence: string;
  readonly residues: readonly ProteinResidue[];
  readonly residuesWithoutAlphaCarbon: number;
}

export interface ProteinExtraction {
  readonly chains: readonly ProteinChain[];
  readonly excludedAtoms: number;
  readonly unrecognizedComponents: readonly string[];
}

/** Stable key shared by ATOM records and the extracted canonical residue map. */
export function proteinResidueKey(identity: AtomResidueIdentity): string {
  const componentId = identity.authCompId ?? identity.labelCompId ?? "";
  if (identity.labelAsymId && identity.labelSeqId) {
    return JSON.stringify(["mmcif", identity.labelAsymId, identity.labelSeqId, componentId.toUpperCase()]);
  }
  return JSON.stringify([
    identity.authAsymId ?? "", identity.labelAsymId ?? "", identity.authSeqId ?? "",
    identity.labelSeqId ?? "", identity.insertionCode ?? "", identity.authCompId ?? "",
    identity.labelCompId ?? "",
  ]);
}

export interface ProteinResiduePair {
  readonly aIndex: number;
  readonly bIndex: number;
  readonly a: ProteinResidue;
  readonly b: ProteinResidue;
  readonly identical: boolean;
}

export interface ProteinSequenceAlignment {
  readonly score: number;
  readonly alignedA: string;
  readonly alignedB: string;
  readonly pairs: readonly ProteinResiduePair[];
  readonly identityCount: number;
  readonly sequenceIdentity: number;
  readonly coverageA: number;
  readonly coverageB: number;
}

export interface ProteinFitResult {
  readonly rotationBtoA: Mat3;
  readonly translationBtoA: Vec3;
  readonly rmsdAngstrom: number;
  readonly coordinatePairs: number;
  readonly sequenceIdentity: number;
  readonly coverageA: number;
  readonly coverageB: number;
  readonly perResidueDisplacement: readonly {
    readonly a: ProteinResidue;
    readonly b: ProteinResidue;
    readonly distanceAngstrom: number;
  }[];
}

interface ResidueBuilder {
  key: string;
  chainId: string;
  authAsymId?: string;
  labelAsymId?: string;
  componentId: string;
  oneLetterCode: string;
  authSeqId?: string;
  labelSeqId?: string;
  insertionCode?: string;
  sourceOrder: number;
  alphaCarbon?: Vec3;
}

function sortResidueBuilders(builders: ResidueBuilder[]): ResidueBuilder[] {
  const numericIds = builders.every((residue) => {
    const value = residue.labelSeqId ?? residue.authSeqId;
    return value !== undefined && /^[+-]?\d+$/.test(value);
  });
  return builders.sort((left, right) => {
    if (!numericIds) return left.sourceOrder - right.sourceOrder;
    const leftId = Number(left.labelSeqId ?? left.authSeqId);
    const rightId = Number(right.labelSeqId ?? right.authSeqId);
    return leftId - rightId
      || (left.insertionCode ?? "").localeCompare(right.insertionCode ?? "")
      || left.sourceOrder - right.sourceOrder;
  });
}

function proteinResidueFromBuilder(residue: ResidueBuilder): ProteinResidue {
  return {
    key: residue.key,
    chainId: residue.chainId,
    componentId: residue.componentId,
    oneLetterCode: residue.oneLetterCode,
    ...(residue.authSeqId ? { authSeqId: residue.authSeqId } : {}),
    ...(residue.labelSeqId ? { labelSeqId: residue.labelSeqId } : {}),
    ...(residue.insertionCode ? { insertionCode: residue.insertionCode } : {}),
    ...(residue.alphaCarbon ? { alphaCarbon: residue.alphaCarbon } : {}),
  };
}

function chainForAlignment(
  id: string,
  builders: ResidueBuilder[],
  aliases: { authAsymId?: string; labelAsymId?: string },
): ProteinChain {
  const residues = sortResidueBuilders(builders).map(proteinResidueFromBuilder);
  return {
    id,
    ...aliases,
    sequence: residues.map((residue) => residue.oneLetterCode).join(""),
    residues,
    residuesWithoutAlphaCarbon: residues.filter((residue) => !residue.alphaCarbon).length,
  };
}

/** Extract canonical ATOM amino-acid residues; do not classify ligands by display labels. */
export function extractProteinChains(structure: StructureData): ProteinExtraction {
  const residueMap = new Map<string, ResidueBuilder>();
  const chainAliases = new Map<string, { authAsymId?: string; labelAsymId?: string }>();
  const unrecognizedComponents = new Set<string>();
  let excludedAtoms = 0;

  for (const [sourceOrder, site] of structure.sites.entries()) {
    const identity = site.residue;
    const componentId = identity?.authCompId ?? identity?.labelCompId;
    const oneLetterCode = componentId ? AMINO_ACIDS[componentId.toUpperCase()] : undefined;
    const chainId = identity?.authAsymId ?? identity?.labelAsymId;
    const sequenceId = identity?.labelSeqId ?? identity?.authSeqId;
    if (identity?.recordType !== "ATOM" || !componentId || !oneLetterCode || !chainId || !sequenceId) {
      excludedAtoms += 1;
      if (identity?.recordType === "ATOM" && componentId && !oneLetterCode) unrecognizedComponents.add(componentId);
      continue;
    }

    const residueKey = proteinResidueKey(identity);
    let residue = residueMap.get(residueKey);
    if (!residue) {
      residue = {
        key: residueKey,
        chainId,
        ...(identity.authAsymId ? { authAsymId: identity.authAsymId } : {}),
        ...(identity.labelAsymId ? { labelAsymId: identity.labelAsymId } : {}),
        componentId,
        oneLetterCode,
        ...(identity.authSeqId ? { authSeqId: identity.authSeqId } : {}),
        ...(identity.labelSeqId ? { labelSeqId: identity.labelSeqId } : {}),
        ...(identity.insertionCode ? { insertionCode: identity.insertionCode } : {}),
        sourceOrder,
      };
      residueMap.set(residueKey, residue);
      const alias = chainAliases.get(chainId) ?? {};
      if (identity.authAsymId) alias.authAsymId = identity.authAsymId;
      if (identity.labelAsymId) alias.labelAsymId = identity.labelAsymId;
      chainAliases.set(chainId, alias);
    }

    const atomName = identity.authAtomId ?? identity.labelAtomId;
    if (atomName?.trim().toUpperCase() === "CA" && site.element === "C") {
      if (residue.alphaCarbon) {
        throw new StructureInputError(`Protein residue ${chainId}:${sequenceId} has multiple Cα atoms; choose a model/conformer explicitly.`);
      }
      residue.alphaCarbon = site.position;
    }
  }

  const pdbSeqresByChain = new Map<string, PolymerResidueIdentity[]>();
  for (const declared of structure.polymerResidues ?? []) {
    if (declared.source === "pdb-seqres") {
      const chainId = declared.labelAsymId;
      const declarations = pdbSeqresByChain.get(chainId) ?? [];
      declarations.push(declared);
      pdbSeqresByChain.set(chainId, declarations);
    }
  }

  for (const [chainId, declarations] of pdbSeqresByChain) {
    const recognized = declarations.every((declared) => AMINO_ACIDS[declared.componentId.toUpperCase()]);
    if (!recognized) {
      declarations.forEach((declared) => {
        if (!AMINO_ACIDS[declared.componentId.toUpperCase()]) unrecognizedComponents.add(declared.componentId);
      });
      continue;
    }
    const declaredBuilders = declarations.map((declared, index): ResidueBuilder => ({
      key: JSON.stringify(["pdb-seqres", declared.labelAsymId, declared.labelSeqId, declared.componentId.toUpperCase()]),
      chainId,
      labelAsymId: declared.labelAsymId,
      componentId: declared.componentId,
      oneLetterCode: AMINO_ACIDS[declared.componentId.toUpperCase()]!,
      labelSeqId: declared.labelSeqId,
      sourceOrder: index - (structure.sites.length + 1),
    }));
    const observedBuilders = [...residueMap.values()].filter((residue) => residue.chainId === chainId);
    const aliases = chainAliases.get(chainId) ?? { labelAsymId: chainId };
    if (observedBuilders.length) {
      const declaredChain = chainForAlignment(chainId, declaredBuilders, aliases);
      const observedChain = chainForAlignment(chainId, observedBuilders, aliases);
      const alignment = alignProteinChains(declaredChain, observedChain);
      for (const pair of alignment.pairs) {
        const declaredBuilder = declaredBuilders[pair.aIndex];
        const observedBuilder = observedBuilders.find((candidate) => candidate.key === pair.b.key);
        if (declaredBuilder && observedBuilder?.alphaCarbon) declaredBuilder.alphaCarbon = observedBuilder.alphaCarbon;
      }
    }
    for (const observed of observedBuilders) residueMap.delete(observed.key);
    for (const declared of declaredBuilders) residueMap.set(declared.key, declared);
    chainAliases.set(chainId, aliases);
  }

  for (const [sourceOrder, declared] of (structure.polymerResidues ?? []).entries()) {
    if (declared.source === "pdb-seqres") continue;
    const oneLetterCode = AMINO_ACIDS[declared.componentId.toUpperCase()];
    if (!oneLetterCode) {
      unrecognizedComponents.add(declared.componentId);
      continue;
    }
    const chainId = declared.authAsymId ?? declared.labelAsymId;
    const residueKey = JSON.stringify(["mmcif", declared.labelAsymId, declared.labelSeqId, declared.componentId.toUpperCase()]);
    if (residueMap.has(residueKey)) continue;
    residueMap.set(residueKey, {
      key: residueKey, chainId,
      ...(declared.authAsymId ? { authAsymId: declared.authAsymId } : {}),
      labelAsymId: declared.labelAsymId,
      componentId: declared.componentId,
      oneLetterCode,
      ...(declared.authSeqId ? { authSeqId: declared.authSeqId } : {}),
      labelSeqId: declared.labelSeqId,
      ...(declared.insertionCode ? { insertionCode: declared.insertionCode } : {}),
      sourceOrder: sourceOrder - (structure.sites.length + 1),
    });
    const alias = chainAliases.get(chainId) ?? {};
    if (declared.authAsymId) alias.authAsymId = declared.authAsymId;
    alias.labelAsymId = declared.labelAsymId;
    chainAliases.set(chainId, alias);
  }

  const chainMap = new Map<string, ResidueBuilder[]>();
  for (const residue of residueMap.values()) {
    const residues = chainMap.get(residue.chainId) ?? [];
    residues.push(residue);
    chainMap.set(residue.chainId, residues);
  }
  const chains = [...chainMap.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([id, builders]) => {
    sortResidueBuilders(builders);
    for (let index = 1; index < builders.length; index += 1) {
      const previous = builders[index - 1]!;
      const current = builders[index]!;
      const previousSequence = previous.labelSeqId ?? previous.authSeqId;
      const currentSequence = current.labelSeqId ?? current.authSeqId;
      if (previousSequence === currentSequence && previous.insertionCode === current.insertionCode) {
        throw new StructureInputError(`Protein chain ${id} has ambiguous residues at sequence position ${currentSequence}.`);
      }
    }
    const aliases = chainAliases.get(id) ?? {};
    const residues: ProteinResidue[] = builders.map(proteinResidueFromBuilder);
    return {
      id,
      ...aliases,
      sequence: residues.map((residue) => residue.oneLetterCode).join(""),
      residues,
      residuesWithoutAlphaCarbon: residues.filter((residue) => !residue.alphaCarbon).length,
    } satisfies ProteinChain;
  });

  return { chains, excludedAtoms, unrecognizedComponents: [...unrecognizedComponents].sort() };
}

const BLOSUM62_ORDER = "ARNDCQEGHILKMFPSTWYV";
// BLOSUM62 scores; source: NCBI BLAST matrices/BLOSUM62, based on Henikoff & Henikoff (1992).
const BLOSUM62_ROWS = [
  "4 -1 -2 -2 0 -1 -1 0 -2 -1 -1 -1 -1 -2 -1 1 0 -3 -2 0",
  "-1 5 0 -2 -3 1 0 -2 0 -3 -2 2 -1 -3 -2 -1 -1 -3 -2 -3",
  "-2 0 6 1 -3 0 0 0 1 -3 -3 0 -2 -3 -2 1 0 -4 -2 -3",
  "-2 -2 1 6 -3 0 2 -1 -1 -3 -4 -1 -3 -3 -1 0 -1 -4 -3 -3",
  "0 -3 -3 -3 9 -3 -4 -3 -3 -1 -1 -3 -1 -2 -3 -1 -1 -2 -2 -1",
  "-1 1 0 0 -3 5 2 -2 0 -3 -2 1 0 -3 -1 0 -1 -2 -1 -2",
  "-1 0 0 2 -4 2 5 -2 0 -3 -3 1 -2 -3 -1 0 -1 -3 -2 -2",
  "0 -2 0 -1 -3 -2 -2 6 -2 -4 -4 -2 -3 -3 -2 0 -2 -2 -3 -3",
  "-2 0 1 -1 -3 0 0 -2 8 -3 -3 -1 -2 -1 -2 -1 -2 -2 2 -3",
  "-1 -3 -3 -3 -1 -3 -3 -4 -3 4 2 -3 1 0 -3 -2 -1 -3 -1 3",
  "-1 -2 -3 -4 -1 -2 -3 -4 -3 2 4 -2 2 0 -3 -2 -1 -2 -1 1",
  "-1 2 0 -1 -3 1 1 -2 -1 -3 -2 5 -1 -3 -1 0 -1 -3 -2 -2",
  "-1 -1 -2 -3 -1 0 -2 -3 -2 1 2 -1 5 0 -2 -1 -1 -1 -1 1",
  "-2 -3 -3 -3 -2 -3 -3 -3 -1 0 0 -3 0 6 -4 -2 -2 1 3 -1",
  "-1 -2 -2 -1 -3 -1 -1 -2 -2 -3 -3 -1 -2 -4 7 -1 -1 -4 -3 -2",
  "1 -1 1 0 -1 0 0 0 -1 -2 -2 0 -1 -2 -1 4 1 -3 -2 -2",
  "0 -1 0 -1 -1 -1 -1 -2 -2 -1 -1 -1 -1 -2 -1 1 5 -2 -2 0",
  "-3 -3 -4 -4 -2 -2 -3 -2 -2 -3 -2 -3 -1 1 -4 -3 -2 11 2 -3",
  "-2 -2 -2 -3 -2 -1 -2 -3 2 -1 -1 -2 -1 3 -3 -2 -2 2 7 -1",
  "0 -3 -3 -3 -1 -2 -2 -3 -3 3 1 -2 1 -1 -2 -2 0 -3 -1 4",
].map((row) => Int8Array.from(row.split(" ").map(Number)));
const BLOSUM62_INDEX = new Map([...BLOSUM62_ORDER].map((residue, index) => [residue, index]));
const ALIGN_GAP_OPEN = -10;
const ALIGN_GAP_EXTEND = -0.5;
const MAX_ALIGNMENT_CELLS = 4_000_000;

/** Global BLOSUM62 affine-gap alignment; ambiguous optimal mappings fail closed. */
export function alignProteinChains(chainA: ProteinChain, chainB: ProteinChain): ProteinSequenceAlignment {
  const rows = chainA.sequence.length + 1;
  const columns = chainB.sequence.length + 1;
  const cells = rows * columns;
  if (!chainA.sequence || !chainB.sequence) throw new StructureInputError("Protein sequence alignment requires two non-empty chains.");
  if (cells > MAX_ALIGNMENT_CELLS) {
    throw new StructureInputError(`Protein sequence alignment exceeds the ${MAX_ALIGNMENT_CELLS.toLocaleString()}-cell safety limit.`);
  }
  // Scores roll by row; traceback and capped path counts remain per state.
  const traces = [new Uint8Array(cells), new Uint8Array(cells), new Uint8Array(cells)];
  const paths = [new Uint8Array(cells), new Uint8Array(cells), new Uint8Array(cells)];
  let previous = [new Float64Array(columns), new Float64Array(columns), new Float64Array(columns)];
  let current = [new Float64Array(columns), new Float64Array(columns), new Float64Array(columns)];
  for (const state of [...previous, ...current]) state.fill(Number.NEGATIVE_INFINITY);
  previous[0]![0] = 0;
  const at = (row: number, column: number) => row * columns + column;
  // State IDs: 0 = paired residues, 1 = gap in B, 2 = gap in A.
  paths[0]![0] = 1;
  for (let column = 1; column < columns; column += 1) {
    const index = at(0, column);
    previous[2]![column] = ALIGN_GAP_OPEN + (column - 1) * ALIGN_GAP_EXTEND;
    traces[2]![index] = column === 1 ? 1 : 3;
    paths[2]![index] = 1;
  }

  for (let row = 1; row < rows; row += 1) {
    const firstIndex = at(row, 0);
    current[1]![0] = ALIGN_GAP_OPEN + (row - 1) * ALIGN_GAP_EXTEND;
    traces[1]![firstIndex] = row === 1 ? 1 : 2;
    paths[1]![firstIndex] = 1;
    for (let column = 1; column < columns; column += 1) {
      const index = at(row, column);
      const diagonal = at(row - 1, column - 1);
      const above = at(row - 1, column);
      const left = at(row, column - 1);
      const choose = (state: number, candidates: readonly { score: number; predecessor: number; count: number }[]) => {
        const best = Math.max(...candidates.map((candidate) => candidate.score));
        const winners = candidates.filter((candidate) => candidate.score === best);
        traces[state]![index] = winners[0]!.predecessor + 1;
        paths[state]![index] = Math.min(2, winners.reduce((sum, candidate) => sum + candidate.count, 0));
        return best;
      };
      const aCode = BLOSUM62_INDEX.get(chainA.sequence[row - 1]!);
      const bCode = BLOSUM62_INDEX.get(chainB.sequence[column - 1]!);
      if (aCode === undefined || bCode === undefined) throw new StructureInputError("BLOSUM62 alignment requires canonical amino-acid sequences.");
      const substitution = BLOSUM62_ROWS[aCode]![bCode]!;
      current[0]![column] = choose(0, [0, 1, 2].map((state) => ({
        score: previous[state]![column - 1]! + substitution,
        predecessor: state,
        count: paths[state]![diagonal]!,
      })));
      current[1]![column] = choose(1, [
        { score: previous[0]![column]! + ALIGN_GAP_OPEN, predecessor: 0, count: paths[0]![above]! },
        { score: previous[1]![column]! + ALIGN_GAP_EXTEND, predecessor: 1, count: paths[1]![above]! },
      ]);
      current[2]![column] = choose(2, [
        { score: current[0]![column - 1]! + ALIGN_GAP_OPEN, predecessor: 0, count: paths[0]![left]! },
        { score: current[2]![column - 1]! + ALIGN_GAP_EXTEND, predecessor: 2, count: paths[2]![left]! },
      ]);
    }
    [previous, current] = [current, previous];
  }

  const last = at(rows - 1, columns - 1);
  const finalScores = previous.map((state) => state[columns - 1]!);
  const finalScore = Math.max(...finalScores);
  const finalStates = finalScores.flatMap((score, state) => score === finalScore ? [state] : []);
  const finalPaths = finalStates.reduce((sum, state) => sum + paths[state]![last]!, 0);
  if (finalPaths > 1) {
    throw new StructureInputError("Protein chain alignment has multiple equally optimal residue mappings; choose or refine the mapping explicitly.");
  }
  let row = rows - 1;
  let column = columns - 1;
  let state = finalStates[0]!;
  const alignedA: string[] = [];
  const alignedB: string[] = [];
  const pairs: ProteinResiduePair[] = [];
  let identityCount = 0;
  while (row > 0 || column > 0) {
    const predecessor = traces[state]![at(row, column)]! - 1;
    if (state === 0 && row > 0 && column > 0) {
      const aIndex = row - 1;
      const bIndex = column - 1;
      const a = chainA.residues[aIndex]!;
      const b = chainB.residues[bIndex]!;
      const identical = a.oneLetterCode === b.oneLetterCode;
      alignedA.push(a.oneLetterCode);
      alignedB.push(b.oneLetterCode);
      if (identical) identityCount += 1;
      pairs.push({ aIndex, bIndex, a, b, identical });
      row -= 1;
      column -= 1;
      state = predecessor;
    } else if (state === 1 && row > 0) {
      alignedA.push(chainA.sequence[row - 1]!);
      alignedB.push("-");
      row -= 1;
      state = predecessor;
    } else if (state === 2 && column > 0) {
      alignedA.push("-");
      alignedB.push(chainB.sequence[column - 1]!);
      column -= 1;
      state = predecessor;
    } else {
      throw new StructureInputError("Protein sequence alignment traceback is inconsistent.");
    }
  }
  pairs.reverse();
  return {
    score: finalScore,
    alignedA: alignedA.reverse().join(""),
    alignedB: alignedB.reverse().join(""),
    pairs,
    identityCount,
    sequenceIdentity: pairs.length ? identityCount / pairs.length : 0,
    coverageA: pairs.length / chainA.residues.length,
    coverageB: pairs.length / chainB.residues.length,
  };
}

function largestEigenvector4(matrix: number[][]): readonly [number, number, number, number] {
  const values: number[][] = matrix.map((row) => [...row]);
  const vectors: number[][] = Array.from({ length: 4 }, (_, row) =>
    Array.from({ length: 4 }, (_, column) => row === column ? 1 : 0),
  );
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
  if (!converged) throw new StructureInputError("Protein rigid-fit eigensolver did not converge.");
  const largestIndex = values.reduce((best, row, index, all) => row[index]! > all[best]![best]! ? index : best, 0);
  const vector = vectors.map((row) => row[largestIndex]!) as [number, number, number, number];
  const norm = Math.hypot(...vector);
  if (!Number.isFinite(norm) || norm === 0) throw new StructureInputError("Protein rigid-fit rotation is invalid.");
  return vector.map((value) => value / norm) as unknown as readonly [number, number, number, number];
}

function applyRotation(rotation: Mat3, position: Vec3): Vec3 {
  return rotation.map((row) => row.reduce((sum, coefficient, axis) => sum + coefficient * position[axis]!, 0)) as unknown as Vec3;
}

/** Fits chain B onto chain A using only mapped Cα pairs and a proper rigid rotation. */
export function fitAlignedProteinChains(
  chainA: ProteinChain,
  chainB: ProteinChain,
  alignment: ProteinSequenceAlignment,
): ProteinFitResult {
  const mapped = alignment.pairs.filter((pair) => pair.a.alphaCarbon && pair.b.alphaCarbon);
  if (mapped.length < 3) throw new StructureInputError("Protein structural fitting requires at least three mapped Cα coordinate pairs.");
  const source = mapped.map((pair) => pair.b.alphaCarbon!);
  const target = mapped.map((pair) => pair.a.alphaCarbon!);
  const centroid = (positions: readonly Vec3[]): Vec3 => positions[0]!.map((_, axis) =>
    positions.reduce((sum, position) => sum + position[axis]!, 0) / positions.length,
  ) as unknown as Vec3;
  const centerSource = centroid(source);
  const centerTarget = centroid(target);
  const centeredSource = source.map((position) => position.map((value, axis) => value - centerSource[axis]!) as unknown as Vec3);
  const centeredTarget = target.map((position) => position.map((value, axis) => value - centerTarget[axis]!) as unknown as Vec3);
  const sourceScale = Math.max(...centeredSource.map((position) => Math.hypot(...position)));
  const targetScale = Math.max(...centeredTarget.map((position) => Math.hypot(...position)));
  const hasNonCollinearTriplet = (positions: readonly Vec3[], scale: number) => {
    const origin = positions[0]!;
    const firstVector = positions.slice(1).find((position) => Math.hypot(...position) > scale * 1e-10);
    if (!firstVector) return false;
    const u: Vec3 = [firstVector[0] - origin[0], firstVector[1] - origin[1], firstVector[2] - origin[2]];
    return positions.slice(1).some((position) => {
      const v: Vec3 = [position[0] - origin[0], position[1] - origin[1], position[2] - origin[2]];
      const cross: Vec3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      return Math.hypot(...cross) > scale * scale * 1e-10;
    });
  };
  if (!(sourceScale > 0) || !(targetScale > 0)
    || !hasNonCollinearTriplet(centeredSource, sourceScale)
    || !hasNonCollinearTriplet(centeredTarget, targetScale)) {
    throw new StructureInputError("Protein rigid fitting requires non-collinear Cα coordinates in both chains.");
  }

  const covariance = Array.from({ length: 3 }, () => [0, 0, 0]);
  for (let index = 0; index < mapped.length; index += 1) {
    const from = centeredSource[index]!;
    const to = centeredTarget[index]!;
    for (let row = 0; row < 3; row += 1) {
      for (let column = 0; column < 3; column += 1) {
        covariance[row]![column] = covariance[row]![column]! + from[row]! * to[column]!;
      }
    }
  }
  const [w, x, y, z] = largestEigenvector4([
    [covariance[0]![0]! + covariance[1]![1]! + covariance[2]![2]!, covariance[1]![2]! - covariance[2]![1]!, covariance[2]![0]! - covariance[0]![2]!, covariance[0]![1]! - covariance[1]![0]!],
    [covariance[1]![2]! - covariance[2]![1]!, covariance[0]![0]! - covariance[1]![1]! - covariance[2]![2]!, covariance[0]![1]! + covariance[1]![0]!, covariance[2]![0]! + covariance[0]![2]!],
    [covariance[2]![0]! - covariance[0]![2]!, covariance[0]![1]! + covariance[1]![0]!, -covariance[0]![0]! + covariance[1]![1]! - covariance[2]![2]!, covariance[1]![2]! + covariance[2]![1]!],
    [covariance[0]![1]! - covariance[1]![0]!, covariance[2]![0]! + covariance[0]![2]!, covariance[1]![2]! + covariance[2]![1]!, -covariance[0]![0]! - covariance[1]![1]! + covariance[2]![2]!],
  ]);
  const rotation: Mat3 = [
    [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
  ];
  const rotatedCentroid = applyRotation(rotation, centerSource);
  const translation: Vec3 = [
    centerTarget[0] - rotatedCentroid[0],
    centerTarget[1] - rotatedCentroid[1],
    centerTarget[2] - rotatedCentroid[2],
  ];
  const perResidueDisplacement = mapped.map((pair) => {
    const alignedB = applyRotation(rotation, pair.b.alphaCarbon!).map((value, axis) => value + translation[axis]!) as unknown as Vec3;
    return {
      a: pair.a,
      b: pair.b,
      distanceAngstrom: Math.hypot(...alignedB.map((value, axis) => value - pair.a.alphaCarbon![axis]!)),
    };
  });
  const rmsdAngstrom = Math.sqrt(perResidueDisplacement.reduce((sum, residue) => sum + residue.distanceAngstrom ** 2, 0) / mapped.length);
  if (!Number.isFinite(rmsdAngstrom) || !rotation.flat().every(Number.isFinite) || !translation.every(Number.isFinite)) {
    throw new StructureInputError("Protein rigid-fit result is not finite.");
  }
  return {
    rotationBtoA: rotation,
    translationBtoA: translation,
    rmsdAngstrom,
    coordinatePairs: mapped.length,
    sequenceIdentity: alignment.sequenceIdentity,
    coverageA: mapped.length / chainA.residues.length,
    coverageB: mapped.length / chainB.residues.length,
    perResidueDisplacement,
  };
}
