import { describe, expect, it } from "vitest";
import { placeLabels } from "./labelLayout";

const label = (...anchors: [number, number][]) => ({ anchors: anchors.map(([x, y]) => ({ x, y })), width: 80, height: 20 });

describe("label layout", () => {
  it("leaves labels that do not touch where they are", () => {
    expect(placeLabels([label([0, 0]), label([200, 0])])).toEqual([{ anchor: 0, lift: 0 }, { anchor: 0, lift: 0 }]);
  });
  it("slides along the line before leaving it", () => {
    expect(placeLabels([label([0, 0]), label([10, 5], [100, 40])])[1]).toEqual({ anchor: 1, lift: 0 });
  });
  it("moves off the line when every position on it is taken", () => {
    expect(placeLabels([label([0, 0]), label([10, 5])])[1]).toEqual({ anchor: 0, lift: -1.1 });
  });
});
