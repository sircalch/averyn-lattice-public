import { describe, expect, it } from "vitest";
import { isosurface, type SurfaceMesh } from "./isosurface";
import type { Vec3 } from "./structure";
import type { VolumetricGrid } from "./volumetric";

type Steps = readonly [Vec3, Vec3, Vec3];
function sample(dims: readonly [number, number, number], origin: Vec3, steps: Steps, value: (x: number, y: number, z: number) => number, periodic = false): VolumetricGrid {
  const values = new Float32Array(dims[0] * dims[1] * dims[2]);
  let n = 0;
  for (let i = 0; i < dims[0]; i += 1) for (let j = 0; j < dims[1]; j += 1) for (let k = 0; k < dims[2]; k += 1) {
    const [x, y, z] = [0, 1, 2].map((axis) => origin[axis]! + i * steps[0][axis]! + j * steps[1][axis]! + k * steps[2][axis]!);
    values[n++] = value(x!, y!, z!);
  }
  return { label: "", dims, origin, steps, values, periodic, min: 0, max: 0, integral: 0, squareIntegral: 0 };
}

function measure({ positions, normals, indices }: SurfaceMesh) {
  const point = (array: Float32Array, index: number) => [array[3 * index]!, array[3 * index + 1]!, array[3 * index + 2]!];
  let area = 0, volume = 0, agreeing = 0;
  const edges = new Map<string, number>();
  for (let n = 0; n < indices.length; n += 3) {
    const ids = [indices[n]!, indices[n + 1]!, indices[n + 2]!];
    const [p, q, r] = ids.map((id) => point(positions, id));
    const u = q!.map((value, axis) => value - p![axis]!), v = r!.map((value, axis) => value - p![axis]!);
    const face = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
    area += Math.hypot(...face) / 2;
    volume += (p![0]! * face[0]! + p![1]! * face[1]! + p![2]! * face[2]!) / 6;
    if (Math.hypot(...face) < 1e-9 || point(normals, ids[0]!).reduce((sum, value, axis) => sum + value * face[axis]!, 0) > 0) agreeing += 1;
    ids.forEach((id, side) => { const key = `${id}>${ids[(side + 1) % 3]}`; edges.set(key, (edges.get(key) ?? 0) + 1); });
  }
  // Closed and consistently oriented: every edge is walked once each way.
  const open = [...edges].filter(([key, count]) => count !== 1 || edges.get(key.split(">").reverse().join(">")) !== 1).length;
  return { area, volume, agreeing: agreeing / (indices.length / 3 || 1), open };
}

const radius = (x: number, y: number, z: number) => Math.hypot(x, y, z);
const step: Steps = [[0.1, 0, 0], [0, 0.1, 0], [0, 0, 0.1]];

describe("isosurface", () => {
  it("finds a sphere with its area, volume and outward normals", () => {
    const mesh = isosurface(sample([41, 41, 41], [-2, -2, -2], step, (x, y, z) => Math.exp(-radius(x, y, z))), Math.exp(-1.5));
    const { area, volume, agreeing, open } = measure(mesh);
    expect(open).toBe(0);
    expect(agreeing).toBe(1);
    expect(area).toBeCloseTo(4 * Math.PI * 1.5 ** 2, 0);
    expect(Math.abs(volume / ((4 / 3) * Math.PI * 1.5 ** 3) - 1)).toBeLessThan(0.01);
    for (let n = 0; n < mesh.positions.length; n += 3) expect(Math.abs(Math.hypot(mesh.positions[n]!, mesh.positions[n + 1]!, mesh.positions[n + 2]!) - 1.5)).toBeLessThan(0.002);
  });

  it("does the same on oblique and left-handed grids", () => {
    const oblique: Steps = [[0.1, 0, 0], [0.04, 0.1, 0], [-0.03, 0.02, 0.1]];
    for (const steps of [oblique, [oblique[1], oblique[0], oblique[2]] as const]) {
      const origin = [0, 1, 2].map((axis) => -25 * (steps[0][axis]! + steps[1][axis]! + steps[2][axis]!)) as unknown as Vec3;
      const { volume, agreeing, open } = measure(isosurface(sample([51, 51, 51], origin, steps, (x, y, z) => Math.exp(-radius(x, y, z))), Math.exp(-1)));
      expect(open).toBe(0);
      expect(agreeing).toBeGreaterThan(0.99);
      expect(Math.abs(volume / ((4 / 3) * Math.PI) - 1)).toBeLessThan(0.02);
    }
  });

  it("separates the two lobes of a p orbital", () => {
    const grid = sample([41, 41, 41], [-2, -2, -2], step, (x, y, z) => z * Math.exp(-2 * radius(x, y, z)));
    const [positive, negative] = [isosurface(grid, 0.05), isosurface(grid, -0.05)];
    const heights = (mesh: SurfaceMesh) => [...mesh.positions].filter((_, index) => index % 3 === 2);
    expect(Math.min(...heights(positive))).toBeGreaterThan(0);
    expect(Math.max(...heights(negative))).toBeLessThan(0);
    expect(measure(negative).volume).toBeCloseTo(measure(positive).volume, 4);
    expect(measure(negative).agreeing).toBeGreaterThan(0.99);
  });

  it("has no holes in a random field, where ambiguous cubes abound", () => {
    let seed = 7;
    const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    // The rim is empty, so every surface must close.
    const inside = (value: number) => Math.abs(value) < 8.5;
    const mesh = isosurface(sample([20, 20, 20], [-9.5, -9.5, -9.5], [[1, 0, 0], [0, 1, 0], [0, 0, 1]], (x, y, z) => inside(x) && inside(y) && inside(z) ? random() : 0), 0.5);
    expect(mesh.indices.length).toBeGreaterThan(10_000);
    expect(measure(mesh).open).toBe(0);
  });

  it("continues a periodic grid to the far faces of the cell", () => {
    const wave = (x: number) => Math.cos(2 * Math.PI * x);
    const far = (periodic: boolean) => Math.max(...isosurface(sample([20, 20, 20], [0, 0, 0], [[0.05, 0, 0], [0, 0.05, 0], [0, 0, 0.05]], (x, y, z) => wave(x) + wave(y) + wave(z), periodic), 1).positions);
    expect(far(true)).toBeCloseTo(1, 5);
    expect(far(false)).toBeLessThan(0.951);
  });

  it("returns nothing beyond the largest value", () => {
    expect(isosurface(sample([5, 5, 5], [0, 0, 0], step, () => 1), 2).indices).toHaveLength(0);
  });
});
