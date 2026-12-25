import { describe, expect, it } from "vitest";
import { parseCif } from "./cif";
import { projectStructure } from "./viewportProjection";
import { parsePdb } from "./pdb";
import { parseMolfile } from "./mol";
import { readFileSync } from "node:fs";

const cif = readFileSync("fixtures/cod-9008678.cif", "utf8");

describe("structure viewport projection", () => {
  it("produces finite projected atoms and all twelve unit-cell edges", () => {
    const projection = projectStructure(parseCif(cif), 700, 480);
    expect(projection.atoms).toHaveLength(8);
    expect(projection.cellEdges).toHaveLength(12);
    expect(projection.atoms.every((atom) => [atom.x, atom.y, atom.depth, atom.radius].every(Number.isFinite))).toBe(true);
  });

  it("projects only explicitly declared connection pairs", () => {
    const pdb = readFileSync("fixtures/pdb-water.pdb", "utf8");
    const projection = projectStructure(parsePdb(pdb), 700, 480);
    expect(projection.connectionEdges).toHaveLength(2);
    const unconnected = projectStructure(parseCif(cif), 700, 480);
    expect(unconnected.connectionEdges).toHaveLength(0);
  });

  it("retains explicit CTfile bond order in the display projection", () => {
    const mol = readFileSync("fixtures/hydronium.mol", "utf8");
    const projection = projectStructure(parseMolfile(mol, "hydronium.mol"), 700, 480);
    expect(projection.connectionEdges.map((edge) => edge.bondOrder)).toEqual([1, 1, 1]);
  });

  it("changes only atom glyph size across visual representations", () => {
    const structure = parseCif(cif);
    const spheres = projectStructure(structure, 700, 480);
    const sticks = projectStructure(structure, 700, 480, 0.72, -0.48, 1, 0, 0, "ball-and-stick");
    const wire = projectStructure(structure, 700, 480, 0.72, -0.48, 1, 0, 0, "wireframe");
    expect(sticks.atoms[0]!.radius).toBeCloseTo(spheres.atoms[0]!.radius * 0.55);
    expect(wire.atoms[0]!.radius).toBeCloseTo(spheres.atoms[0]!.radius * 0.34);
    expect(sticks.atoms.map(({ x, y, depth }) => [x, y, depth])).toEqual(spheres.atoms.map(({ x, y, depth }) => [x, y, depth]));
    expect(sticks.connectionEdges).toEqual(spheres.connectionEdges);
  });

  it("pans the projection by an exact screen-space offset without changing geometry", () => {
    const structure = parseCif(cif);
    const centered = projectStructure(structure, 700, 480);
    const shifted = projectStructure(structure, 700, 480, 0.72, -0.48, 1, 31, -17);
    centered.atoms.forEach((atom, index) => {
      expect(shifted.atoms[index]!.x - atom.x).toBeCloseTo(31, 10);
      expect(shifted.atoms[index]!.y - atom.y).toBeCloseTo(-17, 10);
      expect(shifted.atoms[index]!.depth).toBe(atom.depth);
    });
  });
});
