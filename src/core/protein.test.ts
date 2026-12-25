import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { parseCif } from "./cif";
import { parsePdb } from "./pdb";
import type { AtomicSite, StructureData } from "./structure";
import { alignProteinChains, extractProteinChains, fitAlignedProteinChains } from "./protein";

function site(
  id: string,
  component: string,
  sequence: string,
  atom: string,
  position: readonly [number, number, number],
  options: { recordType?: "ATOM" | "HETATM"; insertionCode?: string; chain?: string; labelSequence?: string; element?: string } = {},
): AtomicSite {
  const recordType = options.recordType ?? "ATOM";
  const chain = options.chain ?? "A";
  return {
    id,
    label: `${chain}:${component}${sequence}:${atom}`,
    element: options.element ?? (atom === "CA" ? "C" : "N"),
    position,
    residue: {
      recordType,
      authAtomId: atom,
      labelAtomId: atom,
      authCompId: component,
      labelCompId: component,
      authAsymId: chain,
      labelAsymId: chain === "A" ? "X" : chain,
      authSeqId: sequence,
      labelSeqId: options.labelSequence ?? sequence,
      ...(options.insertionCode ? { insertionCode: options.insertionCode } : {}),
    },
  };
}

function structure(sites: readonly AtomicSite[]): StructureData {
  return {
    name: "protein test", filename: "protein.cif", format: "cif", sourceText: "",
    sites, pbc: [false, false, false], warnings: [], metadata: {},
  };
}

describe("protein residue extraction", () => {
  it("groups canonical amino acids, orders by label sequence, and excludes ligands and waters", () => {
    const parsed = extractProteinChains(structure([
      site("g-ca", "GLY", "2", "CA", [2, 0, 0], { labelSequence: "2" }),
      site("g-n", "GLY", "2", "N", [2, 1, 0]),
      site("a-ca", "ALA", "1", "CA", [1, 0, 0], { labelSequence: "1" }),
      site("heme", "HEM", "3", "FE", [3, 0, 0], { recordType: "HETATM", element: "Fe" }),
      site("water", "HOH", "4", "O", [4, 0, 0], { recordType: "HETATM", element: "O" }),
    ]));
    expect(parsed.chains).toHaveLength(1);
    expect(parsed.chains[0]?.sequence).toBe("AG");
    expect(parsed.chains[0]?.authAsymId).toBe("A");
    expect(parsed.chains[0]?.labelAsymId).toBe("X");
    expect(parsed.chains[0]?.residues.map((residue) => residue.alphaCarbon)).toEqual([[1, 0, 0], [2, 0, 0]]);
    expect(parsed.excludedAtoms).toBe(2);
    expect(parsed.unrecognizedComponents).toEqual([]);
  });

  it("keeps sequence residues without C-alpha coordinates explicit", () => {
    const parsed = extractProteinChains(structure([site("n", "ASN", "1", "N", [0, 0, 0])]));
    expect(parsed.chains[0]?.sequence).toBe("N");
    expect(parsed.chains[0]?.residuesWithoutAlphaCarbon).toBe(1);
    expect(parsed.chains[0]?.residues[0]?.alphaCarbon).toBeUndefined();
  });

  it("merges declared mmCIF polymer residues with observed coordinates", () => {
    const parsed = extractProteinChains({
      ...structure([
        site("a1", "ALA", "1", "CA", [0, 0, 0], { labelSequence: "1" }),
        site("a3", "GLY", "3", "CA", [2, 0, 0], { labelSequence: "3" }),
      ]),
      polymerResidues: [
        { labelAsymId: "X", labelSeqId: "1", componentId: "ALA", authAsymId: "A", authSeqId: "1" },
        { labelAsymId: "X", labelSeqId: "2", componentId: "SER", authAsymId: "A", authSeqId: "2" },
        { labelAsymId: "X", labelSeqId: "3", componentId: "GLY", authAsymId: "A", authSeqId: "3" },
      ],
    });
    expect(parsed.chains[0]?.sequence).toBe("ASG");
    expect(parsed.chains[0]?.residues.map((residue) => residue.alphaCarbon)).toEqual([[0, 0, 0], undefined, [2, 0, 0]]);
    expect(parsed.chains[0]?.residuesWithoutAlphaCarbon).toBe(1);
  });

  it("maps observed PDB coordinates onto the declared SEQRES positions", () => {
    const pdb = [
      "HEADER    SEQRES PROTEIN TEST",
      "SEQRES   1 A    4  ALA GLY SER THR",
      "ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00 20.00           C  ",
      "ATOM      2  CA  SER A   3       2.000   0.000   0.000  1.00 20.00           C  ",
      "ATOM      3  CA  THR A   4       3.000   0.000   0.000  1.00 20.00           C  ",
      "END",
      "",
    ].join("\n");
    const chain = extractProteinChains(parsePdb(pdb, "seqres.pdb")).chains[0]!;
    expect(chain.sequence).toBe("AGST");
    expect(chain.residues.map((residue) => residue.alphaCarbon)).toEqual([
      [0, 0, 0], undefined, [2, 0, 0], [3, 0, 0],
    ]);
    expect(chain.residuesWithoutAlphaCarbon).toBe(1);
  });

  it("retains unresolved 3WTG alpha-chain polymer residues for alignment and coverage", () => {
    const structure = parseCif(readFileSync("fixtures/3WTG.cif", "utf8"), "3WTG.cif");
    const chain = extractProteinChains(structure).chains.find((candidate) => candidate.id === "A");
    expect(chain?.residues).toHaveLength(142);
    expect(chain?.residuesWithoutAlphaCarbon).toBe(4);
    expect(chain?.residues.filter((residue) => residue.alphaCarbon)).toHaveLength(138);
    expect(chain?.residues.slice(-3).map((residue) => residue.labelSeqId)).toEqual(["140", "141", "142"]);
  });

  it("reports noncanonical ATOM components without treating them as standard amino acids", () => {
    const parsed = extractProteinChains(structure([site("mse", "MSE", "1", "CA", [0, 0, 0])]));
    expect(parsed.chains).toEqual([]);
    expect(parsed.excludedAtoms).toBe(1);
    expect(parsed.unrecognizedComponents).toEqual(["MSE"]);
  });

  it("fails closed for duplicate C-alpha atoms and ambiguous residue positions", () => {
    expect(() => extractProteinChains(structure([
      site("ca1", "ALA", "1", "CA", [0, 0, 0]), site("ca2", "ALA", "1", "CA", [1, 0, 0]),
    ]))).toThrow(/multiple Cα atoms/i);
    expect(() => extractProteinChains(structure([
      site("ca1", "ALA", "1", "CA", [0, 0, 0]), site("ca2", "GLY", "1", "CA", [1, 0, 0]),
    ]))).toThrow(/ambiguous residues/i);
  });

  it("aligns explicit chain sequences with insertions and reports residue correspondence", () => {
    const chainA = extractProteinChains(structure([
      site("a1", "ALA", "1", "CA", [0, 0, 0]),
      site("a2", "GLY", "2", "CA", [1, 0, 0]),
      site("a3", "SER", "3", "CA", [2, 0, 0]),
      site("a4", "THR", "4", "CA", [3, 0, 0]),
    ])).chains[0]!;
    const chainB = extractProteinChains(structure([
      site("b1", "ALA", "1", "CA", [0, 1, 0], { chain: "B" }),
      site("b2", "SER", "2", "CA", [2, 1, 0], { chain: "B" }),
      site("b3", "THR", "3", "CA", [3, 1, 0], { chain: "B" }),
    ])).chains[0]!;
    const result = alignProteinChains(chainA, chainB);
    expect(result.alignedA).toBe("AGST");
    expect(result.alignedB).toBe("A-ST");
    expect(result.pairs.map(({ aIndex, bIndex }) => [aIndex, bIndex])).toEqual([[0, 0], [2, 1], [3, 2]]);
    expect(result.identityCount).toBe(3);
    expect(result.sequenceIdentity).toBe(1);
    expect(result.coverageA).toBeCloseTo(0.75);
    expect(result.coverageB).toBe(1);
  });

  it("rejects equally optimal sequence mappings instead of choosing arbitrarily", () => {
    const chainA = extractProteinChains(structure([
      site("a1", "ALA", "1", "CA", [0, 0, 0]), site("a2", "ALA", "2", "CA", [1, 0, 0]),
    ])).chains[0]!;
    const chainB = extractProteinChains(structure([site("b1", "ALA", "1", "CA", [0, 0, 0], { chain: "B" })])).chains[0]!;
    expect(() => alignProteinChains(chainA, chainB)).toThrow(/multiple equally optimal residue mappings/i);
  });

  it("superposes mapped C-alpha atoms after a rigid rotation and translation", () => {
    const base = [[0, 0, 0], [2, 0, 0], [0, 3, 0], [0, 0, 4]] as const;
    const transformed = base.map(([x, y, z]) => [-y + 7, x - 4, z + 2] as const);
    const residues = ["ALA", "GLY", "SER", "THR"];
    const chainA = extractProteinChains(structure(base.map((position, index) =>
      site(`a${index}`, residues[index]!, String(index + 1), "CA", position),
    ))).chains[0]!;
    const chainB = extractProteinChains(structure(transformed.map((position, index) =>
      site(`b${index}`, residues[index]!, String(index + 1), "CA", position, { chain: "B" }),
    ))).chains[0]!;
    const alignment = alignProteinChains(chainA, chainB);
    const fit = fitAlignedProteinChains(chainA, chainB, alignment);
    expect(fit.coordinatePairs).toBe(4);
    expect(fit.rmsdAngstrom).toBeLessThan(1e-10);
    expect(fit.perResidueDisplacement.every((residue) => residue.distanceAngstrom < 1e-10)).toBe(true);
    const determinant = (m: readonly (readonly number[])[]) =>
      m[0]![0]! * (m[1]![1]! * m[2]![2]! - m[1]![2]! * m[2]![1]!)
      - m[0]![1]! * (m[1]![0]! * m[2]![2]! - m[1]![2]! * m[2]![0]!)
      + m[0]![2]! * (m[1]![0]! * m[2]![1]! - m[1]![1]! * m[2]![0]!);
    expect(determinant(fit.rotationBtoA)).toBeCloseTo(1, 12);
  });

  it("reports coordinate coverage separately when an aligned residue lacks C-alpha", () => {
    const positions = [[0, 0, 0], [2, 0, 0], [0, 3, 0], [0, 0, 4]] as const;
    const residues = ["ALA", "GLY", "SER", "THR"];
    const makeChain = (chain: string, omitAlphaAt: number | undefined) => {
      const atoms = positions.flatMap((position, index) => [
        ...(index === omitAlphaAt ? [] : [site(`${chain}-ca${index}`, residues[index]!, String(index + 1), "CA", position, { chain })]),
        ...(index === omitAlphaAt ? [site(`${chain}-n${index}`, residues[index]!, String(index + 1), "N", [position[0], position[1] + 1, position[2]], { chain })] : []),
      ]);
      return extractProteinChains(structure(atoms)).chains[0]!;
    };
    const chainA = makeChain("A", 1);
    const chainB = makeChain("B", undefined);
    const alignment = alignProteinChains(chainA, chainB);
    const fit = fitAlignedProteinChains(chainA, chainB, alignment);

    expect(alignment.pairs).toHaveLength(4);
    expect(alignment.sequenceIdentity).toBe(1);
    expect(chainA.residuesWithoutAlphaCarbon).toBe(1);
    expect(fit.coordinatePairs).toBe(3);
    expect(fit.coverageA).toBe(0.75);
    expect(fit.coverageB).toBe(0.75);
    expect(fit.perResidueDisplacement.map(({ a, b }) => [a.labelSeqId, b.labelSeqId])).toEqual([
      ["1", "1"], ["3", "3"], ["4", "4"],
    ]);
  });

  it("rejects collinear coordinates for structural fitting", () => {
    const line = [[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0]] as const;
    const makeChain = (prefix: string, chain: string) => extractProteinChains(structure(line.map((position, index) =>
      site(`${prefix}${index}`, ["ALA", "GLY", "SER", "THR"][index]!, String(index + 1), "CA", position, { chain }),
    ))).chains[0]!;
    const chainA = makeChain("a", "A");
    const chainB = makeChain("b", "B");
    expect(() => fitAlignedProteinChains(chainA, chainB, alignProteinChains(chainA, chainB))).toThrow(/non-collinear Cα/i);
  });
});
