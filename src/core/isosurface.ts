import { edgeTable, triTable } from "three/examples/jsm/objects/MarchingCubes.js";
import type { VolumetricGrid } from "./volumetric";

export interface SurfaceMesh {
  /** Å, three numbers per vertex. */
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly indices: Uint32Array;
}

/** Cube corners as (i, j, k) steps, and the two corners of each edge, in the order of the lookup tables. */
const CORNERS = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] as const;
const EDGES = [[0, 1], [1, 2], [3, 2], [0, 3], [4, 5], [5, 6], [7, 6], [4, 7], [0, 4], [1, 5], [2, 6], [3, 7]] as const;

/**
 * Surface where the grid equals `isovalue`, by marching cubes with linear interpolation. A negative
 * value gives the surface around the negative regions. Normals follow the gradient of the grid.
 */
export function isosurface(grid: VolumetricGrid, isovalue: number): SurfaceMesh {
  const { dims, values, origin, steps, periodic } = grid;
  const [nx, ny, nz] = dims;
  const sign = isovalue < 0 ? -1 : 1;
  const level = Math.abs(isovalue);
  // A periodic grid is closed with a copy of its first layer.
  const [px, py, pz] = periodic ? [nx + 1, ny + 1, nz + 1] : [nx, ny, nz];
  const at = (i: number, j: number, k: number) => sign * values[((i % nx) * ny + (j % ny)) * nz + (k % nz)]!;

  // Cartesian gradient from differences along the grid axes: rows of the inverse of the step matrix.
  const [a, b, c] = steps;
  const cross = (u: readonly number[], v: readonly number[]) => [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
  const [ga, gb, gc] = [cross(b, c), cross(c, a), cross(a, b)];
  const determinant = a[0] * ga[0]! + a[1] * ga[1]! + a[2] * ga[2]!;
  const difference = (i: number, j: number, k: number, axis: number) => {
    const point = [i, j, k];
    const n = dims[axis]!;
    let low = point[axis]! - 1, high = point[axis]! + 1, width = 2;
    if (periodic) low = (low + n) % n;
    else if (low < 0) { low = 0; width = 1; }
    if (!periodic && high >= n) { high = n - 1; width = 1; }
    point[axis] = high;
    const above = at(point[0]!, point[1]!, point[2]!);
    point[axis] = low;
    return (above - at(point[0]!, point[1]!, point[2]!)) / width;
  };

  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const addVertex = (i: number, j: number, k: number, axis: number, first: number, second: number) => {
    const t = (level - first) / (second - first);
    const end = [i, j, k];
    end[axis]! += 1;
    const u = i + (axis === 0 ? t : 0), v = j + (axis === 1 ? t : 0), w = k + (axis === 2 ? t : 0);
    const d = [0, 1, 2].map((direction) => difference(i, j, k, direction) * (1 - t) + difference(end[0]!, end[1]!, end[2]!, direction) * t);
    // The normal points outwards, where the magnitude falls.
    const normal = [0, 1, 2].map((x) => -(d[0]! * ga[x]! + d[1]! * gb[x]! + d[2]! * gc[x]!) / determinant);
    const length = Math.hypot(normal[0]!, normal[1]!, normal[2]!) || 1;
    for (let x = 0; x < 3; x += 1) {
      positions.push(origin[x]! + u * a[x]! + v * b[x]! + w * c[x]!);
      normals.push(normal[x]! / length);
    }
    return positions.length / 3 - 1;
  };

  // Vertices already placed on the grid edges of the two layers in use, so that neighbouring cubes share them.
  const layer = () => [new Int32Array(py * pz), new Int32Array(py * pz), new Int32Array(py * pz)] as const;
  let here = layer();
  let ahead = layer();
  here.forEach((edges) => edges.fill(-1));
  // Most cubes are entirely inside or outside: which points are below the level is worked out layer by layer first.
  const mark = (i: number, below: Uint8Array) => {
    const start = (i % nx) * ny * nz;
    for (let j = 0; j < py; j += 1) {
      const row = start + (j % ny) * nz;
      for (let k = 0; k < nz; k += 1) below[j * pz + k] = sign * values[row + k]! < level ? 1 : 0;
      if (pz > nz) below[j * pz + nz] = below[j * pz]!;
    }
  };
  let belowHere = new Uint8Array(py * pz);
  let belowAhead = new Uint8Array(py * pz);
  mark(0, belowHere);
  const corner = new Float64Array(8);
  const found = new Int32Array(12);
  for (let i = 0; i + 1 < px; i += 1) {
    ahead.forEach((edges) => edges.fill(-1));
    mark(i + 1, belowAhead);
    for (let j = 0; j + 1 < py; j += 1) for (let k = 0; k + 1 < pz; k += 1) {
      const slotOf = j * pz + k;
      // The bits follow the order of CORNERS.
      const cube = belowHere[slotOf]! | belowAhead[slotOf]! << 1 | belowAhead[slotOf + pz]! << 2 | belowHere[slotOf + pz]! << 3
        | belowHere[slotOf + 1]! << 4 | belowAhead[slotOf + 1]! << 5 | belowAhead[slotOf + pz + 1]! << 6 | belowHere[slotOf + pz + 1]! << 7;
      if (cube === 0 || cube === 255) continue;
      const crossed = edgeTable[cube]!;
      for (let n = 0; n < 8; n += 1) {
        const [di, dj, dk] = CORNERS[n]!;
        corner[n] = at(i + di, j + dj, k + dk);
      }
      for (let edge = 0; edge < 12; edge += 1) {
        if (!(crossed & (1 << edge))) continue;
        const [first, second] = EDGES[edge]!;
        const [di, dj, dk] = CORNERS[first]!;
        const axis = edge >= 8 ? 2 : edge % 2 === 0 ? 0 : 1;
        const known = (di ? ahead : here)[axis];
        const slot = (j + dj) * pz + k + dk;
        if (known![slot]! < 0) known![slot] = addVertex(i + di, j + dj, k + dk, axis, corner[first]!, corner[second]!);
        found[edge] = known![slot]!;
      }
      for (let n = cube * 16; triTable[n]! >= 0; n += 3) {
        const [p, q, r] = [found[triTable[n]!]!, found[triTable[n + 1]!]!, found[triTable[n + 2]!]!];
        // A left-handed grid turns every triangle over.
        if (determinant > 0) indices.push(p, q, r); else indices.push(p, r, q);
      }
    }
    [here, ahead] = [ahead, here];
    [belowHere, belowAhead] = [belowAhead, belowHere];
  }
  return { positions: new Float32Array(positions), normals: new Float32Array(normals), indices: new Uint32Array(indices) };
}
