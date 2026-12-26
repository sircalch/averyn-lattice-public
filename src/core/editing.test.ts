import { describe, expect, it } from "vitest";
import { parseCif } from "./cif";
import { parsePdb } from "./pdb";
import { addAtom, applyEngineRelaxedGeometry, applyStructureOperation, changeAtomElement, duplicateSites, makeSlab, makeSupercell, makeSupercellFromMatrix, removeAtom, rotateSites, setAtomBondOrder, setAtomConnection, setSiteCartesianPosition, setSiteFormalCharge, setSiteFractionalPosition, translateSites } from "./editing";
import { cellFromParameters, fractionalToCartesian } from "./structure";
import { parseMolfile } from "./mol";
import { readFileSync } from "node:fs";
import { parsePoscar } from "./poscar";
import { parseXyz } from "./xyz";
import type { Mat3, StructureData, Vec3 } from "./structure";

const cif = readFileSync("fixtures/cod-9008678.cif", "utf8");
const pdb = readFileSync("fixtures/pdb-water.pdb", "utf8");
const haliteExtxyz = readFileSync("fixtures/halite.extxyz", "utf8");
const periodicPairPoscar = readFileSync("fixtures/periodic-pair.POSCAR", "utf8");
const fccCuGeometryReference = JSON.parse(readFileSync("fixtures/ase-fcc-cu-geometry-reference.json", "utf8")) as {
  readonly schema: string;
  readonly aseVersion: string;
  readonly source: {
    readonly latticeParameterAngstrom: number;
    readonly conventionalFractionalPositions: readonly Vec3[];
  };
  readonly matrixSupercell: {
    readonly matrix: Mat3;
    readonly siteCount: number;
    readonly cellAngstrom: readonly Vec3[];
    readonly volumeAngstrom3: number;
    readonly positionsAngstrom: readonly Vec3[];
  };
  readonly slab100: {
    readonly miller: Vec3;
    readonly aseEquivalentLayers: number;
    readonly vacuumPerSideAngstrom: number;
    readonly siteCount: number;
    readonly surfaceAreaAngstrom2: number;
    readonly occupiedThicknessAngstrom: number;
    readonly normalCellHeightAngstrom: number;
    readonly totalVacuumAngstrom: number;
  };
  readonly slab111: {
    readonly miller: Vec3;
    readonly aseEquivalentLayers: number;
    readonly vacuumPerSideAngstrom: number;
    readonly siteCount: number;
    readonly surfaceAreaAngstrom2: number;
    readonly occupiedThicknessAngstrom: number;
    readonly normalCellHeightAngstrom: number;
    readonly totalVacuumAngstrom: number;
    readonly scaledPositions: readonly Vec3[];
  };
};

function syntheticFccCopper(): StructureData {
  const latticeParameter = fccCuGeometryReference.source.latticeParameterAngstrom;
  const cell = cellFromParameters([latticeParameter, latticeParameter, latticeParameter], [90, 90, 90]);
  const fractions = fccCuGeometryReference.source.conventionalFractionalPositions;
  return {
    name: "Synthetic conventional fcc Cu geometry",
    filename: "synthetic-fcc-cu.extxyz",
    format: "extxyz",
    sourceText: "Synthetic geometry matching the versioned ASE oracle fixture; not a curated structure or property reference.",
    sites: fractions.map((fractional, index) => ({
      id: `Cu${index + 1}`,
      label: `Cu${index + 1}`,
      element: "Cu",
      fractional,
      position: fractionalToCartesian(fractional, cell),
    })),
    cell,
    pbc: [true, true, true],
    warnings: [],
    metadata: {},
  };
}

describe("explicit structure edits", () => {
  it("authors and removes untyped connections with undo/redo provenance", () => {
    const original = parseCif(cif);
    const [a, b] = original.sites;
    const connected = setAtomConnection(original, a!.id, b!.id, true);
    expect(connected.connections).toEqual([{ atomA: [a!.id, b!.id].sort()[0]!, atomB: [a!.id, b!.id].sort()[1]! }]);
    const undone = applyStructureOperation(connected, connected.operations!.at(-1)!, "reverse");
    expect(undone.connections).toEqual([]);
    const redone = applyStructureOperation(undone, connected.operations!.at(-1)!, "forward");
    const removed = setAtomConnection(redone, a!.id, b!.id, false);
    expect(removed.connections).toEqual([]);
    expect(() => setAtomConnection(original, a!.id, a!.id, true)).toThrow(/different/i);
  });

  it("rejects clear over-coordination caused by bounded MOL/SDF edits", () => {
    const methane = parseMolfile(readFileSync("fixtures/synthetic-methane-v2000.mol", "utf8"));
    const carbon = methane.sites.find((site) => site.element === "C")!;
    const hydrogen = methane.sites.find((site) => site.element === "H")!;
    expect(() => setAtomBondOrder(methane, carbon.id, hydrogen.id, 2)).toThrow(/Molecular edit would over-coordinate atom 1 \(C\): explicit bond-order sum 5 exceeds the supported maximum 4/i);
    expect(methane.connections?.find((edge) => edge.atomA === carbon.id || edge.atomB === carbon.id)?.bondOrder).toBe(1);

    const withExtraHydrogen = addAtom(methane, "H", [8, 0, 0]);
    const extraHydrogen = withExtraHydrogen.sites.at(-1)!;
    expect(() => setAtomConnection(withExtraHydrogen, carbon.id, extraHydrogen.id, true, 1)).toThrow(/over-coordinate atom 1 \(C\)/i);
    expect(() => changeAtomElement(methane, carbon.id, "O")).toThrow(/over-coordinate atom 1 \(O\).*maximum 2/i);

    const water = parseMolfile(readFileSync("fixtures/implicit-h-water-explicit-v2000.mol", "utf8"));
    const oxygen = water.sites.find((site) => site.element === "O")!;
    expect(() => setSiteFormalCharge(water, oxygen.id, -1)).toThrow(/over-coordinate atom 1 \(O\).*maximum 1/i);
  });

  it("keeps bounded valence checks conservative for supported neutral molecular edits", () => {
    const dimethylamine = parseMolfile(readFileSync("fixtures/implicit-h-dimethylamine-v2000.mol", "utf8"));
    const nitrogen = dimethylamine.sites.find((site) => site.element === "N")!;
    const carbon = dimethylamine.sites.find((site) => site.element === "C")!;
    expect(setAtomBondOrder(dimethylamine, nitrogen.id, carbon.id, 2).connections?.find((edge) => edge.atomA === nitrogen.id || edge.atomB === nitrogen.id)?.bondOrder).toBe(2);

    const untyped = addAtom(parseMolfile(readFileSync("fixtures/synthetic-methane-v2000.mol", "utf8")), "H", [8, 0, 0]);
    const centralCarbon = untyped.sites.find((site) => site.element === "C")!;
    const isolatedHydrogen = untyped.sites.at(-1)!;
    expect(() => setAtomConnection(untyped, centralCarbon.id, isolatedHydrogen.id, true)).not.toThrow();
  });

  it("allows a corrective edit on a legacy over-coordinated graph without blocking on unrelated atoms", () => {
    const methane = parseMolfile(readFileSync("fixtures/synthetic-methane-v2000.mol", "utf8"));
    const carbon = methane.sites.find((site) => site.element === "C")!;
    const hydrogens = methane.sites.filter((site) => site.element === "H");
    const legacyOverbound = {
      ...methane,
      connections: methane.connections!.map((edge) => edge.atomA === carbon.id && edge.atomB === hydrogens[0]!.id
        || edge.atomB === carbon.id && edge.atomA === hydrogens[0]!.id ? { ...edge, bondOrder: 2 as const } : edge),
    };
    const corrected = setAtomConnection(legacyOverbound, carbon.id, hydrogens[1]!.id, false);
    expect(corrected.connections).toHaveLength(methane.connections!.length - 1);
    expect(corrected.operations?.at(-1)?.type).toBe("set-connection");
  });
  it("updates Cartesian and fractional coordinates while retaining source and operation provenance", () => {
    const original = parseCif(cif);
    const site = original.sites[0]!;
    const changed = setSiteCartesianPosition(original, site.id, [1, 2, 3]);
    expect(changed.sites[0]?.position).toEqual([1, 2, 3]);
    changed.sites[0]?.fractional?.forEach((value, axis) => expect(value).toBeCloseTo((axis + 1) / 5.64056, 12));
    expect(changed.operations).toEqual([{
      type: "set-cartesian-position", siteId: site.id,
      fromAngstrom: site.position, toAngstrom: [1, 2, 3],
    }]);
    expect(changed.sourceText).toBe(cif);
    expect(original.sites[0]?.position).toEqual([0, 0, 0]);
  });
  it("edits fractional coordinates and reverses the exact operation", () => {
    const original = parseCif(cif);
    const skewCell = cellFromParameters([4, 5, 6], [80, 95, 110]);
    const skewStructure = { ...original, cell: skewCell, sites: original.sites.map((site) => ({ ...site, position: fractionalToCartesian(site.fractional!, skewCell) })) };
    const site = skewStructure.sites[0]!;
    const fractional: Vec3 = [0.25, 0.125, -0.1];
    const changed = setSiteFractionalPosition(skewStructure, site.id, fractional);
    expect(changed.sites[0]?.fractional).toEqual(fractional);
    const cartesian = changed.sites[0]!.position;
    expect(cartesian).toEqual(fractionalToCartesian(fractional, skewCell));
    // Independent ASE 3.29.0 reference for the same triclinic cell and scaled position.
    [0.8385308560700521, 0.49546562711204156, -0.5906186541744203].forEach((value, axis) => expect(cartesian[axis]).toBeCloseTo(value, 12));
    expect(changed.operations?.at(-1)).toEqual({ type: "set-fractional-position", siteId: site.id, fromFractional: site.fractional, toFractional: fractional });
    const undone = applyStructureOperation(changed, changed.operations!.at(-1)!, "reverse");
    expect(undone.sites[0]?.position).toEqual(site.position);
    const redone = applyStructureOperation(undone, changed.operations!.at(-1)!, "forward");
    expect(redone.sites[0]?.position).toEqual(changed.sites[0]?.position);
    expect(() => setSiteFractionalPosition({ ...skewStructure, cell: undefined }, site.id, fractional)).toThrow(/periodic cell/i);
    expect(() => setSiteFractionalPosition(skewStructure, site.id, [Number.NaN, 0, 0])).toThrow(/finite/i);
  });

  it("applies engine final geometry as one reversible, provenance-bearing Builder operation", () => {
    const original = parseXyz(`2
Lattice="3.6 0 0 0 3.6 0 0 0 3.6" Properties=species:S:1:pos:R:3 pbc="T T T"
Cu 0 0 0
Cu 1.8 1.8 0
`, "relaxation-source.extxyz");
    const finalPositions = original.sites.map((site, index) => [site.position[0] + (index === 0 ? 0.1 : 0), site.position[1], site.position[2]] as Vec3);
    const changed = applyEngineRelaxedGeometry(original, finalPositions, {
      runId: "relax-run-1",
      model: "EMT",
      optimizer: "ase.optimize.FIRE",
      converged: true,
      steps: 7,
      finalEnergyEv: -0.4,
      finalMaxForceEvPerAngstrom: 0.01,
    });
    const operation = changed.operations?.at(-1);
    expect(changed.sites[0]?.position).toEqual(finalPositions[0]);
    expect(operation).toMatchObject({ type: "apply-engine-relaxed-geometry", runId: "relax-run-1", steps: 7 });
    expect(applyStructureOperation(changed, operation!, "reverse").sites).toEqual(original.sites);
    expect(applyStructureOperation(original, operation!, "forward").sites).toEqual(changed.sites);
  });

  it("rejects unknown atoms and non-finite or unreasonably large coordinates", () => {
    const structure = parseCif(cif);
    expect(() => setSiteCartesianPosition(structure, "missing", [1, 2, 3])).toThrow(/no longer exists/i);
    expect(() => setSiteCartesianPosition(structure, structure.sites[0]!.id, [Number.NaN, 0, 0])).toThrow(/finite/i);
    expect(() => setSiteCartesianPosition(structure, structure.sites[0]!.id, [1_000_001, 0, 0])).toThrow(/±1,000,000/i);
  });

  it("adds, changes, and removes atoms as reversible provenance events", () => {
    const original = parseCif(cif);
    const added = addAtom(original, "C", [1, 2, 3]);
    const newSite = added.sites.at(-1)!;
    expect(newSite.element).toBe("C");
    expect(newSite.fractional).toBeDefined();
    const changed = changeAtomElement(added, newSite.id, "N");
    expect(changed.sites.at(-1)?.element).toBe("N");
    const removed = removeAtom(changed, newSite.id);
    expect(removed.sites.some((site) => site.id === newSite.id)).toBe(false);

    const reverseRemove = applyStructureOperation(removed, removed.operations!.at(-1)!, "reverse");
    const reverseElement = applyStructureOperation(reverseRemove, changed.operations!.at(-1)!, "reverse");
    const reverseAdd = applyStructureOperation(reverseElement, added.operations!.at(-1)!, "reverse");
    expect(reverseAdd.sites).toEqual(original.sites);

    const redoAdd = applyStructureOperation(original, added.operations!.at(-1)!, "forward");
    const redoElement = applyStructureOperation(redoAdd, changed.operations!.at(-1)!, "forward");
    const redoRemove = applyStructureOperation(redoElement, removed.operations!.at(-1)!, "forward");
    expect(redoRemove.sites).toEqual(removed.sites);
    expect(removed.operations?.map((operation) => operation.type)).toEqual(["add-site", "set-element", "remove-site"]);
  });

  it("rejects invalid elements, duplicate-position constraints are not assumed, and deleting the last site", () => {
    const structure = parseCif(cif);
    expect(() => addAtom(structure, "Na1", [0, 0, 0])).toThrow(/element symbol/i);
    expect(() => addAtom(structure, "C", [Number.POSITIVE_INFINITY, 0, 0])).toThrow(/finite/i);
    const single = { ...structure, sites: [structure.sites[0]!] };
    expect(() => removeAtom(single, single.sites[0]!.id)).toThrow(/at least one atom/i);
  });

  it("translates an explicit group in Cartesian Å with reversible snapshots and fractional updates", () => {
    const original = parseCif(cif);
    const selected = original.sites.slice(0, 2);
    const translated = translateSites(original, selected.map((site) => site.id), [1.5, -2, 0.25]);
    expect(translated.sites[0]?.position).toEqual([1.5, -2, 0.25]);
    expect(translated.sites[0]?.fractional?.[0]).toBeCloseTo(1.5 / 5.64056, 12);
    translated.sites[1]?.position.forEach((coordinate, index) => {
      expect(coordinate).toBeCloseTo([1.5, 0.82028, 3.07028][index]!, 12);
    });
    expect(translated.operations?.at(-1)).toMatchObject({
      type: "translate-sites", siteIds: selected.map((site) => site.id), vectorAngstrom: [1.5, -2, 0.25], previousSites: selected,
    });

    const operation = translated.operations!.at(-1)!;
    const reversed = applyStructureOperation(translated, operation, "reverse");
    expect(reversed.sites).toEqual(original.sites);
    const redone = applyStructureOperation(reversed, operation, "forward");
    expect(redone.sites).toEqual(translated.sites);
    expect(() => translateSites(original, [selected[0]!.id, "missing"], [1, 0, 0])).toThrow(/no longer exists/i);
    expect(() => translateSites(original, [selected[0]!.id, selected[0]!.id], [1, 0, 0])).toThrow(/distinct atoms/i);
    expect(() => translateSites(original, [selected[0]!.id], [1_000_001, 0, 0])).toThrow(/outside|within/i);
  });

  it("rotates a selected group about its geometric centroid with reversible axis-angle provenance", () => {
    const original = parseCif(cif);
    const selected = original.sites.slice(0, 2);
    const rotated = rotateSites(original, selected.map((site) => site.id), [0, 0, 4], 90);
    const operation = rotated.operations!.at(-1)!;
    if (operation.type !== "rotate-sites") throw new Error("Expected a typed group-rotation operation.");
    expect(operation).toMatchObject({ type: "rotate-sites", siteIds: selected.map((site) => site.id), axisUnit: [0, 0, 1], angleDegrees: 90 });
    operation.pivotAngstrom.forEach((value, index) => expect(value).toBeCloseTo([0, 1.41014, 1.41014][index]!, 12));
    const beforeDistance = Math.hypot(...selected[0]!.position.map((value, axis) => value - selected[1]!.position[axis]!));
    const after = rotated.sites.slice(0, 2);
    expect(Math.hypot(...after[0]!.position.map((value, axis) => value - after[1]!.position[axis]!))).toBeCloseTo(beforeDistance, 12);
    expect(after[0]!.position[0]).toBeCloseTo(1.41014, 12);
    expect(after[0]!.position[1]).toBeCloseTo(1.41014, 12);
    expect(after[1]!.position[1]).toBeCloseTo(1.41014, 12);
    expect(after[0]!.fractional).toBeDefined();
    const reversed = applyStructureOperation(rotated, operation, "reverse");
    expect(reversed.sites).toEqual(original.sites);
    expect(applyStructureOperation(reversed, operation, "forward").sites).toEqual(rotated.sites);
    expect(() => rotateSites(original, [selected[0]!.id], [0, 0, 0], 90)).toThrow(/axis must be non-zero/i);
    expect(() => rotateSites(original, ["missing"], [0, 0, 1], 90)).toThrow(/no longer exists/i);
    expect(() => rotateSites(original, [selected[0]!.id], [0, 0, 1], 361)).toThrow(/±360/i);
  });

  it("keeps every distance when rotating atoms that differ along all three axes", () => {
    const original = parseXyz("3\nbent\nC 0 0 0\nN 1 2 3\nO -2 1 0.5\n");
    const ids = original.sites.map((site) => site.id);
    const distances = (sites: typeof original.sites) => [[0, 1], [0, 2], [1, 2]]
      .map(([i, j]) => Math.hypot(...sites[i!]!.position.map((value, axis) => value - sites[j!]!.position[axis]!)));
    const turned = rotateSites(original, ids, [1, -2, 0.5], 73);
    distances(turned.sites).forEach((value, index) => expect(value).toBeCloseTo(distances(original.sites)[index]!, 12));
    // A quarter turn about +z sends the offset (x, y, z) from the centroid to (-y, x, z).
    const quarter = rotateSites(original, ids, [0, 0, 1], 90);
    const centre = [0, 1, 2].map((axis) => original.sites.reduce((sum, site) => sum + site.position[axis]!, 0) / 3);
    quarter.sites.forEach((site, index) => {
      const [x, y, z] = original.sites[index]!.position.map((value, axis) => value - centre[axis]!);
      [centre[0]! - y!, centre[1]! + x!, centre[2]! + z!].forEach((value, axis) => expect(site.position[axis]).toBeCloseTo(value, 12));
    });
  });

  it("duplicates explicit sites by a Cartesian offset while preserving originals and reversible snapshots", () => {
    const original = parseCif(cif);
    const selected = original.sites.slice(0, 2);
    const offset: readonly [number, number, number] = [1, 0.5, -0.25];
    const duplicated = duplicateSites(original, selected.map((site) => site.id), offset);
    expect(duplicated.sites.slice(0, original.sites.length)).toEqual(original.sites);
    expect(duplicated.sites).toHaveLength(original.sites.length + selected.length);
    const copies = duplicated.sites.slice(-selected.length);
    copies.forEach((copy, index) => {
      expect(copy.id).not.toBe(selected[index]!.id);
      copy.position.forEach((value, axis) => expect(value).toBeCloseTo(selected[index]!.position[axis]! + offset[axis]!, 12));
      expect(copy.fractional).toBeDefined();
    });
    const operation = duplicated.operations!.at(-1)!;
    expect(operation.type).toBe("duplicate-sites");
    expect(applyStructureOperation(duplicated, operation, "reverse").sites).toEqual(original.sites);
    expect(applyStructureOperation(original, operation, "forward").sites).toEqual(duplicated.sites);
    expect(() => duplicateSites(original, [selected[0]!.id, selected[0]!.id], [1, 0, 0])).toThrow(/distinct atoms/i);
    expect(() => duplicateSites(original, ["missing"], [1, 0, 0])).toThrow(/no longer exists/i);
    expect(() => duplicateSites(original, [selected[0]!.id], [0, 0, 0])).toThrow(/non-zero/i);
  });

  it("duplicates only explicit connections internal to the selected group", () => {
    const original = parsePdb(pdb);
    const selected = original.sites.slice(0, 2).map((site) => site.id);
    const duplicated = duplicateSites(original, selected, [2, 0, 0]);
    expect(duplicated.connections).toHaveLength(3);
    const copiedConnection = duplicated.connections?.find((connection) => connection.atomA.startsWith("copy-") && connection.atomB.startsWith("copy-"));
    expect(copiedConnection?.atomA).toContain("copy-pdb:1:1");
    expect(copiedConnection?.atomB).toContain("copy-pdb:2:2");
    const reversed = applyStructureOperation(duplicated, duplicated.operations!.at(-1)!, "reverse");
    expect(reversed.connections).toEqual(original.connections);
  });

  it("replicates explicitly declared within-cell connections in supercells", () => {
    const original = parsePdb(pdb);
    const expanded = makeSupercell(original, [2, 1, 1]);
    expect(expanded.connections).toHaveLength((original.connections?.length ?? 0) * 2);
    const reversed = applyStructureOperation(expanded, expanded.operations!.at(-1)!, "reverse");
    expect(reversed.connections).toEqual(original.connections);
  });

  it("generates an off-diagonal integer-matrix supercell with determinant multiplicity and reversible provenance", () => {
    const original = parseCif(cif);
    const matrix = [[2, 1, 0], [0, 2, 0], [0, 0, 1]] as const;
    const expanded = makeSupercellFromMatrix(original, matrix);
    expect(expanded.sites).toHaveLength(original.sites.length * 4);
    expect(expanded.cell!.volume).toBeCloseTo(original.cell!.volume * 4, 9);
    expect(expanded.cell!.vectors[0]).toEqual(original.cell!.vectors[0].map((value, axis) => 2 * value + original.cell!.vectors[1][axis]!));
    [[11.28112, 5.64056, 0], [0, 11.28112, 0], [0, 0, 5.64056]].forEach((expected, row) => expected.forEach((value, axis) => expect(expanded.cell!.vectors[row]![axis]).toBeCloseTo(value, 5)));
    expect(expanded.cell!.volume).toBeCloseTo(717.8383577371502, 5);
    expect(expanded.sites.filter((site) => site.element === "Na")).toHaveLength(16);
    expect(expanded.sites.filter((site) => site.element === "Cl")).toHaveLength(16);
    expect(expanded.sites.every((site) => site.fractional!.every((value) => Number.isFinite(value) && value >= 0 && value < 1))).toBe(true);
    const operation = expanded.operations!.at(-1)!;
    expect(applyStructureOperation(expanded, operation, "reverse").sites).toEqual(original.sites);
    expect(applyStructureOperation(original, operation, "forward").sites).toEqual(expanded.sites);
  });

  it.each([
    {
      label: "diagonal expansion along two axes",
      matrix: [[2, 0, 0], [0, 1, 0], [0, 0, 2]] as const,
      cell: [[11.28112, 0, 0], [0, 5.64056, 0], [0, 0, 11.28112]],
      volume: 717.838357737,
    },
    {
      label: "signed off-diagonal shear",
      matrix: [[1, -1, 0], [0, 2, 1], [0, 0, 2]] as const,
      cell: [[5.64056, -5.64056, 0], [0, 11.28112, 5.64056], [0, 0, 11.28112]],
      volume: 717.838357737,
    },
  ])("matches ASE 3.29.0 cell and multiplicity for $label", ({ matrix, cell, volume }) => {
    const original = parseXyz(haliteExtxyz, "halite.extxyz");
    // Expected cells and determinant multiplicity were generated independently
    // with ASE 3.29.0 make_supercell on the same eight-site COD halite fixture.
    const expanded = makeSupercellFromMatrix(original, matrix);
    expect(expanded.sites).toHaveLength(32);
    expect(expanded.cell!.volume).toBeCloseTo(volume, 7);
    cell.forEach((expected, row) => expected.forEach((value, axis) => {
      expect(expanded.cell!.vectors[row]![axis]).toBeCloseTo(value, 7);
    }));
    expect(expanded.sites.filter((site) => site.element === "Na")).toHaveLength(16);
    expect(expanded.sites.filter((site) => site.element === "Cl")).toHaveLength(16);
    expect(expanded.sites.every((site) => site.fractional!.every((value) => Number.isFinite(value) && value >= 0 && value < 1))).toBe(true);
    expect(applyStructureOperation(expanded, expanded.operations!.at(-1)!, "reverse").sites).toEqual(original.sites);
  });

  it("matches ASE 3.29.0 Cu sites for an off-diagonal matrix supercell", () => {
    const original = syntheticFccCopper();
    const reference = fccCuGeometryReference.matrixSupercell;
    const matrix = reference.matrix;
    const expanded = makeSupercellFromMatrix(original, matrix);

    // Expected values are shared with a pinned Python/ASE CI oracle test.
    expect(fccCuGeometryReference.schema).toBe("mmp.ase-geometry-reference/1");
    expect(fccCuGeometryReference.aseVersion).toBe("3.29.0");
    expect(expanded.sites).toHaveLength(reference.siteCount);
    expect(expanded.sites.every((site) => site.element === "Cu")).toBe(true);
    expect(expanded.cell!.volume).toBeCloseTo(reference.volumeAngstrom3, 8);
    reference.cellAngstrom.forEach((expected, row) => expected.forEach((value, axis) => {
      expect(expanded.cell!.vectors[row]![axis]).toBeCloseTo(value, 9);
    }));
    const unmatched = [...expanded.sites];
    for (const expected of reference.positionsAngstrom) {
      const closestIndex = unmatched.reduce((bestIndex, site, index) => {
        const distance = Math.hypot(...site.position.map((value, axis) => value - expected[axis]!));
        const bestDistance = Math.hypot(...unmatched[bestIndex]!.position.map((value, axis) => value - expected[axis]!));
        return distance < bestDistance ? index : bestIndex;
      }, 0);
      const [matched] = unmatched.splice(closestIndex, 1);
      expect(Math.hypot(...matched!.position.map((value, axis) => value - expected[axis]!))).toBeLessThan(1e-8);
    }
    expect(unmatched).toHaveLength(0);
  });

  it("matches ASE 3.29.0 fractional-site set for a signed matrix in a triclinic cell", () => {
    const parsed = parsePoscar(periodicPairPoscar);
    const cell = cellFromParameters([4, 5, 6], [80, 95, 110]);
    const fractions: readonly Vec3[] = [[0.1, 0, 0], [0.9, 0, 0]];
    const original: StructureData = {
      ...parsed,
      cell,
      sites: parsed.sites.map((site, index) => ({
        ...site,
        fractional: fractions[index]!,
        position: fractionalToCartesian(fractions[index]!, cell),
      })),
    };
    const matrix = [[1, -1, 0], [0, 2, 0], [0, 0, 1]] as const;
    const expanded = makeSupercellFromMatrix(original, matrix);
    const expectedCell = [
      [5.71010071662834, -4.69846310392954, 0],
      [-3.42020143325669, 9.39692620785908, 0],
      [-0.52293445648595, 0.91842260879151, 5.9061865417442],
    ];
    expectedCell.forEach((expected, row) => expected.forEach((value, axis) => {
      expect(expanded.cell!.vectors[row]![axis]).toBeCloseTo(value, 10);
    }));
    expect(expanded.cell!.volume).toBeCloseTo(221.9999964104827, 9);
    expect(expanded.sites).toHaveLength(4);
    const expectedFractions: Record<string, readonly Vec3[]> = {
      Cl: [[0.9, 0.45, 0], [0.9, 0.95, 0]],
      Na: [[0.1, 0.05, 0], [0.1, 0.55, 0]],
    };
    for (const element of ["Cl", "Na"]) {
      const actual = expanded.sites.filter((site) => site.element === element).map((site) => site.fractional!).sort((left, right) => left[1] - right[1]);
      actual.forEach((fractional, index) => fractional.forEach((value, axis) => {
        expect(value).toBeCloseTo(expectedFractions[element]![index]![axis]!, 10);
      }));
    }
  });

  it("supports determinant-one basis changes without duplicating sites and rejects singular matrices", () => {
    const original = parseCif(cif);
    const changed = makeSupercellFromMatrix(original, [[1, 1, 0], [0, 1, 0], [0, 0, 1]]);
    expect(changed.sites).toHaveLength(original.sites.length);
    expect(changed.cell!.vectors).not.toEqual(original.cell!.vectors);
    expect(applyStructureOperation(changed, changed.operations!.at(-1)!, "reverse").cell).toEqual(original.cell);
    expect(() => makeSupercellFromMatrix(original, [[1, 2, 3], [2, 4, 6], [0, 0, 1]])).toThrow(/positive determinant/i);
  });

  it("builds a Miller (001) slab with equivalent layers and per-side vacuum, then reverses exactly", () => {
    const original = parseCif(cif);
    const slab = makeSlab(original, [0, 0, 1], 3, 5);
    expect(slab.sites).toHaveLength(original.sites.length * 3);
    expect(slab.pbc).toEqual([true, true, true]);
    expect(slab.cell!.lengths[0]).toBeCloseTo(5.64056, 6);
    expect(slab.cell!.lengths[1]).toBeCloseTo(5.64056, 6);
    // ASE vacuum=5 adds 5 Å on each side, for a 10 Å total empty gap.
    expect(slab.cell!.vectors[2]![2]).toBeCloseTo(24.1014, 5);
    expect(slab.cell!.volume).toBeCloseTo(5.64056 ** 2 * 24.1014, 4);
    expect(slab.metadata.generatedSurface).toContain("(0 0 1)");
    expect(slab.metadata.generatedSurface).toContain("3 equivalent layers");
    const operation = slab.operations!.at(-1)!;
    const undone = applyStructureOperation(slab, operation, "reverse");
    expect(undone.sites).toEqual(original.sites);
    expect(undone.cell).toEqual(original.cell);
    expect(undone.metadata).toEqual(original.metadata);
  });

  it("constructs a non-axial Miller surface with in-plane vectors perpendicular to its normal", () => {
    const original = parseCif(cif);
    const slab = makeSlab(original, [1, 1, 1], 2, 4);
    const [a, b, c] = slab.cell!.vectors;
    const dot = (left: Vec3, right: Vec3) => left.reduce((sum, value, axis) => sum + value * right[axis]!, 0);
    expect(slab.sites).toHaveLength(original.sites.length * 2);
    expect(dot(a, [1, 1, 1])).toBeCloseTo(0, 9);
    expect(dot(b, [1, 1, 1])).toBeCloseTo(0, 9);
    expect(dot(c, [1, 1, 1])).toBeGreaterThan(0);
    expect(dot(a, c)).toBeCloseTo(0, 9);
    expect(dot(b, c)).toBeCloseTo(0, 9);
    const area = Math.hypot(a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]);
    expect(slab.cell!.volume / area).toBeCloseTo(12.884868, 5);
    expect(Math.hypot(...c)).toBeCloseTo(12.884868, 5);
    const normal = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]].map((value) => value / area) as unknown as Vec3;
    const projections = slab.sites.map((site) => dot(site.position, normal));
    const occupiedThickness = Math.max(...projections) - Math.min(...projections);
    expect(occupiedThickness).toBeCloseTo(4.884868, 5);
    expect(slab.cell!.volume / area - occupiedThickness).toBeCloseTo(8, 8);
  });

  it.each([
    { miller: [1, 0, 0] as const, area: 31.8159171136, height: 16.46084, thickness: 8.46084 },
    { miller: [1, 1, 0] as const, area: 44.9945014814, height: 13.9827173385, thickness: 5.9827173385 },
    { miller: [2, 1, 0] as const, area: 71.1425534325, height: 11.7838026773, thickness: 3.7838026773 },
    { miller: [2, 1, 1] as const, area: 77.9327626270, height: 11.4541234659, thickness: 3.4541234659 },
  ])("matches ASE 3.29.0 geometric slab metrics for Miller ($miller)", ({ miller, area: expectedArea, height: expectedHeight, thickness: expectedThickness }) => {
    const original = parseXyz(haliteExtxyz, "halite.extxyz");
    // ASE surface(..., vacuum=4) adds 4 Å on each side. Geometry only, not energetics.
    const slab = makeSlab(original, miller, 2, 4);
    const [a, b, c] = slab.cell!.vectors;
    const cross: Vec3 = [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ];
    const area = Math.hypot(...cross);
    const normal = cross.map((value) => value / area) as unknown as Vec3;
    const dot = (left: Vec3, right: Vec3) => left.reduce((sum, value, axis) => sum + value * right[axis]!, 0);
    const projections = slab.sites.map((site) => dot(site.position, normal));
    const occupiedThickness = Math.max(...projections) - Math.min(...projections);
    const normalHeight = Math.hypot(...c);

    expect(slab.sites).toHaveLength(16);
    expect(slab.sites.filter((site) => site.element === "Na")).toHaveLength(8);
    expect(slab.sites.filter((site) => site.element === "Cl")).toHaveLength(8);
    expect(area).toBeCloseTo(expectedArea, 7);
    expect(normalHeight).toBeCloseTo(expectedHeight, 7);
    expect(occupiedThickness).toBeCloseTo(expectedThickness, 7);
    expect(normalHeight - occupiedThickness).toBeCloseTo(8, 8);
    expect(dot(a, c)).toBeCloseTo(0, 8);
    expect(dot(b, c)).toBeCloseTo(0, 8);
    expect(dot(c, normal)).toBeCloseTo(normalHeight, 8);
    expect(slab.cell!.volume).toBeCloseTo(expectedArea * expectedHeight, 6);
  });

  it("matches ASE 3.29.0 (100) slab metrics for a second synthetic parent structure", () => {
    const original = syntheticFccCopper();
    const reference = fccCuGeometryReference.slab100;
    const slab = makeSlab(original, reference.miller, reference.aseEquivalentLayers, reference.vacuumPerSideAngstrom);
    const [a, b, c] = slab.cell!.vectors;
    const cross: Vec3 = [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ];
    const area = Math.hypot(...cross);
    const normal = cross.map((value) => value / area) as unknown as Vec3;
    const projections = slab.sites.map((site) => site.position.reduce((sum, value, axis) => sum + value * normal[axis]!, 0));
    const occupiedThickness = Math.max(...projections) - Math.min(...projections);
    const normalHeight = Math.hypot(...c);
    // ASE 3.29.0 surface(atoms, (1,0,0), 2, vacuum=4, periodic=True).
    // These basis-independent metrics validate geometry, not surface physics.
    expect(slab.sites).toHaveLength(reference.siteCount);
    expect(slab.sites.every((site) => site.element === "Cu")).toBe(true);
    expect(area).toBeCloseTo(reference.surfaceAreaAngstrom2, 8);
    expect(normalHeight).toBeCloseTo(reference.normalCellHeightAngstrom, 8);
    expect(occupiedThickness).toBeCloseTo(reference.occupiedThicknessAngstrom, 8);
    expect(normalHeight - occupiedThickness).toBeCloseTo(reference.totalVacuumAngstrom, 8);
  });

  it("builds deterministic two-plane fcc-Cu (111) geometry without ASE boundary wrapping", () => {
    const original = syntheticFccCopper();
    const reference = fccCuGeometryReference.slab111;
    const slab = makeSlab(original, reference.miller, reference.aseEquivalentLayers, reference.vacuumPerSideAngstrom);
    const [a, b, c] = slab.cell!.vectors;
    const cross: Vec3 = [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ];
    const area = Math.hypot(...cross);
    const normal = cross.map((value) => value / area) as unknown as Vec3;
    const projections = slab.sites.map((site) => site.position.reduce((sum, value, axis) => sum + value * normal[axis]!, 0));
    const occupiedThickness = Math.max(...projections) - Math.min(...projections);
    const planePopulations = [...projections].sort((left, right) => left - right).reduce<number[]>((counts, projection, index, sorted) => {
      if (index === 0 || Math.abs(projection - sorted[index - 1]!) > 1e-8) counts.push(1);
      else counts[counts.length - 1] = counts.at(-1)! + 1;
      return counts;
    }, []);
    const expectedPlaneSpacing = fccCuGeometryReference.source.latticeParameterAngstrom / Math.sqrt(3);

    expect(slab.sites).toHaveLength(reference.siteCount);
    expect(slab.sites.every((site) => site.element === "Cu")).toBe(true);
    expect(area).toBeCloseTo(reference.surfaceAreaAngstrom2, 8);
    expect(planePopulations).toEqual([4, 4]);
    expect(occupiedThickness).toBeCloseTo(expectedPlaneSpacing, 8);
    expect(Math.hypot(...c)).toBeCloseTo(expectedPlaneSpacing + 2 * reference.vacuumPerSideAngstrom, 8);
    expect(Math.hypot(...c) - occupiedThickness).toBeCloseTo(2 * reference.vacuumPerSideAngstrom, 8);
  });
});
