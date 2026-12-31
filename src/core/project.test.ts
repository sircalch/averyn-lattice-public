import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseCif } from "./cif";
import { addAtom, applyEngineRelaxedGeometry, applyStructureOperation, changeAtomElement, duplicateSites, makeSlab, makeSupercellFromMatrix, removeAtom, rotateSites, setAtomConnection, setSiteCartesianPosition, setSiteFractionalPosition, translateSites } from "./editing";
import { parseProject, serializeProject } from "./project";
import { parsePoscar } from "./poscar";
import { parsePdb } from "./pdb";
import { bytesToBase64 } from "./sourceIntegrity";

const cif = readFileSync("fixtures/cod-9008678.cif", "utf8");
const pdb = readFileSync("fixtures/pdb-water.pdb", "utf8");
const legacyV1Fixture = readFileSync("fixtures/project-v1-coordinate-edit.avlattice.json", "utf8");
const pdbWithSeqres = pdb.replace("CONECT", "SEQRES   1 A    1  ALA\nCONECT");

describe("versioned local project persistence", () => {
  it("loads the independent v1 fixture and reserializes it as v5 without losing geometry or history", () => {
    const reopened = parseProject(legacyV1Fixture);
    expect(reopened.filename).toBe("legacy-water.xyz");
    expect(reopened.sites[0]?.position).toEqual([0.5, 0, 0]);
    expect(reopened.operations).toEqual([{
      type: "set-cartesian-position",
      siteId: "xyz:1",
      fromAngstrom: [0, 0, 0],
      toAngstrom: [0.5, 0, 0],
    }]);

    const migratedText = serializeProject(reopened);
    expect(JSON.parse(migratedText).schemaVersion).toBe(5);
    const migrated = parseProject(migratedText);
    expect(migrated.sites).toEqual(reopened.sites);
    expect(migrated.operations).toEqual(reopened.operations);
    expect(migrated.sourceText).toBe(reopened.sourceText);
  });

  it("persists declared mmCIF polymer residues across save and reopen", () => {
    const original = { ...parseCif(cif), polymerResidues: [
      { labelAsymId: "A", labelSeqId: "1", componentId: "ALA", entityId: "1", authAsymId: "A", authSeqId: "1" },
    ] };
    expect(parseProject(serializeProject(original)).polymerResidues).toEqual(original.polymerResidues);
  });


  it("enforces the documented 12 MiB native-project size limit", () => {
    const limit = 12 * 1024 * 1024;
    expect(() => parseProject(" ".repeat(limit + 1))).toThrow(/12 MiB safety limit/i);

    const initial = parseCif(cif);
    expect(() => serializeProject({ ...initial, sourceText: "x".repeat(limit) })).toThrow(/12 MiB save limit/i);
  });

  it("persists manual untyped connections and validates their replay", () => {
    const original = parseCif(cif);
    const connected = setAtomConnection(original, original.sites[0]!.id, original.sites[1]!.id, true);
    const reopened = parseProject(serializeProject(connected));
    expect(reopened.connections).toEqual(connected.connections);
    expect(reopened.operations).toEqual(connected.operations);
    expect(applyStructureOperation(reopened, reopened.operations![0]!, "reverse").connections).toEqual([]);
  });
  it("retains PDB source identity, cell and occupancy through project save and reopen", () => {
    const original = parsePdb(pdb, "water.pdb");
    const withSourceBytes = { ...original, sourceBytesBase64: bytesToBase64(new TextEncoder().encode(pdb)) };
    const reopened = parseProject(serializeProject(withSourceBytes));
    expect(reopened.format).toBe("pdb");
    expect(reopened.filename).toBe("water.pdb");
    expect(reopened.sourceText).toBe(pdb);
    expect(reopened.sourceBytesBase64).toBe(withSourceBytes.sourceBytesBase64);
    expect(reopened.sites).toEqual(original.sites);
    expect(reopened.connections).toEqual(original.connections);
    expect(reopened.pbc).toEqual([true, true, true]);
  });

  it("persists PDB SEQRES declarations through project save and reopen", () => {
    const original = parsePdb(pdbWithSeqres, "water-seqres.pdb");
    const reopened = parseProject(serializeProject(original));
    expect(reopened.polymerResidues).toEqual(original.polymerResidues);
  });

  it("validates biomolecular residue identity in persisted projects", () => {
    const original = parsePdb(pdb, "water.pdb");
    const serialized = JSON.parse(serializeProject(original)) as {
      structure: { sites: { residue: { recordType: string } }[] };
    };
    serialized.structure.sites[0]!.residue.recordType = "MODEL";
    expect(() => parseProject(JSON.stringify(serialized))).toThrow(/biomolecular record type is invalid/i);
  });

  it("retains POSCAR source identity through native project save and reopen", () => {
    const source = `Halite\n1\n5.64056 0 0\n0 5.64056 0\n0 0 5.64056\nNa Cl\n1 1\nDirect\n0 0 0\n0.5 0.5 0.5\n`;
    const original = parsePoscar(source, "POSCAR");
    const withSourceBytes = { ...original, sourceBytesBase64: bytesToBase64(new TextEncoder().encode(source)) };
    const reopened = parseProject(serializeProject(withSourceBytes));
    expect(reopened.format).toBe("poscar");
    expect(reopened.filename).toBe("POSCAR");
    expect(reopened.sourceText).toBe(source);
    expect(reopened.sourceBytesBase64).toBe(withSourceBytes.sourceBytesBase64);
    expect(reopened.sites).toEqual(original.sites);
  });

  it("round-trips add/change/remove history and validates it by replay", () => {
    const initial = parseCif(cif);
    const withAdded = addAtom(initial, "C", [1, 2, 3]);
    const addedId = withAdded.sites.at(-1)!.id;
    const withChangedElement = changeAtomElement(withAdded, addedId, "N");
    const withoutOriginal = removeAtom(withChangedElement, initial.sites[0]!.id);
    const reopened = parseProject(serializeProject(withoutOriginal));
    expect(reopened.sites).toEqual(withoutOriginal.sites);
    expect(reopened.operations).toEqual(withoutOriginal.operations);

    const invalid = JSON.parse(serializeProject(withoutOriginal)) as { structure: { operations: { site: { id: string } }[] } };
    invalid.structure.operations[0]!.site.id = "collision";
    expect(() => parseProject(JSON.stringify(invalid))).toThrow(/history is discontinuous or inconsistent/i);
  });

  it("round-trips edited structure, source provenance, cell, and operations", () => {
    const original = parseCif(cif);
    const withSourceBytes = { ...original, sourceBytesBase64: bytesToBase64(new TextEncoder().encode(cif)) };
    const edited = setSiteCartesianPosition(withSourceBytes, original.sites[0]!.id, [1.25, 2, 3]);
    const reopened = parseProject(serializeProject(edited));
    expect(reopened.sites).toEqual(edited.sites);
    expect(reopened.cell).toEqual(edited.cell);
    expect(reopened.operations).toEqual(edited.operations);
    expect(reopened.sourceText).toBe(cif);
    expect(reopened.sourceBytesBase64).toBe(withSourceBytes.sourceBytesBase64);
  });
  it("round-trips fractional-coordinate edit history and validates replay", () => {
    const initial = parseCif(cif);
    const edited = setSiteFractionalPosition(initial, initial.sites[0]!.id, [0.25, 0.125, -0.1]);
    const reopened = parseProject(serializeProject(edited));
    expect(reopened.sites[0]?.position).toEqual(edited.sites[0]?.position);
    expect(reopened.operations).toEqual(edited.operations);
    expect(applyStructureOperation(reopened, reopened.operations!.at(-1)!, "reverse").sites[0]?.position).toEqual(initial.sites[0]?.position);
  });
  it("round-trips engine relaxation handoff history and validates replay", () => {
    const initial = parseCif(cif);
    const finalPositions = initial.sites.map((site, index) => [site.position[0] + (index === 0 ? 0.05 : 0), site.position[1], site.position[2]] as const);
    const relaxed = applyEngineRelaxedGeometry(initial, finalPositions, {
      runId: "relax-run-project-1",
      model: "EMT",
      optimizer: "ase.optimize.FIRE",
      converged: true,
      steps: 12,
      finalEnergyEv: -1.25,
      finalMaxForceEvPerAngstrom: 0.015,
    });
    const reopened = parseProject(serializeProject(relaxed));
    expect(reopened.sites).toEqual(relaxed.sites);
    expect(reopened.operations).toEqual(relaxed.operations);
    expect(applyStructureOperation(reopened, reopened.operations!.at(-1)!, "reverse").sites).toEqual(initial.sites);
  });

  it("persists and replay-validates a group translation", () => {
    const initial = parseCif(cif);
    const selectedIds = initial.sites.slice(0, 2).map((site) => site.id);
    const translated = translateSites(initial, selectedIds, [1, 0, -0.5]);
    const reopened = parseProject(serializeProject(translated));
    expect(reopened.sites).toEqual(translated.sites);
    expect(reopened.operations).toEqual(translated.operations);
    const reversed = applyStructureOperation(reopened, reopened.operations!.at(-1)!, "reverse");
    expect(reversed.sites).toEqual(initial.sites);
  });

  it("persists and replay-validates a group rotation", () => {
    const initial = parseCif(cif);
    const selectedIds = initial.sites.slice(0, 2).map((site) => site.id);
    const rotated = rotateSites(initial, selectedIds, [0, 0, 1], 90);
    const reopened = parseProject(serializeProject(rotated));
    expect(reopened.sites).toEqual(rotated.sites);
    expect(reopened.operations).toEqual(rotated.operations);
    expect(applyStructureOperation(reopened, reopened.operations!.at(-1)!, "reverse").sites).toEqual(initial.sites);
  });

  it("persists and replay-validates general integer-matrix supercells", () => {
    const initial = parseCif(cif);
    const expanded = makeSupercellFromMatrix(initial, [[2, 1, 0], [0, 2, 0], [0, 0, 1]]);
    const reopened = parseProject(serializeProject(expanded));
    expect(reopened.cell).toEqual(expanded.cell);
    expect(reopened.sites).toEqual(expanded.sites);
    expect(applyStructureOperation(reopened, reopened.operations!.at(-1)!, "reverse").sites).toEqual(initial.sites);
  });

  it("persists and replay-validates slab geometry and construction metadata", () => {
    const initial = parseCif(cif);
    const slab = makeSlab(initial, [1, 1, 1], 2, 8);
    const serialized = serializeProject(slab);
    expect(JSON.parse(serialized).schemaVersion).toBe(5);
    const reopened = parseProject(serialized);
    expect(reopened.cell).toEqual(slab.cell);
    expect(reopened.sites).toEqual(slab.sites);
    expect(reopened.metadata).toEqual(slab.metadata);
    expect(applyStructureOperation(reopened, reopened.operations!.at(-1)!, "reverse").metadata).toEqual(initial.metadata);
  });

  it("replays v1 Miller-cell-repeat history with its original geometry after the v2 schema change", () => {
    const initial = parseCif(cif);
    const legacyOperation = {
      type: "make-slab" as const,
      miller: [1, 1, 1] as const,
      layers: 2,
      vacuumAngstrom: 8,
      previousCell: initial.cell!,
      previousSites: initial.sites,
      previousMetadata: initial.metadata,
    };
    const legacyGeometry = applyStructureOperation(initial, legacyOperation, "forward");
    const legacyProject = JSON.parse(serializeProject({ ...legacyGeometry, operations: [legacyOperation] })) as { schemaVersion: number };
    legacyProject.schemaVersion = 1;

    const reopened = parseProject(JSON.stringify(legacyProject));
    expect(reopened.sites).toEqual(legacyGeometry.sites);
    expect(reopened.cell).toEqual(legacyGeometry.cell);
    expect(reopened.operations).toEqual([legacyOperation]);
  });

  it("rejects malformed rotation provenance in a native project", () => {
    const initial = parseCif(cif);
    const rotated = rotateSites(initial, initial.sites.slice(0, 2).map((site) => site.id), [0, 0, 1], 90);
    const axis = JSON.parse(serializeProject(rotated)) as { structure: { operations: { axisUnit: number[]; angleDegrees: number }[] } };
    axis.structure.operations[0]!.axisUnit[2] = 2;
    expect(() => parseProject(JSON.stringify(axis))).toThrow(/unit vector/i);
    const angle = JSON.parse(serializeProject(rotated)) as typeof axis;
    angle.structure.operations[0]!.angleDegrees = 361;
    expect(() => parseProject(JSON.stringify(angle))).toThrow(/invalid rotation angle/i);
  });

  it("persists and replay-validates duplicate-group snapshots", () => {
    const initial = parseCif(cif);
    const duplicated = duplicateSites(initial, initial.sites.slice(0, 2).map((site) => site.id), [0.75, 0, 0]);
    const reopened = parseProject(serializeProject(duplicated));
    expect(reopened.sites).toEqual(duplicated.sites);
    expect(reopened.operations).toEqual(duplicated.operations);
    expect(applyStructureOperation(reopened, reopened.operations!.at(-1)!, "reverse").sites).toEqual(initial.sites);

    const corrupted = JSON.parse(serializeProject(duplicated)) as { structure: { operations: { duplicatedSites: { position: number[] }[] }[] } };
    corrupted.structure.operations[0]!.duplicatedSites[0]!.position[0]! += 0.1;
    expect(() => parseProject(JSON.stringify(corrupted))).toThrow(/history is discontinuous or inconsistent/i);
  });

  it("persists explicit PDB connectivity and restores it when undoing atom removal", () => {
    const initial = parsePdb(pdb, "water.pdb");
    const removed = removeAtom(initial, initial.sites[1]!.id);
    expect(removed.connections).toEqual([{ atomA: "pdb:1:1", atomB: "pdb:3:3" }]);
    const reopened = parseProject(serializeProject(removed));
    expect(reopened.connections).toEqual(removed.connections);
    const undone = applyStructureOperation(reopened, reopened.operations!.at(-1)!, "reverse");
    expect(undone.sites).toEqual(initial.sites);
    expect(undone.connections).toEqual(initial.connections);
  });

  it("rejects dangling or duplicate connection pairs in a native project", () => {
    const initial = parsePdb(pdb, "water.pdb");
    const invalid = JSON.parse(serializeProject(initial)) as { structure: { connections: { atomA: string; atomB: string }[] } };
    invalid.structure.connections[0]!.atomB = "pdb:missing";
    expect(() => parseProject(JSON.stringify(invalid))).toThrow(/does not exist/i);
    const duplicate = JSON.parse(serializeProject(initial)) as typeof invalid;
    duplicate.structure.connections.push({ ...duplicate.structure.connections[0]! });
    expect(() => parseProject(JSON.stringify(duplicate))).toThrow(/unique|duplicate/i);
  });

  it("fails closed for unsupported schemas, invalid geometry, and unsafe sites", () => {
    const valid = JSON.parse(serializeProject(parseCif(cif))) as Record<string, unknown>;
    expect(() => parseProject(JSON.stringify({ ...valid, schemaVersion: 99 }))).toThrow(/version is unsupported/i);
    const invalidSite = JSON.parse(JSON.stringify(valid)) as { structure: { sites: { position: number[] }[] } };
    invalidSite.structure.sites[0]!.position[0] = Number.NaN;
    expect(() => parseProject(JSON.stringify(invalidSite))).toThrow(/finite numbers/i);
  });

  it("rejects unknown project, structure, site, and operation fields instead of dropping them", () => {
    const base = JSON.parse(serializeProject(parseCif(cif))) as {
      structure: { sites: Record<string, unknown>[]; operations: Record<string, unknown>[] };
    };
    const unknownProjectField = { ...base, unexpected: true };
    expect(() => parseProject(JSON.stringify(unknownProjectField))).toThrow(/Project file contains unsupported field "unexpected"/i);

    const unknownStructureField = JSON.parse(JSON.stringify(base)) as typeof base & { structure: typeof base.structure & Record<string, unknown> };
    unknownStructureField.structure.unexpected = true;
    expect(() => parseProject(JSON.stringify(unknownStructureField))).toThrow(/Project structure contains unsupported field "unexpected"/i);

    const unknownSiteField = JSON.parse(JSON.stringify(base)) as typeof base;
    unknownSiteField.structure.sites[0]!.unexpected = true;
    expect(() => parseProject(JSON.stringify(unknownSiteField))).toThrow(/Site 1 contains unsupported field "unexpected"/i);

    const initial = parseCif(cif);
    const edited = setSiteCartesianPosition(initial, initial.sites[0]!.id, [0.25, 0, 0]);
    const unknownOperationField = JSON.parse(serializeProject(edited)) as typeof base;
    unknownOperationField.structure.operations[0]!.unexpected = true;
    expect(() => parseProject(JSON.stringify(unknownOperationField))).toThrow(/Operation 1 contains unsupported field "unexpected"/i);
  });

  it("rejects an edit history that is discontinuous or does not match the saved coordinates", () => {
    const initial = parseCif(cif);
    const first = setSiteCartesianPosition(initial, initial.sites[0]!.id, [1, 0, 0]);
    const second = setSiteCartesianPosition(first, initial.sites[0]!.id, [2, 0, 0]);
    const valid = JSON.parse(serializeProject(second)) as { structure: { operations: { fromAngstrom: number[] }[]; sites: { position: number[] }[] } };
    valid.structure.operations[1]!.fromAngstrom[0] = 0.5;
    expect(() => parseProject(JSON.stringify(valid))).toThrow(/discontinuous/i);
    const wrongEndpoint = JSON.parse(serializeProject(second)) as typeof valid;
    wrongEndpoint.structure.sites[0]!.position[0] = 3;
    expect(() => parseProject(JSON.stringify(wrongEndpoint))).toThrow(/inconsistent|does not end/i);
  });
});

describe("projects of unusual published files", () => {
  const cif = (name: string, occupancy: string) => `data_t\n_chemical_name_systematic\n;\n${name}\n;\n_cell_length_a 5\n_cell_length_b 5\n_cell_length_c 5\n_cell_angle_alpha 90\n_cell_angle_beta 90\n_cell_angle_gamma 90\nloop_\n_atom_site_label\n_atom_site_type_symbol\n_atom_site_fract_x\n_atom_site_fract_y\n_atom_site_fract_z\n_atom_site_occupancy\nC1 C 0 0 0 ${occupancy}\n`;
  it("opens again a structure with a chemical name of more than 200 characters", () => {
    // Real case, COD 7039099.
    const structure = parseCif(cif("tris(methyl)".repeat(30), "1"), "long.cif");
    expect(structure.name.length).toBeGreaterThan(200);
    expect(parseProject(serializeProject(structure)).name).toBe(structure.name);
  });
  it("opens again a structure with an occupancy slightly over one", () => {
    // Real case, COD 9001618.
    const structure = parseCif(cif("mineral", "1.01"), "over.cif");
    expect(parseProject(serializeProject(structure)).sites).toEqual(structure.sites);
  });
});
