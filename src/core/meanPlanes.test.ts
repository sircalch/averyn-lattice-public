import { expect, it } from "vitest";
import { deviationTexts, distanceText, meanPlane, meanPlanePolygons, meanPlanesCsv, planesAngleText } from "./meanPlanes";
import { cellFromParameters, type AtomicSite, type Vec3 } from "./structure";

const site = (id: string, position: Vec3): AtomicSite => ({ id, label: id, element: "C", position });
const loose = (...positions: Vec3[]) => ({ sites: positions.map((position, i) => site(`C${i + 1}`, position)), cell: undefined, pbc: [false, false, false] as const });

it("fits a plane and gives the distance of each atom to it", () => {
  // A square puckered by 0.1 Å up and down: its plane is the middle one.
  const plane = meanPlane(loose([1, 1, 0.1], [-1, 1, -0.1], [-1, -1, 0.1], [1, -1, -0.1]), ["C1", "C2", "C3", "C4"])!;
  expect(Math.abs(plane.normal[2])).toBeCloseTo(1, 9);
  expect(plane.rms).toBeCloseTo(0.1, 9);
  expect(deviationTexts(plane, undefined).map((text) => text.replace("-", ""))).toEqual(["0.100", "0.100", "0.100", "0.100"]);
  expect(plane.deviations[0]! * plane.deviations[1]!).toBeLessThan(0);
});

it("gives angles between planes from 0 to 90 degrees and distances of other atoms", () => {
  const s = loose([0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1.0001], [2, 3, -4]);
  const [floor, wall] = [meanPlane(s, ["C1", "C2", "C3"])!, meanPlane(s, ["C1", "C2", "C4"])!];
  expect(planesAngleText(floor, wall, undefined)).toBe("90.0");
  expect(planesAngleText(floor, floor, undefined)).toBe("0.0");
  expect(distanceText(floor, s.sites[5]!, s, undefined)).toBe("4.000");
  expect(meanPlanesCsv([floor, wall], undefined).split("\n")[4]).toBe("2,C1,0.000,0.0000,90.0");
});

it("refuses too few atoms, atoms on a line and atoms that are gone", () => {
  const s = loose([0, 0, 0], [1, 0, 0], [2, 0, 0.01], [0, 1, 0]);
  expect(meanPlane(s, ["C1", "C2"])).toBeUndefined();
  expect(meanPlane(s, ["C1", "C2", "C3"])).toBeUndefined();
  expect(meanPlane(s, ["C1", "C2", "C9"])).toBeUndefined();
});

it("refuses a tetrahedron, which has several planes as good", () => {
  const s = loose([1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]);
  expect(meanPlane(s, ["C1", "C2", "C3", "C4"])).toBeUndefined();
});

it("puts together a group cut by the cell and draws it where it is whole", () => {
  const cell = cellFromParameters([10, 10, 10], [90, 90, 90]);
  const sites = [site("C1", [9.5, 5, 5]), site("C2", [0.5, 5, 5]), site("C3", [0, 6, 5]), site("C4", [0, 4, 5])];
  const plane = meanPlane({ sites, cell, pbc: [true, true, true] }, ["C1", "C2", "C3", "C4"])!;
  expect(plane.centre.map((value) => Math.round(value * 1e6) / 1e6)).toEqual([10, 5, 5]);
  expect(meanPlanePolygons(plane, sites, (id) => id)).toEqual([]);
  const whole = [site("a", [-0.5, 5, 5]), ...sites.slice(1)];
  const [polygon] = meanPlanePolygons(plane, whole, (id) => id === "a" ? "C1" : id);
  expect(polygon).toHaveLength(4);
  expect(Math.max(...polygon!.map((corner) => Math.abs(corner[0])))).toBeLessThan(2);
});
