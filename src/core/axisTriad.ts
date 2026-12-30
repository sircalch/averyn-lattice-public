import { Euler, Vector3 } from "three";
import type { Cell, Vec3 } from "./structure";

export interface TriadAxis {
  readonly name: string;
  readonly color: string;
  /** End of the arrow on screen for an arrow of length 1; y points down. */
  readonly x: number;
  readonly y: number;
  /** Positive towards the viewer. */
  readonly depth: number;
}

const COLORS = ["#c8281e", "#1d8a2b", "#1f52c4"];

/** Directions of the cell axes (or x, y, z without a cell) as the current view shows them, the farthest first. */
export function axisTriad(cell: Cell | undefined, yaw: number, pitch: number): TriadAxis[] {
  const vectors: readonly Vec3[] = cell ? cell.vectors : [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const rotation = new Euler(pitch, yaw, 0, "YXZ");
  return vectors.map((vector, index) => {
    const direction = new Vector3(...vector).normalize().applyEuler(rotation);
    return { name: (cell ? "abc" : "xyz")[index]!, color: COLORS[index]!, x: direction.x, y: -direction.y, depth: direction.z };
  }).sort((left, right) => left.depth - right.depth);
}
