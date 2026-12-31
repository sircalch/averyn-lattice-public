import { describe, expect, it } from "vitest";
import { parseCif } from "./cif";
import { mainAlternative, orderedChoice, possibleBonds, readDisorder } from "./disorder";
import { readDisplacements } from "./displacements";
import { applyStructureOperation, keepMainAlternative, translateSites } from "./editing";
import { writePeriodicInput } from "./inputWriter";
import { parseProject, serializeProject } from "./project";

const cif = (rows: readonly string[], operators = "x,y,z") => `data_t
_cell_length_a 10
_cell_length_b 10
_cell_length_c 10
_cell_angle_alpha 90
_cell_angle_beta 90
_cell_angle_gamma 90
loop_
_symmetry_equiv_pos_as_xyz
${operators}
loop_
_atom_site_label
_atom_site_type_symbol
_atom_site_fract_x
_atom_site_fract_y
_atom_site_fract_z
_atom_site_occupancy
_atom_site_disorder_assembly
_atom_site_disorder_group
${rows.join("\n")}
`;
const read = (rows: readonly string[], operators?: string) => {
  const structure = parseCif(cif(rows, operators));
  const disorder = readDisorder(structure)!;
  const label = new Map(structure.sites.map((site) => [site.id, site.label]));
  return {
    structure, disorder,
    bonds: possibleBonds(structure, disorder).map(([a, b]) => `${a.label}-${b.label}`),
    main: () => [...mainAlternative(structure, disorder)].map((id) => label.get(id)),
  };
};
const chain = [
  "C1 C 0.5 0.5 0.5 1 . .",
  "O1A O 0.62 0.55 0.5 0.4 A 1", "C2A C 0.70 0.45 0.5 0.4 A 1",
  "O1B O 0.62 0.45 0.5 0.6 A 2", "C2B C 0.70 0.55 0.5 0.6 A 2",
];

describe("disordered positions", () => {
  it("does not bond one alternative to the other", () => {
    expect(read(chain).bonds).toEqual(["C1-O1A", "C1-O1B", "O1A-C2A", "O1B-C2B"]);
  });
  it("keeps the most occupied alternative as a whole", () => {
    expect(read(chain).main()).toEqual(["C1", "O1B", "C2B"]);
  });
  it("keeps atoms that must coexist although the file numbers their groups differently", () => {
    // Real case, COD 1564688: a CF3 group whose fluorines carry the wrong group numbers.
    const { main } = read([
      "C1 C 0.5 0.5 0.5 1 . .",
      "F1 F 0.63 0.50 0.5 0.46 A 1", "F1A F 0.62 0.55 0.5 0.54 A 2",
      "F2 F 0.43 0.61 0.5 0.46 A 2", "F2A F 0.40 0.59 0.5 0.54 A 3",
    ]);
    expect(main()).toEqual(["C1", "F1A", "F2A"]);
  });
  it("chooses together the atoms of one group that only ordered atoms connect", () => {
    // Real case, COD 7022486: N and C–F alternate in a ring, and the fluorine was kept without its carbon.
    const { main } = read([
      "C1 C 0.5 0.5 0.5 1 . .", "C2 C 0.62 0.5 0.5 1 . .", "C3 C 0.74 0.5 0.5 1 . .",
      "N1 N 0.37 0.5 0.5 0.5 A 1", "C4 C 0.37 0.5 0.5 0.5 A 2",
      "F1 F 0.87 0.5 0.5 0.5 A 2", "H1 H 0.83 0.5 0.5 0.5 B 2",
    ]);
    expect(main()).toEqual(["C1", "C2", "C3", "N1", "H1"]);
  });
  it("keeps one orientation of a molecule on an inversion centre, even if its group is not negative", () => {
    // Real case, COD 7003191: ethanol with its methyl carbon on the centre, which was left with eight neighbours.
    const { main } = read([
      "C34 C 0.5 0.5 0.5 1 . .", "C33 C 0.65 0.5 0.5 0.5 C 3", "O8 O 0.70 0.63 0.5 0.5 C 3",
      "H34A H 0.467 0.592 0.5 0.5 C 3", "H34B H 0.467 0.454 0.58 0.5 C 3", "H34C H 0.467 0.454 0.42 0.5 C 3",
    ], "x,y,z\n-x,-y,-z");
    expect(main()).toEqual(["C34", "C33@1", "O8@1", "H34A@1", "H34B@1", "H34C@1"]);
  });
  it("keeps one of two atoms at the same place, even if the file puts them in one group", () => {
    // Real case, COD 4082977: Br and Cl share a position in group 1.
    const { main } = read(["Cu1 Cu 0.5 0.5 0.5 1 . .", "Br1 Br 0.72 0.5 0.5 0.2 A 1", "Cl1 Cl 0.72 0.5 0.5 0.8 A 1"]);
    expect(main()).toEqual(["Cu1", "Cl1"]);
  });
  it("keeps one of the two copies that symmetry puts on each other", () => {
    // A negative group: a C–O across an inversion centre, present in one direction at a time.
    const { bonds, main } = read(["C1 C 0.54 0.5 0.5 0.5 A -1", "O1 O 0.42 0.51 0.5 0.5 A -1"], "x,y,z\n-x,-y,-z");
    expect(bonds.map((bond) => bond.split("-").sort().join("-"))).toEqual(["C1@1-O1@1", "C1@2-O1@2"]);
    expect(main()).toEqual(["C1@1", "O1@1"]);
  });
  it("leaves out bonds between undeclared partial positions that are too close", () => {
    const structure = parseCif(cif(["O1 O 0.5 0.5 0.5 0.5 . .", "O2 O 0.56 0.5 0.5 0.5 . .", "H1 H 0.41 0.5 0.5 1 . ."]));
    expect(readDisorder(structure)).toBeUndefined();
    expect(possibleBonds(structure, undefined).map(([a, b]) => `${a.label}-${b.label}`)).toEqual(["H1-O1"]);
  });
  it("does not use the declaration once the structure is edited", () => {
    const { structure } = read(chain);
    expect(readDisorder(translateSites(structure, [structure.sites[0]!.id], [0.1, 0, 0]))).toBeUndefined();
  });
});

describe("ordered structure from the main position", () => {
  const settings = { task: "energy", cutoff: 50, spacing: 0.5, metal: false, spin: false } as const;
  const order = (rows: readonly string[]) => {
    const { structure, disorder } = read(rows);
    const choice = orderedChoice(structure, disorder)!;
    return { structure, choice, ordered: keepMainAlternative(structure, choice.removedIds, choice.completedIds) };
  };
  it("leaves whole atoms that can be calculated, without moving them", () => {
    const { structure, choice, ordered } = order(chain);
    expect(ordered.sites.map((site) => [site.label, site.occupancy ?? 1])).toEqual([["C1", 1], ["O1B", 1], ["C2B", 1]]);
    for (const site of ordered.sites) expect(site.position).toEqual(structure.sites.find(({ id }) => id === site.id)!.position);
    expect(choice.changes).toEqual([]);
    expect(() => writePeriodicInput(structure, "espresso", settings)).toThrow(/partially occupied/i);
    expect(writePeriodicInput(ordered, "espresso", settings)[0]!.content).toContain("nat = 3");
  });
  it("can be undone and redone exactly", () => {
    const { structure, ordered } = order(chain);
    const operation = ordered.operations![0]!;
    const back = applyStructureOperation(ordered, operation, "reverse");
    expect(back.sites).toEqual(structure.sites);
    expect(applyStructureOperation(back, operation, "forward").sites).toEqual(ordered.sites);
    expect(() => applyStructureOperation(ordered, operation, "forward")).toThrow(/does not match/);
  });
  it("is kept in the project, which only then needs the new version", () => {
    const { structure, ordered } = order(chain);
    expect(JSON.parse(serializeProject(structure)).schemaVersion).toBe(5);
    const saved = JSON.parse(serializeProject(ordered));
    expect(saved.schemaVersion).toBe(6);
    expect(parseProject(JSON.stringify(saved)).sites).toEqual(ordered.sites);
    expect(() => parseProject(JSON.stringify({ ...saved, schemaVersion: 5 }))).toThrow(/version 6/);
    saved.structure.operations[0].removedIds.pop();
    expect(() => parseProject(JSON.stringify(saved))).toThrow(/inconsistent/);
  });
  it("says what changes in the composition, and leaves undeclared partial atoms as they are", () => {
    const { choice, ordered } = order(["C1 C 0.5 0.5 0.5 1 . .", "O1W O 0.1 0.1 0.1 0.3 A 1", "N1 N 0.9 0.9 0.9 0.5 . ."]);
    expect(choice.changes).toEqual([{ element: "O", before: 0.3, after: 1 }]);
    expect(choice.undeclared).toBe(1);
    expect(ordered.sites.map((site) => site.occupancy ?? 1)).toEqual([1, 1, 0.5]);
  });
  it("offers nothing without declared alternatives", () => {
    expect(readDisorder(parseCif(cif(["C1 C 0.5 0.5 0.5 1 . ."])))).toBeUndefined();
  });
  it("keeps the ellipsoids of the atoms that stay", () => {
    const text = `${cif(chain)}loop_
_atom_site_aniso_label
_atom_site_aniso_U_11
_atom_site_aniso_U_22
_atom_site_aniso_U_33
_atom_site_aniso_U_23
_atom_site_aniso_U_13
_atom_site_aniso_U_12
C1 0.02 0.03 0.04 0 0 0
O1B 0.03 0.03 0.05 0 0 0
`;
    const structure = parseCif(text);
    const choice = orderedChoice(structure, readDisorder(structure)!)!;
    const ordered = keepMainAlternative(structure, choice.removedIds, choice.completedIds);
    expect(readDisplacements(ordered)).toEqual(readDisplacements(structure));
    expect(readDisplacements(translateSites(ordered, [ordered.sites[0]!.id], [1, 0, 0]))).toBeUndefined();
  });
});
