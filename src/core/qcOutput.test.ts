import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseQcOutput } from "./qcOutput";
import { StructureInputError } from "./structure";
import { parseXyz } from "./xyz";

// Hand-written files that follow the printed layout of each program; they are not real calculations.
const orca = readFileSync("fixtures/synthetic-orca-opt.out", "utf8");
const gaussian = readFileSync("fixtures/synthetic-gaussian-opt.log", "utf8");

describe.each([["ORCA", orca, "-76.310000000000"], ["Gaussian", gaussian, "-76.4100000000"]])("%s output", (program, text, energy) => {
  it("loads each geometry once and shows the last", () => {
    const structure = parseQcOutput(text, "water.out");
    expect(structure.sites.map((site) => site.element)).toEqual(["O", "H", "H"]);
    expect(structure.sites[2]!.position).toEqual([-0.24, 0.93, 0]);
    expect(structure.metadata).toMatchObject({ xyzFrame: "2", xyzFrameCount: "2" });
    expect(structure.filename).toBe("water.xyz");
    expect(structure.name).toBe("water.out");
    expect(structure.sourceText).toContain(`energy_hartree=${energy}`);
    expect(structure.warnings).toEqual([expect.stringContaining(`${program} output`)]);
    expect(parseXyz(structure.sourceText, structure.filename, 0).sites[2]!.position[1]).toBe(0.9);
  });
  it("says so when the job did not finish", () => {
    const cut = text.slice(0, text.lastIndexOf(program === "ORCA" ? "THE OPTIMIZATION" : "-- Stationary"));
    const structure = parseQcOutput(cut, "water.out");
    expect(structure.warnings.join(" ")).toContain("did not end normally");
    expect(structure.warnings.join(" ")).toContain("converged");
  });
});

describe("a reprinted geometry", () => {
  it("is not a new frame when only the sign of a zero changes", () => {
    const last = orca.lastIndexOf("  O      0.000000");
    const signed = `${orca.slice(0, last)}  O     -0.000000${orca.slice(last + "  O      0.000000".length)}`;
    expect(parseQcOutput(signed, "water.out").metadata).toMatchObject({ xyzFrameCount: "2" });
  });
});

describe("files that are not usable outputs", () => {
  it("refuses other text and outputs without a geometry", () => {
    expect(() => parseQcOutput("hello\n", "a.log")).toThrow(StructureInputError);
    expect(() => parseQcOutput(" Entering Gaussian System\n", "a.log")).toThrow("No complete geometry");
    expect(() => parseQcOutput(orca.slice(0, orca.indexOf("  H      0.96")), "a.out")).toThrow("No complete geometry");
  });
});
