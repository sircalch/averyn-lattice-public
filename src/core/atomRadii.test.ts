import { describe, expect, it } from "vitest";
import { drawnRadius } from "./atomRadii";
import { ELEMENT_SYMBOLS } from "./elements";

describe("drawn radii", () => {
  it("uses van der Waals radii for spheres", () => {
    expect(drawnRadius("C", "space-filling")).toBe(1.77);
    expect(drawnRadius("O", "space-filling")).toBe(1.5);
  });
  it("gives every element a finite size, smaller as a ball than as a sphere", () => {
    for (const element of ELEMENT_SYMBOLS) {
      const ball = drawnRadius(element, "ball-and-stick");
      expect(ball).toBeGreaterThan(0.15);
      expect(ball).toBeLessThan(drawnRadius(element, "space-filling"));
    }
  });
});
