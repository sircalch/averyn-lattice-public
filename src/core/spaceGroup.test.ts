import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { findSpaceGroup, operationsFromHall, operationToXyz, spaceGroupSettings } from "./spaceGroup";
import { cellFromParameters, type Vec3 } from "./structure";

const reference = JSON.parse(readFileSync("fixtures/space-group-operations.json", "utf8")) as [number, string][];
const cubic = cellFromParameters([5, 5, 5], [90, 90, 90]);

function settingsFound(declared: Parameters<typeof findSpaceGroup>[0], lengths: Vec3, angles: Vec3) {
  const result = findSpaceGroup(declared, cellFromParameters(lengths, angles));
  return "problem" in result ? result.problem : result.candidates.map((candidate) => `${candidate.setting?.number}${candidate.setting?.choice ? `:${candidate.setting.choice}` : ""}`);
}

describe("space-group operations", () => {
  it("decodes every Hall symbol of the table into the operations spglib and gemmi give", () => {
    expect(spaceGroupSettings()).toHaveLength(reference.length);
    const wrong = spaceGroupSettings().filter((setting, index) => {
      const key = operationsFromHall(setting.hall).map((operation) => operation.join()).sort();
      // Python sorts by code point, as this comparison does.
      const digest = createHash("sha256").update(key.join(";")).digest("hex").slice(0, 16);
      return key.length !== reference[index]![0] || digest !== reference[index]![1];
    });
    expect(wrong.map((setting) => setting.hall)).toEqual([]);
  });

  it("applies the origin shift of a Hall symbol", () => {
    expect(operationsFromHall("P 2 (0 0 0)")).toEqual(operationsFromHall("P 2"));
    expect(operationsFromHall("P 2 (3 0 0)").map(operationToXyz)).toContain("-x+1/2,-y,z");
  });

  it("refuses symbols that are not Hall symbols", () => {
    for (const hall of ["", "P", "Q 2", "P 5", "P 2 2 2 2 2", "P 27", "P 2*"]) expect(() => operationsFromHall(hall)).toThrow(/Hall/);
  });
});

describe("space-group lookup", () => {
  it("reads the ways a name is written", () => {
    for (const name of ["F m -3 m", "Fm-3m", "F m 3 m", "f m -3 m", "F 4/m -3 2/m"]) {
      const result = findSpaceGroup({ name }, cubic);
      expect("candidates" in result && result.candidates.map((candidate) => [candidate.setting?.number, candidate.operators.length])).toEqual([[225, 192]]);
    }
    expect(settingsFound({ name: "C -1" }, [5, 6, 7], [80, 95, 100])).toEqual(["2"]);
    expect(settingsFound({ name: "C m c a" }, [4, 5, 6], [90, 90, 90])).toEqual(["64"]);
  });

  it("uses the cell to choose the unique axis and the rhombohedral axes", () => {
    expect(settingsFound({ name: "P 21/c" }, [5, 6, 7], [90, 100, 90])).toEqual(["14:b1"]);
    expect(settingsFound({ name: "P 21/n" }, [5, 6, 7], [90, 90, 100])).toEqual(["14:c2"]);
    expect(settingsFound({ name: "P 21/c" }, [5, 6, 7], [90, 90, 90])).toEqual(["14:b1"]);
    expect(settingsFound({ name: "R -3 m" }, [5, 5, 14], [90, 90, 120])).toEqual(["166:H"]);
    expect(settingsFound({ name: "R -3 m" }, [5, 5, 5], [60, 60, 60])).toEqual(["166:R"]);
  });

  it("returns both origins unless the name says which", () => {
    expect(settingsFound({ name: "F d -3 m" }, [5, 5, 5], [90, 90, 90])).toEqual(["227:1", "227:2"]);
    expect(settingsFound({ name: "F d -3 m :2" }, [5, 5, 5], [90, 90, 90])).toEqual(["227:2"]);
    expect(settingsFound({ name: "F d -3 m S" }, [5, 5, 5], [90, 90, 90])).toEqual(["227:1"]);
  });

  it("reports what does not fit instead of guessing", () => {
    expect(settingsFound({ name: "X y z" }, [5, 5, 5], [90, 90, 90])).toBe("unknown");
    expect(settingsFound({ name: "F m -3 m", number: 221 }, [5, 5, 5], [90, 90, 90])).toBe("number-conflict");
    expect(settingsFound({ name: "F m -3 m" }, [5, 5, 6], [90, 90, 90])).toBe("cell");
    expect(settingsFound({ number: 14 }, [5, 6, 7], [90, 100, 90])).toEqual(["14:b1", "14:b2", "14:b3"]);
    expect(settingsFound({ number: 225 }, [5, 5, 5], [90, 90, 90])).toEqual(["225"]);
  });
});
