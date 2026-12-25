import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseCif } from "./cif";
import { alignProteinChains, extractProteinChains, fitAlignedProteinChains } from "./protein";
import { buildProteinAtomCloud } from "./proteinAtoms";

function cifWithMissingCarbon(name: string, missingLastCa: boolean): string {
  const coordinates = [[5, 5, 5], [8, 5, 5], [5, 8, 5], [5, 5, 8]] as const;
  const atoms = coordinates.flatMap(([x, y, z], index) => {
    if (missingLastCa && index === 3) return [`ATOM 4 N N ALA A 4 ${x} ${y} ${z}`];
    return [`ATOM ${index + 1} C CA ALA A ${index + 1} ${x} ${y} ${z}`];
  });
  return [
    `data_${name}`, "_cell.length_a 40", "_cell.length_b 40", "_cell.length_c 40",
    "_cell.angle_alpha 90", "_cell.angle_beta 90", "_cell.angle_gamma 90", "loop_",
    "_atom_site.group_PDB", "_atom_site.id", "_atom_site.type_symbol", "_atom_site.label_atom_id",
    "_atom_site.label_comp_id", "_atom_site.label_asym_id", "_atom_site.label_seq_id",
    "_atom_site.Cartn_x", "_atom_site.Cartn_y", "_atom_site.Cartn_z", ...atoms,
  ].join("\n");
}

describe("protein all-atom comparison cloud", () => {
  it("selects heavy polymer atoms, excludes HETATM ligands, and fits B into the Cα reference frame", () => {
    const structureA = parseCif(readFileSync("fixtures/1HHO.cif", "utf8"), "1HHO.cif");
    const structureB = parseCif(readFileSync("fixtures/3WTG.cif", "utf8"), "3WTG.cif");
    const chainA = extractProteinChains(structureA).chains.find((chain) => chain.id === "B")!;
    const chainB = extractProteinChains(structureB).chains.find((chain) => chain.id === "B")!;
    const alignment = alignProteinChains(chainA, chainB);
    const fit = fitAlignedProteinChains(chainA, chainB, alignment);

    const cloud = buildProteinAtomCloud(structureA, chainA, structureB, chainB, alignment, fit);

    expect(cloud.atomCountA).toBeGreaterThan(500);
    expect(cloud.atomCountB).toBeGreaterThan(500);
    expect(cloud.sequenceMappedAtomCountA).toBe(cloud.atomCountA);
    expect(cloud.sequenceMappedAtomCountB).toBe(cloud.atomCountB);
    expect(cloud.atoms.every((atom) => atom.element !== "H" && atom.element !== "D")).toBe(true);
    expect(cloud.atoms.every((atom) => atom.position.every(Number.isFinite))).toBe(true);
    expect(cloud.atoms.filter((atom) => atom.source === "a")).toHaveLength(cloud.atomCountA);
    expect(cloud.atoms.filter((atom) => atom.source === "b")).toHaveLength(cloud.atomCountB);
    expect(cloud.maximumDisplacementAngstrom).toBeCloseTo(Math.max(...fit.perResidueDisplacement.map((pair) => pair.distanceAngstrom)), 12);
    expect(cloud.spanAngstrom).toBeGreaterThan(20);
  });

  it("keeps atoms from mapped residues without Cα visible but outside Cα-fit coloring", () => {
    const structureA = parseCif(cifWithMissingCarbon("complete", false));
    const structureB = parseCif(cifWithMissingCarbon("missing", true));
    const chainA = extractProteinChains(structureA).chains[0]!;
    const chainB = extractProteinChains(structureB).chains[0]!;
    const alignment = alignProteinChains(chainA, chainB);
    const fit = fitAlignedProteinChains(chainA, chainB, alignment);

    const cloud = buildProteinAtomCloud(structureA, chainA, structureB, chainB, alignment, fit);
    const mappedWithoutFit = cloud.atoms.filter((atom) => atom.source === "b" && atom.sequenceMapped && atom.cAlphaDisplacementAngstrom === undefined);

    expect(mappedWithoutFit.length).toBeGreaterThan(0);
    expect(cloud.atoms.some((atom) => atom.source === "b" && atom.sequenceMapped && atom.cAlphaDisplacementAngstrom !== undefined)).toBe(true);
  });
});
