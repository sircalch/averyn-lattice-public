import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseMolfile, sdfRecordNames } from "./mol";
import { writeMolfile } from "./molWriter";
import { parseProject, serializeProject } from "./project";
import { applyStructureOperation, changeAtomElement, setAtomBondOrder, setAtomConnection, setSiteFormalCharge, translateSites } from "./editing";
import { parsePdb } from "./pdb";
import { ELEMENT_SYMBOLS } from "./elements";
import { mostCommonIsotopeMassNumber } from "./isotopes";
import { writeEditedStructure } from "./xyzWriter";
import { getPoscarExportLosses } from "./poscarWriter";

const source = readFileSync("fixtures/hydronium.mol", "utf8");
const isotopeWaterSource = readFileSync("fixtures/isotope-water.sdf", "utf8");
const publicMolecules = [
  // These are the unsanitized CTfile bond orders. RDKit's sanitized view
  // normalizes aromatic rings to aromatic bonds, so it is recorded separately.
] as const;

function formulaOf(structure: ReturnType<typeof parseMolfile>): string {
  const counts = new Map<string, number>();
  for (const site of structure.sites) counts.set(site.element, (counts.get(site.element) ?? 0) + 1);
  return [...counts.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([element, count]) => `${element}${count > 1 ? count : ""}`).join("");
}

function bondOrderCounts(structure: ReturnType<typeof parseMolfile>): Record<number, number> {
  return Object.fromEntries([...new Set((structure.connections ?? []).map((edge) => edge.bondOrder).filter((order): order is 1 | 2 | 3 | 4 => order !== undefined))].sort().map((order) => [order, (structure.connections ?? []).filter((edge) => edge.bondOrder === order).length]));
}

function singleAtomMol(element: string, massDifference: number): string {
  const atomRow = `${"0.0000".padStart(10)}${"0.0000".padStart(10)}${"0.0000".padStart(10)} ${element.padStart(3)}${String(massDifference).padStart(2)}${"  0".repeat(10)}`;
  return ["relative isotope", "Codex", "", "  1  0  0  0  0  0            999 V2000", atomRow, "M  END", ""].join("\n");
}

describe("bounded CTfile V2000 molecule support", () => {
  it.each(publicMolecules)("matches the independent RDKit facts for public $filename and survives the local SDF round-trip", ({ filename, formula, atoms, bonds, bondOrders }) => {
    const molecule = parseMolfile(readFileSync(`fixtures/${filename}`, "utf8"), filename, "sdf");
    expect(formulaOf(molecule)).toBe(formula);
    expect(molecule.sites).toHaveLength(atoms);
    expect(molecule.connections).toHaveLength(bonds);
    expect(bondOrderCounts(molecule)).toEqual(bondOrders);
    expect(molecule.sites.every((site) => site.position.every(Number.isFinite))).toBe(true);
    expect(molecule.sites.some((site) => Math.abs(site.position[2]) > 1e-6)).toBe(true);

    const output = writeMolfile(molecule, "sdf");
    const reopened = parseMolfile(output.content, output.filename, "sdf");
    expect(formulaOf(reopened)).toBe(formula);
    expect(reopened.sites).toHaveLength(atoms);
    expect(reopened.connections).toHaveLength(bonds);
    expect(bondOrderCounts(reopened)).toEqual(bondOrders);
    expect(reopened.sdProperties).toEqual(molecule.sdProperties);
    reopened.sites.forEach((site, index) => site.position.forEach((coordinate, axis) => expect(coordinate).toBeCloseTo(molecule.sites[index]!.position[axis]!, 4)));
  });

  it("imports explicit atom identity, Cartesian coordinates, bond order and M CHG formal charge", () => {
    const molecule = parseMolfile(source, "hydronium.mol");
    expect(molecule.format).toBe("mol");
    expect(molecule.sites.map((site) => site.element)).toEqual(["O", "H", "H", "H"]);
    expect(molecule.sites[0]?.formalCharge).toBe(1);
    expect(molecule.connections).toEqual([{ atomA: "mol:1", atomB: "mol:2", bondOrder: 1 }, { atomA: "mol:1", atomB: "mol:3", bondOrder: 1 }, { atomA: "mol:1", atomB: "mol:4", bondOrder: 1 }]);
    expect(molecule.pbc).toEqual([false, false, false]);
  });

  it("preserves V2000 H0-H4 search constraints without treating them as atom counts", () => {
    const sourceText = readFileSync("fixtures/synthetic-hcount-query-v2000.mol", "utf8");
    const molecule = parseMolfile(sourceText, "synthetic-hcount-query-v2000.mol");
    expect(molecule.sites.map((site) => site.hydrogenCountQuery ?? null)).toEqual([0, 1, 4]);
    expect(molecule.sites).toHaveLength(3);
    expect(molecule.warnings.join(" ")).toMatch(/H-count query H0 is retained as a search constraint; it does not add or count hydrogen atoms/i);

    const translated = translateSites(molecule, molecule.sites.map((site) => site.id), [0.25, 0, 0]);
    const reopened = parseProject(serializeProject(translated));
    expect(JSON.parse(serializeProject(reopened)).schemaVersion).toBe(5);
    expect(reopened.sites.map((site) => site.hydrogenCountQuery ?? null)).toEqual([0, 1, 4]);
    expect(applyStructureOperation(reopened, reopened.operations!.at(-1)!, "reverse").sites.map((site) => site.hydrogenCountQuery ?? null)).toEqual([0, 1, 4]);

    const output = writeMolfile(reopened, "sdf");
    expect(output.content.split(/\r?\n/).slice(4, 7).map((line) => line.slice(42, 45))).toEqual(["  1", "  2", "  5"]);
    const roundTrip = parseMolfile(output.content, output.filename, "sdf");
    expect(roundTrip.sites.map((site) => site.hydrogenCountQuery ?? null)).toEqual([0, 1, 4]);

    const v3WithNewField = JSON.parse(serializeProject(molecule)) as { schemaVersion: number };
    v3WithNewField.schemaVersion = 3;
    expect(() => parseProject(JSON.stringify(v3WithNewField))).toThrow(/hydrogen-count query requires project schema version 4/i);
    const invalidProjectQuery = JSON.parse(serializeProject(molecule)) as { structure: { sites: Array<Record<string, unknown>> } };
    invalidProjectQuery.structure.sites[0]!.hydrogenCountQuery = 5;
    expect(() => parseProject(JSON.stringify(invalidProjectQuery))).toThrow(/integer from H0 to H4/i);
    const wrongSourceFormat = JSON.parse(serializeProject(molecule)) as { structure: { format: string } };
    wrongSourceFormat.structure.format = "xyz";
    expect(() => parseProject(JSON.stringify(wrongSourceFormat))).toThrow(/valid only on MOL\/SDF/i);
    const invalidCode = sourceText.split(/\r?\n/);
    invalidCode[4] = `${invalidCode[4]!.slice(0, 42)}  6${invalidCode[4]!.slice(45)}`;
    expect(() => parseMolfile(invalidCode.join("\n"), "invalid-hcount-query.mol")).toThrow(/unsupported hydrogen-count query code/i);

    expect(writeEditedStructure(molecule).losses.join(" ")).toMatch(/H-count query constraints are not represented in XYZ/i);
    expect(getPoscarExportLosses(molecule).join(" ")).toMatch(/H-count query constraints are not represented in POSCAR/i);
  });

  it("rejects clear over-coordination in a bounded valence subset and accepts valid charged/aromatic cases", () => {
    const methane = parseMolfile(readFileSync("fixtures/synthetic-methane-v2000.mol", "utf8"));
    expect(formulaOf(methane)).toBe("CH4");
    expect(methane.connections).toHaveLength(4);

    const aromatic = parseMolfile(readFileSync("fixtures/synthetic-aromatic-benzene-v2000.mol", "utf8"));
    expect(formulaOf(aromatic)).toBe("C6H6");
    expect(bondOrderCounts(aromatic)).toEqual({ 1: 6, 4: 6 });
    expect(parseMolfile(source, "hydronium.mol").sites[0]?.formalCharge).toBe(1);
    expect(formulaOf(parseMolfile(readFileSync("fixtures/synthetic-hydroxide-v2000.mol", "utf8")))).toBe("HO");
    expect(formulaOf(parseMolfile(readFileSync("fixtures/synthetic-hydrogen-fluoride-v2000.mol", "utf8")))).toBe("FH");
    for (const fixture of [
      "synthetic-ammonia-v2000.mol",
      "synthetic-ammonium-v2000.mol",
      "synthetic-amide-v2000.mol",
      "synthetic-phosphorus-pentafluoride-v2000.mol",
      "synthetic-phosphonium-v2000.mol",
      "synthetic-hexafluorophosphate-v2000.mol",
      "synthetic-sulfur-hexafluoride-v2000.mol",
      "synthetic-pentafluorosulfur-cation-v2000.mol",
      "synthetic-pentafluorosulfur-anion-v2000.mol",
    ]) {
      expect(() => parseMolfile(readFileSync(`fixtures/${fixture}`, "utf8")), fixture).not.toThrow();
    }

    expect(() => parseMolfile(readFileSync("fixtures/synthetic-overvalent-carbon-v2000.mol", "utf8")))
      .toThrow(/atom 1 \(C\) has explicit bond-order sum 5, above the supported maximum 4/i);
    expect(() => parseMolfile(readFileSync("fixtures/synthetic-neutral-trivalent-oxygen-v2000.sdf", "utf8"), "synthetic-neutral-trivalent-oxygen-v2000.sdf", "sdf"))
      .toThrow(/atom 1 \(O\) has explicit bond-order sum 3, above the supported maximum 2/i);
    expect(() => parseMolfile(readFileSync("fixtures/synthetic-overbound-hydrogen-v2000.mol", "utf8")))
      .toThrow(/atom 1 \(H\) has explicit bond-order sum 2, above the supported maximum 1/i);
    expect(() => parseMolfile(readFileSync("fixtures/synthetic-overvalent-anionic-oxygen-v2000.mol", "utf8")))
      .toThrow(/atom 1 \(O\) has explicit bond-order sum 2, above the supported maximum 1/i);
    expect(() => parseMolfile(readFileSync("fixtures/synthetic-overbound-fluorine-v2000.mol", "utf8")))
      .toThrow(/atom 1 \(F\) has explicit bond-order sum 2, above the supported maximum 1/i);
    for (const [fixture, element, sum, maximum] of [
      ["synthetic-overvalent-neutral-nitrogen-v2000.mol", "N", 4, 3],
      ["synthetic-overvalent-cationic-nitrogen-v2000.mol", "N", 5, 4],
      ["synthetic-overvalent-anionic-nitrogen-v2000.mol", "N", 3, 2],
      ["synthetic-overvalent-neutral-phosphorus-v2000.mol", "P", 6, 5],
      ["synthetic-overvalent-cationic-phosphorus-v2000.mol", "P", 5, 4],
      ["synthetic-overvalent-anionic-phosphorus-v2000.mol", "P", 7, 6],
      ["synthetic-overvalent-neutral-sulfur-v2000.mol", "S", 7, 6],
      ["synthetic-overvalent-cationic-sulfur-v2000.mol", "S", 6, 5],
      ["synthetic-overvalent-anionic-sulfur-v2000.mol", "S", 6, 5],
    ] as const) {
      expect(() => parseMolfile(readFileSync(`fixtures/${fixture}`, "utf8")), fixture)
        .toThrow(new RegExp(`atom 1 \\(${element}\\) has explicit bond-order sum ${sum}, above the supported maximum ${maximum}`, "i"));
    }
  });

  it("round-trips formal charge and bond order through V2000 output and native projects", () => {
    const molecule = parseMolfile(source, "hydronium.mol");
    const output = writeMolfile(molecule);
    const reparsed = parseMolfile(output.content, output.filename);
    expect(reparsed.sites.map((site) => site.formalCharge ?? 0)).toEqual([1, 0, 0, 0]);
    expect(reparsed.connections).toEqual(molecule.connections);
    const project = parseProject(serializeProject(molecule));
    expect(project.sites).toEqual(molecule.sites);
    expect(project.connections).toEqual(molecule.connections);
    const sdf = writeMolfile(molecule, "sdf");
    expect(sdf.content.endsWith("$$$$\n")).toBe(true);
    expect(parseMolfile(sdf.content, sdf.filename, "sdf").connections).toEqual(molecule.connections);
  });

  it("preserves absolute M ISO mass numbers through parsing, native projects, and MOL/SDF output", () => {
    const molecule = parseMolfile(isotopeWaterSource, "isotope-water.sdf", "sdf");
    expect(molecule.sites.map((site) => site.isotopeMassNumber ?? null)).toEqual([null, 2, 2]);
    expect(molecule.warnings.join(" ")).not.toMatch(/isotope identity is not modeled/i);

    const reopenedProject = parseProject(serializeProject(molecule));
    expect(reopenedProject.sites).toEqual(molecule.sites);
    const projectWithImpossibleIsotope = JSON.parse(serializeProject(molecule)) as { structure: { sites: Array<Record<string, unknown>> } };
    projectWithImpossibleIsotope.structure.sites[1]!.isotopeMassNumber = 0;
    expect(() => parseProject(JSON.stringify(projectWithImpossibleIsotope))).toThrow(/isotope mass number is invalid/i);
    expect(() => changeAtomElement(molecule, "mol:2", "C")).toThrow(/isotope identity cannot be discarded/i);

    for (const format of ["mol", "sdf"] as const) {
      const output = writeMolfile(molecule, format);
      expect(output.content).toContain("M  ISO  2   2   2   3   2");
      expect(output.losses.join(" ")).not.toMatch(/isotopes? (?:are )?omitted/i);
      const roundTrip = parseMolfile(output.content, output.filename, format);
      expect(roundTrip.sites.map((site) => site.isotopeMassNumber ?? null)).toEqual([null, 2, 2]);
    }

    const conflictingAtomRows = isotopeWaterSource.split(/\r?\n/);
    conflictingAtomRows[5] = `${conflictingAtomRows[5]!.slice(0, 34)} 2${conflictingAtomRows[5]!.slice(36)}`;
    expect(parseMolfile(conflictingAtomRows.join("\n"), "overridden-isotope.sdf", "sdf").sites[1]?.isotopeMassNumber).toBe(2);
    const relativeAtomRows = isotopeWaterSource.split(/\r?\n/);
    relativeAtomRows[5] = `${relativeAtomRows[5]!.slice(0, 34)} 1${relativeAtomRows[5]!.slice(36)}`;
    const withoutAbsoluteOverride = relativeAtomRows.filter((line) => !line.startsWith("M  ISO")).join("\n");
    const relative = parseMolfile(withoutAbsoluteOverride, "relative-isotope.sdf", "sdf");
    expect(relative.sites[1]?.isotopeMassNumber).toBe(2);
    expect(writeMolfile(relative, "sdf").content).toContain("M  ISO  1   2   2");
    expect(() => parseMolfile(isotopeWaterSource.replace("M  ISO  2   2   2   3   2", "M  ISO  2   2   0   3   2"), "invalid-isotope.sdf", "sdf")).toThrow(/M ISO entry is invalid/i);
  });

  it("resolves relative isotope mass differences for all elements and rejects impossible results", () => {
    for (const element of ELEMENT_SYMBOLS) {
      const baseline = mostCommonIsotopeMassNumber(element);
      expect(baseline).toBeDefined();
      const parsed = parseMolfile(singleAtomMol(element, 1), `${element}-relative.mol`, "mol");
      expect(parsed.sites[0]?.isotopeMassNumber).toBe(baseline! + 1);
    }

    expect(parseMolfile(singleAtomMol("C", 1), "carbon-13.mol", "mol").sites[0]?.isotopeMassNumber).toBe(13);
    expect(parseMolfile(singleAtomMol("Cl", 2), "chlorine-37.mol", "mol").sites[0]?.isotopeMassNumber).toBe(37);
    expect(parseMolfile(singleAtomMol("Ni", -1), "nickel-57.mol", "mol").sites[0]?.isotopeMassNumber).toBe(57);
    expect(() => parseMolfile(singleAtomMol("H", -1), "impossible-hydrogen.mol", "mol")).toThrow(/resolves to invalid isotope mass number 0/i);
  });


  it("warns on unsupported SDF headers and rejects property-record injection in native data", () => {
    const sdf = isotopeWaterSource.replace("$$$$", ">  <field-name-with-hyphen>\nvalue\n\n$$$$");
    const parsed = parseMolfile(sdf, "unsupported-field.sdf", "sdf");
    expect(parsed.sdProperties).toEqual([{ name: "SOURCE", value: "Synthetic local fixture for explicit isotope-mass preservation." }]);
    expect(parsed.warnings.join(" ")).toMatch(/outside the supported/i);
    const injected = { ...parsed, sdProperties: [{ name: "SAFE", value: "ok\n$$$$" }] };
    expect(() => writeMolfile(injected, "sdf")).toThrow(/invalid or oversized value/i);
  });

  it("restores a typed connection exactly when the user removes then undoes it", () => {
    const molecule = parseMolfile(source, "hydronium.mol");
    const changed = setAtomConnection(molecule, "mol:1", "mol:2", false);
    const restored = applyStructureOperation(changed, changed.operations!.at(-1)!, "reverse");
    expect(restored.connections).toEqual(molecule.connections);
  });

  it("edits explicit bond orders and formal charges with replayable undo/redo", () => {
    const molecule = parseMolfile(readFileSync("fixtures/implicit-h-dimethylamine-v2000.mol", "utf8"));
    const nitrogen = molecule.sites.find((site) => site.element === "N")!;
    const carbon = molecule.sites.find((site) => site.element === "C")!;
    const pairChanged = setAtomBondOrder(molecule, nitrogen.id, carbon.id, 2);
    expect(pairChanged.connections?.find((edge) => edge.atomA === nitrogen.id || edge.atomB === nitrogen.id)?.bondOrder).toBe(2);
    const pairUndone = applyStructureOperation(pairChanged, pairChanged.operations!.at(-1)!, "reverse");
    expect(pairUndone.connections).toEqual(molecule.connections);
    const chargedBase = parseMolfile(source, "hydronium.mol");
    const charged = setSiteFormalCharge(chargedBase, "mol:1", 2);
    expect(charged.sites[0]?.formalCharge).toBe(2);
    const reopened = parseProject(serializeProject(charged));
    expect(reopened.sites[0]?.formalCharge).toBe(2);
    const undone = applyStructureOperation(reopened, reopened.operations!.at(-1)!, "reverse");
    expect(undone.sites[0]?.formalCharge).toBe(1);
    const redone = applyStructureOperation(undone, reopened.operations!.at(-1)!, "forward");
    expect(redone.sites[0]?.formalCharge).toBe(2);
    expect(() => setSiteFormalCharge(molecule, "mol:1", 1.5)).toThrow(/integer/i);
  });

  it("allows explicit typed-bond creation but will not assign order to PDB CONECT edges", () => {
    const molecule = parseMolfile(readFileSync("fixtures/implicit-h-dimethylamine-v2000.mol", "utf8"));
    const carbons = molecule.sites.filter((site) => site.element === "C");
    const typed = setAtomConnection(molecule, carbons[0]!.id, carbons[1]!.id, true, 1);
    expect(typed.connections?.find((edge) => edge.atomA === [carbons[0]!.id, carbons[1]!.id].sort()[0] && edge.atomB === [carbons[0]!.id, carbons[1]!.id].sort()[1])?.bondOrder).toBe(1);
    const pdb = parsePdb(readFileSync("fixtures/pdb-water.pdb", "utf8"));
    const edge = pdb.connections![0]!;
    expect(() => setAtomBondOrder(pdb, edge.atomA, edge.atomB, 2)).toThrow(/explicit molecular bond type/i);
  });

  it("opens stereo marks with a notice and fails closed for query bond orders and malformed endpoints", () => {
    expect(() => parseMolfile(source.replace("V2000", "V3000"), "x.mol")).toThrow(/fewer atom or bond rows/i);
    const wedged = parseMolfile(readFileSync("fixtures/synthetic-chiral-wedge-v2000.mol", "utf8"), "synthetic-chiral-wedge-v2000.mol");
    expect(wedged.warnings.join(" ")).toMatch(/stereochemistry marks/i);
    expect(() => parseMolfile(source.replace("  1  2  1  0", "  1  2  5  0"), "x.mol")).toThrow(/query bond/i);
    expect(() => parseMolfile(source.replace("  1  2  1  0", "  1  9  1  0"), "x.mol")).toThrow(/endpoint/i);
    const atomRows = source.split("\n");
    atomRows[4] = `${atomRows[4]!.slice(0, 42)}  4${atomRows[4]!.slice(45)}`;
    expect(parseMolfile(atomRows.join("\n"), "hydrogen-count-query.mol").warnings.join(" ")).toMatch(/H-count query H3 is retained as a search constraint/i);
    expect(() => parseMolfile(source.replace("M  CHG  1   1   1", "M  RAD  1   1   2"), "radical.mol")).toThrow(/radical/i);
    expect(() => parseMolfile(readFileSync("fixtures/synthetic-m-rad-doublet-v2000.mol", "utf8"), "synthetic-m-rad-doublet-v2000.mol")).toThrow(/M RAD/i);
  });

  it("opens the chosen SDF record, says how many there are and refuses untyped-bond export", () => {
    const sdf = `${source}$$$$\nsecond, not readable\n$$$$\n${source.replace(/^.*/, "third")}$$$$\n`;
    expect(sdfRecordNames(sdf).slice(1)).toEqual(["second, not readable", "third"]);
    expect(parseMolfile(sdf, "pair.sdf", "sdf", 2)).toMatchObject({ name: "third", metadata: { record: "3", recordCount: "3" } });
    expect(() => parseMolfile(sdf, "pair.sdf", "sdf", 1)).toThrow(/too short/i);
    const first = parseMolfile(sdf, "pair.sdf", "sdf");
    expect(first.sites).toHaveLength(4);
    expect(first.warnings.some((warning) => warning === "The file has 3 molecules; number 1 is shown.")).toBe(true);
    const pdb = readFileSync("fixtures/pdb-water.pdb", "utf8");
    expect(() => writeMolfile(parsePdb(pdb), "mol")).toThrow(/explicit bond order/i);
  });

  it("reports atom-only exports and rejects coordinates that overflow V2000 fields", () => {
    const molecule = parseMolfile(source, "hydronium.mol");
    const isolated = { ...molecule, connections: [] };
    expect(writeMolfile(isolated).losses.join(" ")).toMatch(/No bonds are inferred/i);
    const oversized = { ...molecule, sites: molecule.sites.map((site, index) => index === 0 ? { ...site, position: [100_000, 0, 0] as const } : site) };
    expect(() => writeMolfile(oversized)).toThrow(/field width/i);
  });
});

describe("V3000 molecules", () => {
  const v3000 = (atoms: readonly string[], bonds: readonly string[], more = "") => `name\n  test\n\n  0  0  0     0  0            999 V3000\nM  V30 BEGIN CTAB\nM  V30 COUNTS ${atoms.length} ${bonds.length} 0 0 0\nM  V30 BEGIN ATOM\n${atoms.map((row) => `M  V30 ${row}\n`).join("")}M  V30 END ATOM\nM  V30 BEGIN BOND\n${bonds.map((row) => `M  V30 ${row}\n`).join("")}M  V30 END BOND\n${more}M  V30 END CTAB\nM  END\n`;
  it("reads atoms with any numbering, continued rows, charges, isotopes and coordination bonds", () => {
    const molecule = parseMolfile(v3000(["10 Cu 0 0 0 0 CHG=2", "7 N 0 0 -\nM  V30 2.0 0 MASS=15 CFG=1", "3 D 0 1 2 0"], ["1 9 7 10", "2 1 7 3 CFG=1"]), "x.mol");
    expect(molecule.sites.map(({ element, position, formalCharge, isotopeMassNumber }) => [element, position, formalCharge, isotopeMassNumber])).toEqual([["Cu", [0, 0, 0], 2, undefined], ["N", [0, 0, 2], undefined, 15], ["H", [0, 1, 2], undefined, 2]]);
    expect(molecule.connections).toEqual([{ atomA: "mol:1", atomB: "mol:2" }, { atomA: "mol:2", atomB: "mol:3", bondOrder: 1 }]);
    expect(molecule.metadata.sourceFormat).toBe("MOL V3000");
    expect(molecule.warnings.filter((text) => /stereochemistry marks|Coordination bonds/.test(text))).toHaveLength(2);
  });
  it("refuses radicals, query atoms, bonds to several atoms and missing rows", () => {
    expect(() => parseMolfile(v3000(["1 C 0 0 0 0 RAD=2"], []), "x.mol")).toThrow(/radical/i);
    expect(() => parseMolfile(v3000(["1 * 0 0 0 0"], []), "x.mol")).toThrow(/unsupported element/i);
    expect(() => parseMolfile(v3000(["1 Fe 0 0 0 0", "2 C 0 0 2 0"], ["1 9 1 2 ENDPTS=(2 1 2) ATTACH=ALL"]), "x.mol")).toThrow(/several atoms at once/i);
    expect(() => parseMolfile(v3000(["1 C 0 0 0 0"], []).replace("COUNTS 1", "COUNTS 2"), "x.mol")).toThrow(/fewer atom/i);
    expect(() => parseMolfile(v3000(["1 C 0 x 0 0"], []), "x.mol")).toThrow(/coordinate is invalid on line 8/);
  });
});
