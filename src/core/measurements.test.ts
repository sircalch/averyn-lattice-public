import { describe, expect, it } from "vitest";
import { angleDegrees, dihedralDegrees, distanceAngstrom, minimumImageAngleDegrees, minimumImageDihedralDegrees, minimumImageDisplacement, minimumImageDistanceAngstrom, nearestChain } from "./measurements";
import { cellFromParameters } from "./structure";

describe("Cartesian geometry measurements", () => {
  it("measures direct distances in angstroms without periodic wrapping", () => {
    expect(distanceAngstrom([0, 0, 0], [1, 2, 2])).toBe(3);
    expect(distanceAngstrom([0, 0, 0], [9, 0, 0])).toBe(9);
  });

  it("measures angles at the middle point and clamps floating-point cosine", () => {
    expect(angleDegrees([1, 0, 0], [0, 0, 0], [0, 1, 0])).toBeCloseTo(90, 12);
    expect(angleDegrees([1, 0, 0], [0, 0, 0], [-1, 0, 0])).toBeCloseTo(180, 12);
  });

  it("rejects an undefined angle with a zero-length arm", () => {
    expect(() => angleDegrees([0, 0, 0], [0, 0, 0], [1, 0, 0])).toThrow(/nonzero vertex arms/i);
  });

  it("measures signed dihedrals, also across the cell boundary, and refuses atoms on a line", () => {
    // Looking down the page (from the second atom to the third), the fourth is a quarter turn clockwise.
    expect(dihedralDegrees([1, 0, 0], [0, 0, 0], [0, 0, 1], [0, 1, 1])).toBeCloseTo(90, 12);
    expect(dihedralDegrees([1, 0, 0], [0, 0, 0], [0, 0, 1], [0, -1, 1])).toBeCloseTo(-90, 12);
    expect(dihedralDegrees([1, 0, 0], [0, 0, 0], [0, 0, 1], [1, 0, 1])).toBeCloseTo(0, 12);
    expect(minimumImageDihedralDegrees([1, 0, 0], [0, 0, 0], [0, 0, 9], [0, 1, 9], cellFromParameters([10, 10, 10], [90, 90, 90]), [true, true, true])).toBeCloseTo(-90, 10);
    expect(() => dihedralDegrees([0, 0, 0], [0, 0, 1], [0, 0, 2], [0, 1, 2])).toThrow(/on a line/);
  });

  it("puts each atom in the image nearest to the one before", () => {
    const cubic = cellFromParameters([10, 10, 10], [90, 90, 90]);
    expect(nearestChain([[9, 0, 0], [1, 0, 0], [1, 9, 0]], cubic, [true, true, true]).map((point) => point.map((value) => Math.round(value * 1e9) / 1e9 + 0))).toEqual([[9, 0, 0], [11, 0, 0], [11, -1, 0]]);
  });

  it("finds the minimum image only along enabled periodic axes", () => {
    const cubic = cellFromParameters([10, 10, 10], [90, 90, 90]);
    expect(minimumImageDistanceAngstrom([0.1, 0, 0], [9.9, 0, 0], cubic, [true, true, true])).toBeCloseTo(0.2, 12);
    expect(minimumImageDistanceAngstrom([0.1, 0, 0], [9.9, 0, 0], cubic, [false, true, true])).toBeCloseTo(9.8, 12);
  });

  it("searches beyond component-wise fractional rounding in a skew cell", () => {
    const gamma = Math.atan2(0.1, 0.99) * (180 / Math.PI);
    const skew = cellFromParameters([1, Math.hypot(0.99, 0.1), 1], [90, 90, gamma]);
    const displacement = minimumImageDisplacement([0, 0, 0], [0.49 + 0.99 * 0.49, 0.1 * 0.49, 0], skew, [true, true, true]);
    expect(Math.hypot(...displacement)).toBeCloseTo(Math.hypot(-0.0149, -0.051), 10);
  });

  it("measures an angle using the nearest periodic image of each arm", () => {
    const cubic = cellFromParameters([10, 10, 10], [90, 90, 90]);
    expect(minimumImageAngleDegrees([9.9, 0, 0], [0.1, 0, 0], [0.1, 0.2, 0], cubic, [true, true, true])).toBeCloseTo(90, 10);
  });

  it("does not wrap a non-periodic displacement component", () => {
    const cell = cellFromParameters([10, 10, 10], [90, 90, 90]);
    const displacement = minimumImageDisplacement([0, 0, 0], [9.9, 9.9, 0], cell, [true, false, false]);
    expect(displacement[0]).toBeCloseTo(-0.1, 12);
    expect(displacement[1]).toBeCloseTo(9.9, 12);
  });

  it("refuses lattice shifts beyond safe integer precision", () => {
    const extreme = cellFromParameters([1e-10, 1e6, 1e6], [90, 90, 90]);
    expect(() => minimumImageDistanceAngstrom([0, 0, 0], [1e6, 0, 0], extreme, [true, true, true])).toThrow(/numeric precision/i);
  });
});
