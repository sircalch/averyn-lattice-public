import { expect, it, vi } from "vitest";
import { findVoids, looseKinds, voidRadius, voidsCsv } from "./voids";
import { cellFromParameters, fractionalToCartesian, type AtomicSite, type Vec3 } from "./structure";

const crystal = (lengths: Vec3, angles: Vec3, places: readonly Vec3[], element = "C") => {
  const cell = cellFromParameters(lengths, angles);
  return { cell, sites: places.map((place, i): AtomicSite => ({ id: `s${i}`, label: `${element}${i + 1}`, element, position: fractionalToCartesian(place, cell) })) };
};
// Several grids of 200,000 points: a busy computer needs more than the usual five seconds.
vi.setConfig({ testTimeout: 60_000 });

const R = voidRadius("C");

it("finds the centre and the windows of a simple cubic lattice", () => {
  const voids = findVoids(crystal([6, 6, 6], [90, 90, 90], [[0.13, 0.27, 0.41]]));
  expect(voids.largest!.radius).toBeCloseTo(3 * Math.sqrt(3) - R, 4);
  // The narrowest place is the centre of a square of four atoms.
  expect(voids.passing).toBeCloseTo(3 * Math.sqrt(2) - R, 4);
  expect(voids.regions).toHaveLength(1);
  expect(voids.regions[0]!.dimensions).toBe(3);
});

it("gives the same on a sheared cell of the same lattice", () => {
  const straight = findVoids(crystal([6, 6, 6], [90, 90, 90], [[0, 0, 0]]));
  const sheared = findVoids(crystal([6, 6 * Math.sqrt(2), 6], [90, 90, 45], [[0, 0, 0]]));
  expect(sheared.largest!.radius).toBeCloseTo(straight.largest!.radius, 4);
  expect(sheared.passing!).toBeCloseTo(straight.passing!, 4);
  expect(Math.abs(sheared.volume / straight.volume - 1)).toBeLessThan(0.01);
});

it("tells channels from cavities", () => {
  // Square columns of touching atoms along c: one channel, and a probe cannot leave it sideways.
  const wall: Vec3[] = [];
  for (let n = 0; n < 6; n += 1) for (let z = 0; z < 2; z += 1) wall.push([n / 6, 0, z / 2], [0, n / 6, z / 2]);
  const columns = findVoids(crystal([12, 12, 4], [90, 90, 90], wall.filter((place, i) => wall.findIndex((other) => other.join() === place.join()) === i)));
  expect(columns.regions.map(({ dimensions, direction }) => [dimensions, direction])).toEqual([[1, [0, 0, 1]]]);
  // Closing the channel with a lid leaves a cavity.
  const lid: Vec3[] = [];
  for (let i = 0; i < 6; i += 1) for (let j = 0; j < 6; j += 1) lid.push([i / 6, j / 6, 0]);
  for (let z = 1; z < 6; z += 1) for (let n = 0; n < 6; n += 1) lid.push([n / 6, 0, z / 6], ...(n ? [[0, n / 6, z / 6] as Vec3] : []));
  const box = findVoids(crystal([12, 12, 12], [90, 90, 90], lid));
  expect(box.regions.map((region) => region.dimensions)).toEqual([0]);
  expect(box.regions[0]!.largest.radius).toBeCloseTo(Math.hypot(6, 0, 0) - R, 1);
});

it("measures the volume left around a lone atom", () => {
  // Everything but the atom is reached by the probe.
  const voids = findVoids(crystal([10, 10, 10], [90, 90, 90], [[0.5, 0.5, 0.5]]));
  expect(Math.abs(voids.volume - (1000 - 4 / 3 * Math.PI * R ** 3))).toBeLessThan(0.5);
  expect(Math.abs(voids.centreVolume - (1000 - 4 / 3 * Math.PI * (R + 1.2) ** 3))).toBeLessThan(0.5);
});

it("finds no room in a packed metal", () => {
  const copper = crystal([3.615, 3.615, 3.615], [90, 90, 90], [[0, 0, 0], [0, 0.5, 0.5], [0.5, 0, 0.5], [0.5, 0.5, 0]], "Cu");
  const voids = findVoids(copper);
  expect([voids.regions.length, voids.volume, voids.largest, voids.passing]).toEqual([0, 0, undefined, undefined]);
  expect(voidsCsv(voids, copper.cell).trim().split("\n")).toHaveLength(1);
});

it("lists the loose molecules apart from the framework", () => {
  const cell = cellFromParameters([12, 12, 2.9], [90, 90, 90]);
  const site = (element: string, position: Vec3, i: number): AtomicSite => ({ id: `s${i}`, label: `${element}${i}`, element, position });
  // A chain of titanium and oxygen along c, and two waters far from it.
  const sites = ([["Ti", [0, 0, 0]], ["O", [0, 0, 1.45]], ...[4, 8].flatMap((x) => [["O", [x, 6, 0]], ["H", [x + 0.76, 6.59, 0]], ["H", [x - 0.76, 6.59, 0]]])] as [string, Vec3][]).map(([element, position], i) => site(element, position, i));
  const kinds = looseKinds({ name: "", filename: "a.cif", format: "xyz", sourceText: "", sites, cell, pbc: [true, true, true], warnings: [], metadata: {} });
  expect(kinds.map(({ formula, count, ids }) => [formula, count, ids.size])).toEqual([["H2 O", 2, 6]]);
});
