import { describe, expect, it } from "vitest";
import { cellFromParameters, fractionalToCartesian, type StructureData, type Vec3 } from "./structure";
import { formFactor, parsePattern, powderPeaks, powderProfile, type PowderPeak } from "./powder";

const settings = { wavelength: 1.54056, from: 5, to: 90, displacement: 0 };
function crystal(lengths: Vec3, atoms: readonly (readonly [string, Vec3, number?])[]): StructureData {
  const cell = cellFromParameters(lengths, [90, 90, 90]);
  return {
    sites: atoms.map(([element, fractional, occupancy], index) => ({ id: `${index}`, label: element, element, fractional, position: fractionalToCartesian(fractional, cell), ...(occupancy === undefined ? {} : { occupancy }) })),
    cell, pbc: [true, true, true],
  } as unknown as StructureData;
}
const FCC: Vec3[] = [[0, 0, 0], [0, 0.5, 0.5], [0.5, 0, 0.5], [0.5, 0.5, 0]];
const shifted = (by: number) => FCC.map((point) => point.map((value) => value + by) as unknown as Vec3);
const peaksOf = (structure: StructureData, change = {}) => {
  const result = powderPeaks(structure, { ...settings, ...change });
  if (typeof result === "string") throw new Error(result);
  return result;
};
const names = (peaks: readonly PowderPeak[]) => peaks.map((peak) => peak.hkl);

describe("powder pattern", () => {
  it("counts the electrons at zero angle", () => {
    expect(formFactor("Fe", 0)).toBeCloseTo(26, 1);
    expect(formFactor("O", 0)).toBeCloseTo(8, 1);
  });

  it("gives the known reflections of silicon, with the diamond extinctions", () => {
    const peaks = peaksOf(crystal([5.4307, 5.4307, 5.4307], [...FCC, ...shifted(0.25)].map((point) => ["Si", point] as const)), { to: 100 });
    expect(names(peaks)).toEqual(["1 1 1", "2 2 0", "3 1 1", "4 0 0", "3 3 1", "4 2 2", "5 1 1, 3 3 3"]);
    expect(peaks.map((peak) => peak.multiplicity)).toEqual([8, 12, 24, 6, 24, 24, 32]);
    // Tabulated positions for Cu Kα₁, a = 5.4307 Å.
    [28.44, 47.3, 56.12, 69.13, 76.38, 88.03, 94.95].forEach((angle, index) => expect(Math.abs(peaks[index]!.twoTheta - angle)).toBeLessThan(0.02));
    expect(peaks[0]!.intensity).toBe(100);
  });

  it("depends on occupancy and displacement as theory says", () => {
    const full = crystal([4, 4, 4], [["Cs", [0, 0, 0]], ["Cl", [0.5, 0.5, 0.5]]]);
    const half = crystal([4, 4, 4], [["Cs", [0, 0, 0], 0.5], ["Cs", [0, 0, 0], 0.5], ["Cl", [0.5, 0.5, 0.5]]]);
    peaksOf(half).forEach((peak, index) => expect(peak.intensity).toBeCloseTo(peaksOf(full)[index]!.intensity, 8));
    const [cold, warm] = [peaksOf(full), peaksOf(full, { displacement: 2 })];
    const ratio = (index: number) => warm[index]!.intensity / cold[index]!.intensity;
    const expected = Math.exp(-(1 / cold[5]!.d ** 2 - 1 / cold[1]!.d ** 2));
    expect(ratio(5) / ratio(1)).toBeCloseTo(expected, 8);
  });

  it("does not change with the origin or with a supercell", () => {
    const one = crystal([5.64, 5.64, 5.64], [...FCC.map((point) => ["Na", point] as const), ...shifted(0.5).map((point) => ["Cl", point] as const)]);
    const moved = { ...one, sites: one.sites.map((site) => ({ ...site, position: [site.position[0] + 0.7, site.position[1] - 3, site.position[2] + 11] as Vec3 })) };
    const double = { ...one, cell: cellFromParameters([11.28, 5.64, 5.64], [90, 90, 90]), sites: [...one.sites, ...one.sites.map((site) => ({ ...site, position: [site.position[0] + 5.64, site.position[1], site.position[2]] as Vec3 }))] };
    for (const other of [moved, double]) {
      const peaks = peaksOf(other);
      expect(peaks).toHaveLength(peaksOf(one).length);
      peaksOf(one).forEach((peak, index) => {
        expect(peaks[index]!.twoTheta).toBeCloseTo(peak.twoTheta, 6);
        expect(peaks[index]!.intensity).toBeCloseTo(peak.intensity, 6);
      });
    }
  });

  it("says why it cannot simulate", () => {
    const salt = crystal([4, 4, 4], [["Cs", [0, 0, 0]]]);
    expect(powderPeaks({ ...salt, pbc: [true, true, false] }, settings)).toBe("cell");
    expect(powderPeaks(salt, { ...settings, to: 170 })).toBe("settings");
    expect(powderPeaks(salt, { ...settings, wavelength: NaN })).toBe("settings");
    expect(powderPeaks(crystal([200, 200, 200], Array.from({ length: 60 }, () => ["C", [0, 0, 0]] as const)), settings)).toBe("size");
  });

  it("draws profiles with the requested width", () => {
    const { x, y } = powderProfile([{ hkl: "", d: 1, twoTheta: 50, multiplicity: 1, intensity: 100 }], 40, 60, 0.5);
    const above = [...x].filter((_, index) => y[index]! >= 50);
    expect(above[above.length - 1]! - above[0]!).toBeCloseTo(0.5, 2);
  });

  it("reads measured patterns", () => {
    const rows = Array.from({ length: 12 }, (_, index) => [10 + index * 0.5, 100 + index]);
    const expected = rows.map(([x, y]) => ({ x, y }));
    expect(parsePattern(`# header\n2theta I\n${rows.map((row) => row.join(" ")).join("\n")}`)).toEqual(expected);
    expect(parsePattern(rows.map((row) => row.map((value) => value!.toFixed(2)).join(",")).join("\r\n"))).toEqual(expected);
    expect(parsePattern(rows.map((row) => row.map((value) => value!.toFixed(2).replace(".", ",")).join(";")).join("\n"))).toEqual(expected);
    expect(parsePattern("hello\nworld")).toBeUndefined();
    expect(parsePattern(rows.reverse().map((row) => row.join(" ")).join("\n"))).toBeUndefined();
  });
});
