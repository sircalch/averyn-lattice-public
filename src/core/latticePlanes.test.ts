import { describe, expect, it } from "vitest";
import { braggAngle, directionInPlane, distanceToPlane, planeAngle, planePolygons, planePosition, planeSpacing, readMiller, reciprocalVector } from "./latticePlanes";
import { cellFromParameters, type Vec3 } from "./structure";

const cubic = cellFromParameters([4, 4, 4], [90, 90, 90]);
const triclinic = cellFromParameters([5.1, 6.7, 8.3], [75, 98, 112]);
const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const area = (polygon: readonly Vec3[]) => polygon.slice(1, -1).reduce((sum, point, i) => {
  const [u, v] = [minus(point, polygon[0]!), minus(polygon[i + 2]!, polygon[0]!)];
  return sum + Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
}, 0);

describe("lattice planes", () => {
  it("reads three integers that are not all zero", () => {
    expect(readMiller(["1", "-1", "0"])).toEqual([1, -1, 0]);
    for (const wrong of [["0", "0", "0"], ["1", "", "0"], ["1.5", "0", "0"], ["17", "0", "0"]]) expect(readMiller(wrong)).toBeUndefined();
  });
  it("gives spacings, angles and reflections of a cubic cell", () => {
    expect(planeSpacing(cubic, [1, 1, 1])).toBeCloseTo(4 / Math.sqrt(3), 10);
    expect(planeAngle(cubic, [1, 1, 1], [1, 0, 0])).toBeCloseTo(54.7356, 4);
    expect(planeAngle(cubic, [1, 1, 1], [-1, -1, -1])).toBeCloseTo(0, 10);
    expect(braggAngle(3.1355, 1.54056)).toBeCloseTo(28.44, 2);
    expect(braggAngle(0.7, 1.54056)).toBeUndefined();
  });
  it("cuts the cell in the shapes that are expected", () => {
    const shapes = (hkl: Vec3) => planePolygons(cubic, { hkl }).map((polygon) => polygon.length);
    expect(shapes([1, 0, 0])).toEqual([4, 4]);
    // Those through a corner only are left out.
    expect(shapes([1, 1, 1])).toEqual([3, 3]);
    expect(shapes([1, 1, 0])).toEqual([4]);
    expect(shapes([2, 0, 0])).toEqual([4, 4, 4]);
    expect(planePolygons(cubic, { hkl: [1, 1, 1], at: 1.5 })[0]).toHaveLength(6);
    expect(planePolygons(cubic, { hkl: [1, 1, 1], at: 3.2 })).toEqual([]);
  });
  it("draws polygons that are flat, convex and sweep the whole cell", () => {
    const [[a, b, c], [d, e, f], [g, h, k]] = triclinic.vectors;
    const volume = Math.abs(a * (e * k - f * h) - b * (d * k - f * g) + c * (d * h - e * g));
    for (const hkl of [[1, 2, -1], [0, 1, 1], [3, -1, 2], [-2, 0, 1]] as Vec3[]) {
      const span = hkl.reduce((sum, value) => sum + Math.abs(value), 0);
      const low = hkl.reduce((sum, value) => sum + Math.min(0, value), 0);
      const steps = 4000;
      let swept = 0;
      for (let i = 0; i < steps; i += 1) {
        const at = low + span * (i + 0.5) / steps;
        for (const polygon of planePolygons(triclinic, { hkl, at })) {
          swept += area(polygon) * planeSpacing(triclinic, hkl) * span / steps;
          if (i % 500 === 0) for (const corner of polygon) expect(planePosition(triclinic, hkl, corner)).toBeCloseTo(at, 6);
        }
      }
      expect(swept / volume).toBeCloseTo(1, 4);
    }
  });
  it("measures the distance from an atom to the nearest plane or to a chosen one", () => {
    expect(distanceToPlane(cubic, { hkl: [1, 0, 0] }, [3.9, 1, 1])).toBeCloseTo(0.1, 10);
    expect(distanceToPlane(cubic, { hkl: [1, 0, 0], at: 0.5 }, [3.9, 1, 1])).toBeCloseTo(1.9, 10);
  });
  it("finds a row of the lattice on the plane", () => {
    for (const hkl of [[1, 0, 0], [1, 1, 1], [3, -1, 2], [5, 7, 0], [16, 15, -13]] as Vec3[]) {
      const [direction, normal] = [directionInPlane(triclinic, hkl), reciprocalVector(triclinic, hkl)];
      expect(direction.reduce((sum, value, i) => sum + value * normal[i]!, 0)).toBeCloseTo(0, 9);
    }
  });
});
