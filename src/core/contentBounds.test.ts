import { describe, expect, it } from "vitest";
import { contentBounds } from "./contentBounds";

const image = (width: number, height: number, opaque: readonly (readonly [number, number])[]) => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (const [x, y] of opaque) data[(y * width + x) * 4 + 3] = 255;
  return data;
};

describe("contentBounds", () => {
  it("keeps the drawn pixels and a small margin", () => {
    expect(contentBounds(image(100, 60, [[20, 10], [69, 39]]), 100, 60)).toEqual({ x: 19, y: 9, width: 52, height: 32 });
  });
  it("does not leave the image when the drawing touches its border", () => {
    expect(contentBounds(image(10, 10, [[0, 0], [9, 9]]), 10, 10)).toEqual({ x: 0, y: 0, width: 10, height: 10 });
  });
  it("keeps the whole frame when nothing is drawn", () => {
    expect(contentBounds(image(8, 4, []), 8, 4)).toEqual({ x: 0, y: 0, width: 8, height: 4 });
  });
});
