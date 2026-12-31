import type { Representation } from "./atomRadii";
import { Euler, Vector3 } from "three";
import type { StructureData, Vec3 } from "./structure";

export interface ProjectedAtom {
  readonly id: string;
  readonly label: string;
  readonly element: string;
  readonly x: number;
  readonly y: number;
  readonly depth: number;
  readonly radius: number;
  readonly position: Vec3;
}

export interface ProjectedEdge {
  readonly id: string;
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly depth: number;
  readonly bondOrder?: 1 | 2 | 3 | 4;
}

export interface ProjectedStructure {
  readonly atoms: readonly ProjectedAtom[];
  readonly cellEdges: readonly ProjectedEdge[];
  readonly connectionEdges: readonly ProjectedEdge[];
}

const CELL_EDGE_PAIRS: readonly (readonly [number, number])[] = [
  [0, 1], [0, 2], [0, 4], [1, 3], [1, 5], [2, 3], [2, 6], [3, 7],
  [4, 5], [4, 6], [5, 7], [6, 7],
];

function cellVertices(structure: StructureData): Vec3[] {
  if (!structure.cell) return [];
  const [a, b, c] = structure.cell.vectors;
  const add = (left: Vec3, right: Vec3): Vec3 => [left[0] + right[0], left[1] + right[1], left[2] + right[2]];
  const zero: Vec3 = [0, 0, 0];
  return [zero, a, b, add(a, b), c, add(a, c), add(b, c), add(add(a, b), c)];
}

export function projectStructure(
  structure: StructureData,
  width: number,
  height: number,
  yaw = 0.72,
  pitch = -0.48,
  zoom = 1,
  panX = 0,
  panY = 0,
  representation: Representation = "space-filling",
): ProjectedStructure {
  const vertices = cellVertices(structure);
  const inputCoordinates = [...structure.sites.map((site) => site.position), ...vertices];
  if (inputCoordinates.length === 0) return { atoms: [], cellEdges: [], connectionEdges: [] };
  const minima: [number, number, number] = [Infinity, Infinity, Infinity];
  const maxima: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const point of inputCoordinates) {
    for (let axis = 0; axis < 3; axis += 1) {
      minima[axis] = Math.min(minima[axis]!, point[axis]!);
      maxima[axis] = Math.max(maxima[axis]!, point[axis]!);
    }
  }
  const center = new Vector3(
    (minima[0] + maxima[0]) / 2,
    (minima[1] + maxima[1]) / 2,
    (minima[2] + maxima[2]) / 2,
  );
  const span = Math.max(maxima[0] - minima[0], maxima[1] - minima[1], maxima[2] - minima[2], 1);
  const scale = (Math.min(width, height) * 0.68 * Math.max(0.35, Math.min(zoom, 2.8))) / span;
  const rotation = new Euler(pitch, yaw, 0, "YXZ");
  const transform = (point: Vec3) => new Vector3(...point).sub(center).applyEuler(rotation);
  const toScreen = (point: Vec3) => {
    const rotated = transform(point);
    return { x: width / 2 + rotated.x * scale + panX, y: height / 2 - rotated.y * scale + panY, depth: rotated.z };
  };

  const atomRadius = Math.min(19, Math.max(7, scale * 0.16));
  const representationScale = representation === "ball-and-stick" ? 0.55 : representation === "wireframe" ? 0.34 : 1;
  const atoms = structure.sites.map((site) => ({
    id: site.id,
    label: site.label,
    element: site.element,
    ...toScreen(site.position),
    radius: atomRadius * representationScale,
    position: site.position,
  })).sort((left, right) => left.depth - right.depth);

  const cellEdges = vertices.length === 8
    ? CELL_EDGE_PAIRS.map(([start, end], edgeIndex) => {
      const first = toScreen(vertices[start]!);
      const second = toScreen(vertices[end]!);
      return {
        id: `cell-edge-${edgeIndex}`,
        x1: first.x,
        y1: first.y,
        x2: second.x,
        y2: second.y,
        depth: (first.depth + second.depth) / 2,
      };
    }).sort((left, right) => left.depth - right.depth)
    : [];

  const atomsById = new Map(atoms.map((atom) => [atom.id, atom]));
  const connectionEdges = (structure.connections ?? []).flatMap((connection, edgeIndex) => {
    const atomA = atomsById.get(connection.atomA);
    const atomB = atomsById.get(connection.atomB);
    if (!atomA || !atomB) return [];
    return [{
      id: `connection-${edgeIndex}`,
      x1: atomA.x,
      y1: atomA.y,
      x2: atomB.x,
      y2: atomB.y,
      depth: (atomA.depth + atomB.depth) / 2,
      ...(connection.bondOrder === undefined ? {} : { bondOrder: connection.bondOrder }),
    }];
  }).sort((left, right) => left.depth - right.depth);

  return { atoms, cellEdges, connectionEdges };
}
