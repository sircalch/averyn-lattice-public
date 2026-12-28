import { Euler, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { viewAlong } from "./viewAngles";

describe("view along a direction", () => {
  it.each([[1, 0, 0], [0, 1, 0], [0, 0, 1], [-1, 0, 0], [0, -1, 0], [0, 0, -1], [1, 2, -3], [-4, 1, 1]] as const)("turns %s %s %s towards the viewer", (x, y, z) => {
    const { yaw, pitch } = viewAlong([x, y, z]);
    const seen = new Vector3(x, y, z).normalize().applyEuler(new Euler(pitch, yaw, 0, "YXZ"));
    expect(seen.x).toBeCloseTo(0);
    expect(seen.y).toBeCloseTo(0);
    expect(seen.z).toBeCloseTo(1);
  });
});
