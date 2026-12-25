import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseCif } from "./cif";
import { setSiteCartesianPosition } from "./editing";
import { parsePoscar } from "./poscar";
import { parseXyz } from "./xyz";
import { writePoscar } from "./poscarWriter";
import { writeEditedStructure } from "./xyzWriter";

const cifText = readFileSync("fixtures/cod-9008678.cif", "utf8");
const aseExtxyzText = readFileSync("fixtures/halite.extxyz", "utf8");

function canonicalSites(sites: readonly { element: string; position: readonly number[] }[]) {
  return sites.map((site) => ({
    element: site.element,
    position: site.position.map((value) => {
      const rounded = Number(value.toFixed(8));
      return Object.is(rounded, -0) ? 0 : rounded;
    }),
  })).sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
}

describe("COD halite cross-format reference round trip", () => {
  it("converts CIF symmetry expansion through ExtXYZ and POSCAR and matches the ASE geometry fixture", () => {
    const source = parseCif(cifText, "cod-9008678.cif");
    const aseReference = parseXyz(aseExtxyzText, "halite.extxyz");
    const extxyz = writeEditedStructure(source);

    expect(source.sites).toHaveLength(8);
    expect(source.sites.filter((site) => site.element === "Na")).toHaveLength(4);
    expect(source.sites.filter((site) => site.element === "Cl")).toHaveLength(4);
    expect(source.sourceText).toBe(cifText);
    expect(extxyz.format).toBe("extxyz");
    expect(extxyz.losses.join(" ")).toMatch(/CIF space-group\/symmetry operators/i);

    const importedExtxyz = parseXyz(extxyz.content, extxyz.filename);
    const poscar = writePoscar(importedExtxyz);
    const reopened = parsePoscar(poscar.content, poscar.filename);

    expect(reopened.sites).toHaveLength(8);
    expect(canonicalSites(reopened.sites)).toEqual(canonicalSites(aseReference.sites));
    reopened.cell?.vectors.flat().forEach((value, index) => {
      expect(Math.abs(value - aseReference.cell!.vectors.flat()[index]!)).toBeLessThanOrEqual(1e-12);
    });
    expect(reopened.cell?.volume).toBeCloseTo(aseReference.cell!.volume, 8);
    expect(reopened.pbc).toEqual([true, true, true]);
    expect(reopened.sourceText).toBe(poscar.content);
  });

  it("preserves a recorded Cartesian edit across ExtXYZ export and POSCAR reimport", () => {
    const original = parseCif(cifText, "cod-9008678.cif");
    const sodium = original.sites.find((site) => site.element === "Na");
    expect(sodium).toBeDefined();
    const editedPosition = [sodium!.position[0] + 0.125, sodium!.position[1] - 0.25, sodium!.position[2] + 0.5] as const;
    const edited = setSiteCartesianPosition(original, sodium!.id, editedPosition);
    const extxyz = writeEditedStructure(edited);
    const poscar = writePoscar(parseXyz(extxyz.content, extxyz.filename));
    const reopened = parsePoscar(poscar.content, poscar.filename);

    expect(canonicalSites(reopened.sites)).toEqual(canonicalSites(edited.sites));
    reopened.cell?.vectors.flat().forEach((value, index) => {
      expect(Math.abs(value - edited.cell!.vectors.flat()[index]!)).toBeLessThanOrEqual(1e-12);
    });
    expect(reopened.cell?.volume).toBeCloseTo(edited.cell!.volume, 10);
    expect(reopened.pbc).toEqual(edited.pbc);
    expect(reopened.sites.filter((site) => site.element === "Na")).toHaveLength(4);
    expect(reopened.sites.filter((site) => site.element === "Cl")).toHaveLength(4);
  });
});
