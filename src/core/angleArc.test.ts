import { describe, expect, it } from "vitest";
import { angleArc } from "./angleArc";

const close = (actual: readonly number[], expected: readonly number[]) => actual.forEach((value, index) => expect(value).toBeCloseTo(expected[index]!, 10));

describe("angleArc", () => {
  it("runs from one arm to the other", () => {
    const arc = angleArc([2, 0, 0], [0, 0, 0], [0, 2, 0]);
    close(arc.point(0), [arc.radius, 0, 0]);
    close(arc.point(1), [0, arc.radius, 0]);
    close(arc.point(0.5), [arc.radius * Math.SQRT1_2, arc.radius * Math.SQRT1_2, 0]);
  });
  it("still draws a half circle for a straight angle", () => {
    const arc = angleArc([1, 0, 0], [0, 0, 0], [-1, 0, 0]);
    close(arc.point(1), [-arc.radius, 0, 0]);
    expect(Math.hypot(...arc.point(0.5))).toBeCloseTo(arc.radius, 10);
  });
});
