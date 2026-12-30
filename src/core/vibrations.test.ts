import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseQcOutput } from "./qcOutput";
import type { Vec3 } from "./structure";
import { bestRotation, infraredSpectrum, parseVibrations, scaledDisplacements, vibrationsFit } from "./vibrations";

const orcaText = readFileSync("fixtures/synthetic-orca-freq.out", "utf8");
const gaussianText = readFileSync("fixtures/synthetic-gaussian-freq.log", "utf8");

describe("vibrations", () => {
  it("reads ORCA frequencies, intensities and displacements, without translations and rotations", () => {
    const vibrations = parseVibrations(orcaText)!;
    expect(vibrations.modes.map((mode) => mode.number)).toEqual([6, 7, 8]);
    expect(vibrations.modes[0]!.frequency).toBeGreaterThan(1500);
    expect(vibrations.modes.every((mode) => mode.intensity! > 0 && mode.vectors!.length === 3)).toBe(true);
    expect(vibrationsFit(vibrations, parseQcOutput(orcaText, "a.out").sites)).toBe(true);
  });

  it("turns Gaussian displacements to the orientation of the structure shown", () => {
    const vibrations = parseVibrations(gaussianText)!;
    const { sites } = parseQcOutput(gaussianText, "a.log");
    expect(vibrationsFit(vibrations, sites)).toBe(true);
    // In both stretches each hydrogen moves along its own O–H bond.
    for (const mode of vibrations.modes.slice(1)) for (const atom of [1, 2]) {
      const bond = sites[atom]!.position.map((value, axis) => value - sites[0]!.position[axis]!);
      const move = mode.vectors![atom]!;
      const cosine = bond.reduce((sum, value, axis) => sum + value * move[axis]!, 0) / Math.hypot(...bond) / Math.hypot(...move);
      expect(Math.abs(cosine)).toBeGreaterThan(0.99);
    }
    parseVibrations(orcaText)!.modes.forEach((mode, index) => {
      expect(vibrations.modes[index]!.frequency).toBeCloseTo(mode.frequency, 2);
      expect(vibrations.modes[index]!.intensity).toBeCloseTo(mode.intensity!, 1);
    });
  });

  it("keeps imaginary frequencies and tolerates missing parts", () => {
    const saddle = orcaText.replace(/6:\s+\d+\.\d+ cm\*\*-1/, "6:    -512.30 cm**-1  ***imaginary mode***").replace(/^ {2}6:.*\n/m, "");
    const mode = parseVibrations(saddle)!.modes[0]!;
    expect(mode.frequency).toBe(-512.3);
    expect(mode.intensity).toBeUndefined();
    const cut = parseVibrations(orcaText.slice(0, orcaText.indexOf("NORMAL MODES") + 300))!;
    expect(cut.modes).toHaveLength(3);
    expect(cut.modes[0]!.vectors).toBeUndefined();
    expect(parseVibrations("nothing here")).toBeUndefined();
    // A ghost atom has rows in the modes but is not in the structure.
    expect(parseVibrations(orcaText.replace(/^ {2}H {2}/m, "  H: "))!.modes[0]!.vectors).toBeUndefined();
  });

  it("uses the last calculation of an output with several", () => {
    const first = orcaText.replace(/6:\s+\d+\.\d+ cm/, "6:     999.00 cm");
    expect(parseVibrations(first + orcaText)!.modes[0]!.frequency).toBeGreaterThan(1500);
    const earlier = gaussianText.replace(/Frequencies --\s+\d+\.\d+/, "Frequencies --    999.0000");
    expect(parseVibrations(earlier + gaussianText)!.modes).toHaveLength(3);
    expect(parseVibrations(earlier + gaussianText)!.modes[0]!.frequency).toBeGreaterThan(1500);
  });

  it("finds the rotation between two orientations, also for planar and linear molecules", () => {
    const [c, s] = [Math.cos(2.5), Math.sin(2.5)];
    const turned = ([x, y, z]: Vec3): Vec3 => [c * x - s * z + 3, y - 1, s * x + c * z];
    for (const points of [[[1, 0, 0], [0, 2, 0], [0, 0, 3], [1, 1, 1]], [[1, 0, 0], [0, 2, 0], [-1, -1, 0]], [[0, 0, 0], [0, 1, 1], [0, 2.5, 2.5]]] as Vec3[][]) {
      const rotate = bestRotation(points, points.map(turned));
      const edge = points[1]!.map((value, axis) => value - points[0]![axis]!) as unknown as Vec3;
      const [p, q] = [turned(points[1]!), turned(points[0]!)];
      rotate(edge).forEach((value, axis) => expect(value).toBeCloseTo(p[axis]! - q[axis]!, 8));
    }
  });

  it("scales displacements and draws bands of the requested width", () => {
    const { modes } = parseVibrations(orcaText)!;
    expect(Math.max(...scaledDisplacements(modes[0]!, 0.4)!.map((vector) => Math.hypot(...vector)))).toBeCloseTo(0.4, 10);
    const { x, y } = infraredSpectrum([{ number: 1, frequency: 1000, intensity: 5 }, { number: 0, frequency: -300, intensity: 50 }], 0, 2000, 40, 0.95);
    const above = [...x].filter((_, index) => y[index]! >= 50 - 1e-9);
    expect([above[0], above[above.length - 1]]).toEqual([930, 970]);
  });
});
