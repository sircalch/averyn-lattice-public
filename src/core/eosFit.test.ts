import { describe, expect, it } from "vitest";
import { EOS_FIT_SCHEMA, parseEosFitResult } from "./eosFit";

function validResult(overrides: Record<string, unknown> = {}) {
  const models = ["birchmurnaghan", "murnaghan", "vinet"].map((model) => ({
    model, v0_ang3_per_atom: 16.4796, e0_ev_per_atom: -3.7, a0_ang: 4.0396, b0_gpa: 76.9, b1: 4.5,
    rms_mev_per_atom: 0, inside_interval: true,
  }));
  return {
    schema: EOS_FIT_SCHEMA, data_origin: "synthetic", model: "birchmurnaghan", n_points: 7,
    software: { ase_version: "3.29.0" }, units: { b0: "GPa" },
    fit: {
      v0_ang3_per_atom: 16.4796, e0_ev_per_atom: -3.7, a0_ang: 4.0396, b0_gpa: 76.9, b1: 4.5, b1_defensible: true,
      rms_mev_per_atom: 0, max_abs_mev_per_atom: 0, inside_interval: true, residuals_mev: [0, 0, 0],
      curve: { volume_ang3_per_atom: [16, 17], energy_ev_per_atom: [-3.7, -3.69] },
    },
    comparison: models, sensitivity: { spread: {}, leave_one_out: [] },
    verdict: "stable_under_criteria", reasons: [], warnings: [],
    ...overrides,
  };
}

describe("parseEosFitResult", () => {
  it("accepts a well-formed result from the engine", () => {
    expect(parseEosFitResult(validResult()).fit.b0_gpa).toBe(76.9);
  });

  it("refuses a result with another schema, so a stale or foreign file is never shown as a fit", () => {
    expect(() => parseEosFitResult(validResult({ schema: "averyn.eos-fit/0" }))).toThrow(/schema/);
  });

  it("refuses an unknown model", () => {
    expect(() => parseEosFitResult(validResult({ model: "polynomial" }))).toThrow(/model/);
  });

  it("refuses an unknown data origin", () => {
    expect(() => parseEosFitResult(validResult({ data_origin: "guessed" }))).toThrow(/origin/);
  });

  it("refuses a non-finite fitted parameter", () => {
    const bad = validResult();
    bad.fit.b0_gpa = Number.NaN;
    expect(() => parseEosFitResult(bad)).toThrow(/b0_gpa/);
  });

  it("refuses a curve whose two arrays have different lengths", () => {
    const bad = validResult();
    bad.fit.curve.energy_ev_per_atom = [-3.7];
    expect(() => parseEosFitResult(bad)).toThrow(/lengths/);
  });

  it("refuses a comparison that does not list all three models", () => {
    expect(() => parseEosFitResult(validResult({ comparison: [] }))).toThrow(/three models/);
  });
});
