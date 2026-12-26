import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseCif } from "./cif";
import { setSiteCartesianPosition } from "./editing";
import { parsePdb } from "./pdb";
import { parseXyz } from "./xyz";
import { writeEditedStructure } from "./xyzWriter";

const cif = readFileSync("fixtures/cod-9008678.cif", "utf8");
const displacedCopper = readFileSync("fixtures/fcc-cu-displaced.extxyz", "utf8");

describe("edited XYZ/extXYZ export", () => {
  it("round-trips the four-site Cu geometry used by the ASE/EMT structure pilot", () => {
    const original = parseXyz(displacedCopper, "fcc-cu-displaced.extxyz");
    const output = writeEditedStructure(original);
    const reopened = parseXyz(output.content, output.filename);

    expect(output.format).toBe("extxyz");
    expect(output.filename).toBe("fcc-cu-displaced.extxyz");
    expect(reopened.sites.map((site) => site.element)).toEqual(["Cu", "Cu", "Cu", "Cu"]);
    expect(reopened.sites.map((site) => site.position)).toEqual(original.sites.map((site) => site.position));
    expect(reopened.cell?.vectors).toEqual(original.cell?.vectors);
    expect(reopened.pbc).toEqual([true, true, true]);
    expect(reopened.cell?.volume).toBeCloseTo(46.656, 12);
  });

  it("round-trips edited Cartesian sites, lattice and PBC while reporting CIF metadata loss", () => {
    const original = parseCif(cif, "halite.cif");
    const edited = setSiteCartesianPosition(original, original.sites[0]!.id, [1.23456789012345, -2, 3]);
    const output = writeEditedStructure(edited);
    const reopened = parseXyz(output.content, output.filename);
    expect(output.format).toBe("extxyz");
    expect(output.filename).toBe("Halite.extxyz");
    expect(output.content).toContain('comment="Halite"');
    expect(output.content).toContain('source="halite.cif"');
    expect(reopened.name).toBe("Halite");
    expect(reopened.sites.map((site) => site.position)).toEqual(edited.sites.map((site) => site.position));
    expect(reopened.sites.map((site) => site.element)).toEqual(edited.sites.map((site) => site.element));
    expect(reopened.cell?.vectors).toEqual(edited.cell?.vectors);
    expect(reopened.pbc).toEqual(edited.pbc);
    expect(output.losses.join(" ")).toMatch(/symmetry operators/i);
    expect(edited.sourceText).toBe(cif);
  });

  it("writes a nonperiodic molecule as XYZ without fabricating a cell", () => {
    const molecule = parseXyz("2\nwater\nO 0 0 0\nH 0.9 0 0\n", "water.xyz");
    const output = writeEditedStructure(molecule);
    const reopened = parseXyz(output.content);
    expect(output.format).toBe("xyz");
    expect(output.filename).toBe("water.xyz");
    // ASE treats a bare "Lattice" word on this line as the cell key, so it must stay quoted.
    expect(output.content.split("\n")[1]).toBe('source="water.xyz" generator="Averyn Lattice"');
    expect(reopened.name).toBe("structure.xyz");
    expect(reopened.cell).toBeUndefined();
    expect(reopened.pbc).toEqual([false, false, false]);
    expect(reopened.sites).toHaveLength(2);
  });

  it("reports explicit PDB connectivity as lost in derived XYZ", () => {
    const pdb = readFileSync("fixtures/pdb-water.pdb", "utf8");
    const output = writeEditedStructure(parsePdb(pdb));
    expect(output.losses.join(" ")).toMatch(/Explicit atom connections and molecular bond orders are not represented/i);
  });

  it("reports explicit isotope mass numbers as lost in derived XYZ", () => {
    const molecule = parseXyz("1\nwater\nH 0 0 0\n", "water.xyz");
    const labeled = { ...molecule, sites: [{ ...molecule.sites[0]!, isotopeMassNumber: 2 }] };
    const output = writeEditedStructure(labeled);
    expect(output.losses.join(" ")).toMatch(/isotope mass numbers are not represented/i);
  });
});
