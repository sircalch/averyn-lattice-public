import { describe, expect, it } from "vitest";
import { axisTriad } from "./axisTriad";
import { viewAlong } from "./viewAngles";
import type { Cell } from "./structure";

const hexagonal = { vectors: [[3, 0, 0], [-1.5, 2.598076, 0], [0, 0, 5]] } as unknown as Cell;

describe("axis triad", () => {
  it("points an axis at the viewer when looking along it", () => {
    const { yaw, pitch } = viewAlong(hexagonal.vectors[1]);
    const b = axisTriad(hexagonal, yaw, pitch).find((axis) => axis.name === "b")!;
    expect(b.depth).toBeCloseTo(1, 5);
    expect(Math.hypot(b.x, b.y)).toBeCloseTo(0, 5);
  });

  it("keeps the 120° between a and b when looking along c", () => {
    const { yaw, pitch } = viewAlong(hexagonal.vectors[2]);
    const [a, b] = ["a", "b"].map((name) => axisTriad(hexagonal, yaw, pitch).find((axis) => axis.name === name)!);
    expect(a!.x * b!.x + a!.y * b!.y).toBeCloseTo(-0.5, 5);
  });

  it("uses x, y, z without a cell", () => {
    expect(axisTriad(undefined, 0, 0).map((axis) => axis.name).sort()).toEqual(["x", "y", "z"]);
  });
});
