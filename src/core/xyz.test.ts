import { describe, expect, it } from "vitest";
import { parseXyz } from "./xyz";

describe("extended XYZ reader", () => {
  const text = `2\nLattice="2 0 0 0 2 0 0 0 2" Properties=species:S:1:pos:R:3 pbc="T F T"\nNa 0 0 0\nCl 1 1 1\n`;

  it("reads a declared cell and per-axis periodicity", () => {
    const parsed = parseXyz(text);
    expect(parsed.format).toBe("extxyz");
    expect(parsed.sites.map((site) => site.element)).toEqual(["Na", "Cl"]);
    expect(parsed.pbc).toEqual([true, false, true]);
    expect(parsed.cell?.volume).toBeCloseTo(8);
    expect(parsed.sourceText).toBe(text);
  });

  it("does not assume periodicity for plain XYZ", () => {
    const parsed = parseXyz("1\nwater fragment\nO 0 0 0\n");
    expect(parsed.pbc).toEqual([false, false, false]);
    expect(parsed.cell).toBeUndefined();
  });

  it("rejects malformed counts, species, and singular cells", () => {
    expect(() => parseXyz("0\nempty\n")).toThrow();
    expect(() => parseXyz("1\ncomment\nXx 0 0 0\n")).toThrow(/unsupported element/i);
    expect(() => parseXyz(text.replace("2 0 0 0 2 0 0 0 2", "2 0 0 4 0 0 0 0 2"))).toThrow(/cell/i);
    expect(() => parseXyz("1\nlarge coordinate\nNa 1000001 0 0\n")).toThrow(/out-of-range/i);
  });
});

describe("XYZ trajectories", () => {
  const frames = "1\nfirst\nH 0 0 0\n1\nsecond\nH 1 0 0\n";
  it("opens the last frame and reports the count", () => {
    const parsed = parseXyz(frames);
    expect(parsed.sites[0]!.position).toEqual([1, 0, 0]);
    expect(parsed.metadata).toEqual({ xyzFrame: "2", xyzFrameCount: "2" });
    expect(parsed.warnings).toEqual([]);
    expect(parsed.sourceText).toBe(frames);
  });
  it("reads a chosen frame and rejects a missing one", () => {
    expect(parseXyz(frames, "t.xyz", 0).sites[0]!.position).toEqual([0, 0, 0]);
    expect(() => parseXyz(frames, "t.xyz", 2)).toThrow(/frame/i);
  });
  it("keeps the complete frames of a file that is still being written", () => {
    const parsed = parseXyz(`${frames}1\nthird\n`);
    expect(parsed.metadata.xyzFrameCount).toBe("2");
    expect(parsed.warnings.join(" ")).toContain("Trailing records");
  });
});
