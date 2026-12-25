import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { addAtom, addExplicitHydrogens, applyStructureOperation, setAtomBondOrder, setAtomConnection, setSiteFormalCharge } from "./editing";
import { parseMolfile } from "./mol";
import { estimateImplicitHydrogenCounts } from "./molecularHydrogens";
import { parseProject, serializeProject } from "./project";

const readMolecule = (filename: string) => parseMolfile(readFileSync(`fixtures/${filename}`, "utf8"), filename);

describe("bounded implicit-hydrogen estimates", () => {
  it.each([
    ["implicit-h-methanol-v2000.mol", [3, 1]],
    ["implicit-h-ethene-v2000.mol", [2, 2]],
    ["implicit-h-acetylene-v2000.mol", [1, 1]],
    ["implicit-h-dimethylamine-v2000.mol", [3, 1, 3]],
    ["implicit-h-water-explicit-v2000.mol", [0, 0, 0]],
  ] as const)("estimates the neutral valence completion for %s", (filename, expected) => {
    const molecule = readMolecule(filename);
    const estimates = estimateImplicitHydrogenCounts(molecule);
    expect(molecule.sites.map((site) => estimates.get(site.id))).toEqual(expected);
  });

  it("recomputes after bond-order and formal-charge edits without changing atom sites", () => {
    const molecule = readMolecule("implicit-h-methanol-v2000.mol");
    const carbonId = molecule.sites[0]!.id;
    const oxygenId = molecule.sites[1]!.id;
    const carbonyl = setAtomBondOrder(molecule, carbonId, oxygenId, 2);
    expect(carbonyl.sites).toHaveLength(2);
    const carbonylEstimates = estimateImplicitHydrogenCounts(carbonyl);
    expect(carbonyl.sites.map((site) => carbonylEstimates.get(site.id))).toEqual([2, 0]);

    const charged = setSiteFormalCharge(molecule, oxygenId, -1);
    expect(estimateImplicitHydrogenCounts(charged).has(oxygenId)).toBe(false);
  });

  it("fails closed for query atoms, unsupported charge/element, aromatic or untyped bonds, isolated atoms, and non-molecular sources", () => {
    const molecule = readMolecule("implicit-h-methanol-v2000.mol");
    const [carbon, oxygen] = molecule.sites;
    const query = { ...molecule, sites: [{ ...carbon!, hydrogenCountQuery: 0 as const }, oxygen!] };
    const charged = { ...molecule, sites: [carbon!, { ...oxygen!, formalCharge: -1 }] };
    const unsupportedElement = { ...molecule, sites: [{ ...carbon!, element: "S" }, oxygen!] };
    const aromatic = { ...molecule, connections: molecule.connections!.map((edge) => ({ ...edge, bondOrder: 4 as const })) };
    const untyped = { ...molecule, connections: molecule.connections!.map(({ atomA, atomB }) => ({ atomA, atomB })) };
    const isolated = { ...molecule, connections: [] };
    const crystal = { ...molecule, format: "xyz" as const };

    expect(estimateImplicitHydrogenCounts(query).size).toBe(0);
    expect(estimateImplicitHydrogenCounts(charged).has(oxygen!.id)).toBe(false);
    expect(estimateImplicitHydrogenCounts(unsupportedElement).has(carbon!.id)).toBe(false);
    expect(estimateImplicitHydrogenCounts(aromatic).size).toBe(0);
    expect(estimateImplicitHydrogenCounts(untyped).size).toBe(0);
    expect(estimateImplicitHydrogenCounts(isolated).size).toBe(0);
    expect(estimateImplicitHydrogenCounts(crystal).size).toBe(0);
  });

  it("does not infer a negative count for over-valent edited graphs", () => {
    const molecule = readMolecule("implicit-h-ethene-v2000.mol");
    const carbonId = molecule.sites[0]!.id;
    const extraBond = {
      ...molecule,
      sites: [...molecule.sites, { id: "mol:3", label: "H3", element: "H", position: [1, 1, 0] as const }],
      connections: [...molecule.connections!, { atomA: carbonId, atomB: "mol:3", bondOrder: 3 as const }],
    };
    expect(estimateImplicitHydrogenCounts(extraBond).has(carbonId)).toBe(false);
  });

  it.each([
    ["implicit-h-methanol-v2000.mol", 4, 6, 5],
    ["implicit-h-ethene-v2000.mol", 4, 6, 5],
    ["implicit-h-acetylene-v2000.mol", 2, 4, 3],
    ["implicit-h-dimethylamine-v2000.mol", 7, 10, 9],
  ] as const)("generates deterministic explicit-H sites for %s", (filename, addedCount, totalSites, totalConnections) => {
    const molecule = readMolecule(filename);
    const added = addExplicitHydrogens(molecule);
    expect(added.sites).toHaveLength(totalSites);
    expect(added.connections).toHaveLength(totalConnections);
    const operation = added.operations!.at(-1)!;
    expect(operation.type).toBe("add-explicit-hydrogens");
    if (operation.type !== "add-explicit-hydrogens") throw new Error("Expected one batch hydrogen operation.");
    expect(operation.addedSites).toHaveLength(addedCount);
    expect(estimateImplicitHydrogenCounts(added).size).toBe(added.sites.length);
    expect([...estimateImplicitHydrogenCounts(added).values()].every((count) => count === 0)).toBe(true);
    expect(addExplicitHydrogens(molecule).sites).toEqual(added.sites);
    expect(addExplicitHydrogens(molecule).connections).toEqual(added.connections);
  });

  it("records hydrogen geometry as one exact reversible schema-v5 project operation", () => {
    const molecule = readMolecule("implicit-h-methanol-v2000.mol");
    const added = addExplicitHydrogens(molecule);
    const serialized = serializeProject(added);
    expect(JSON.parse(serialized).schemaVersion).toBe(5);
    const oldSchemaProject = JSON.parse(serialized) as { schemaVersion: number };
    oldSchemaProject.schemaVersion = 4;
    expect(() => parseProject(JSON.stringify(oldSchemaProject))).toThrow(/requires project schema version 5/i);
    const reopened = parseProject(serialized);
    expect(reopened.sites).toEqual(added.sites);
    expect(reopened.connections).toEqual(added.connections);
    expect(reopened.operations).toEqual(added.operations);
    const operation = reopened.operations!.at(-1)!;
    const reversed = applyStructureOperation(reopened, operation, "reverse");
    expect(reversed.sites).toEqual(molecule.sites);
    expect(reversed.connections).toEqual(molecule.connections);
    const redone = applyStructureOperation(reversed, operation, "forward");
    expect(redone.sites).toEqual(reopened.sites);
    expect(redone.connections).toEqual(reopened.connections);
  });

  it("rejects molecules without implicit sites or supported geometry", () => {
    const explicitWater = readMolecule("implicit-h-water-explicit-v2000.mol");
    expect(() => addExplicitHydrogens(explicitWater)).toThrow(/no implicit hydrogen sites/i);
    const molecule = readMolecule("implicit-h-methanol-v2000.mol");
    const sulfur = { ...molecule, sites: [{ ...molecule.sites[0]!, element: "S" }, molecule.sites[1]!] };
    expect(() => addExplicitHydrogens(sulfur)).toThrow(/supports only connected, neutral H\/C\/N\/O\/F/i);
    const charged = setSiteFormalCharge(molecule, molecule.sites[1]!.id, -1);
    expect(() => addExplicitHydrogens(charged)).toThrow(/supports only connected, neutral H\/C\/N\/O\/F/i);
    const aromatic = { ...molecule, connections: molecule.connections!.map((edge) => ({ ...edge, bondOrder: 4 as const })) };
    expect(() => addExplicitHydrogens(aromatic)).toThrow(/typed single, double, or triple bonds/i);
    const query = readMolecule("synthetic-hcount-query-v2000.mol");
    expect(() => addExplicitHydrogens(query)).toThrow(/H-count query annotations/i);
    expect(molecule.sites).toHaveLength(2);
    expect(molecule.connections).toHaveLength(1);
  });

  it("avoids label collisions when a molecule already has explicit hydrogens", () => {
    const molecule = readMolecule("implicit-h-methanol-v2000.mol");
    const oxygen = molecule.sites.find((site) => site.element === "O")!;
    const withHydroxyl = addAtom(molecule, "H", [1.43, -0.96, 0]);
    const connected = setAtomConnection(withHydroxyl, oxygen.id, withHydroxyl.sites.at(-1)!.id, true, 1);
    const completed = addExplicitHydrogens(connected);
    expect(completed.sites).toHaveLength(6);
    expect(new Set(completed.sites.map((site) => site.label)).size).toBe(completed.sites.length);
    expect(completed.sites.filter((site) => site.element === "H").map((site) => site.label)).toEqual(["H1", "H2", "H3", "H4"]);
  });
});
