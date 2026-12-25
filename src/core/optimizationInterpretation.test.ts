import { describe, expect, it } from "vitest";
import {
  interpretOptimizationResult,
  type OptimizationAssessment,
  type OptimizationResultForInterpretation,
} from "./optimizationInterpretation";

// Values taken from the verified Cu fixture runs (FIRE, fmax 0.02 eV/Å) and from the consistency rules
// of scripts/experimental/ase_emt_structure_optimize.py. They are scientific fixtures, not new results.
type AssessmentOverrides = Omit<Partial<OptimizationAssessment>, "physical"> & { physical?: Partial<OptimizationAssessment["physical"]> };

function assessment(overrides: AssessmentOverrides = {}): OptimizationAssessment {
  const { physical, ...rest } = overrides;
  return {
    assessment_version: 1,
    scope: "cell_degrees_of_freedom",
    optimizer_criterion: "maximum norm of the three FrechetCellFilter cell rows is below fmax; atomic rows are zero under FixScaled",
    optimizer_converged: true,
    optimizer_rows: { atomic_rows_max: 0, cell_rows_max: 0.0046, units: "eV/angstrom (cell rows are scaled by exp_cell_factor)", exp_cell_factor: 4 },
    physical: {
      atomic_positions_optimized: false,
      cell_optimized: true,
      final_atomic_max_force_ev_per_angstrom: 0.81476,
      final_atomic_residual_within_requested_fmax: false,
      final_hydrostatic_pressure_gpa: -0.204,
      ...physical,
    },
    warnings: [
      { code: "atomic_positions_fixed", severity: "info" },
      { code: "atomic_residual_above_requested_fmax", severity: "warning" },
    ],
    interpretation: "text",
    ...rest,
  };
}

function record(mode: "positions" | "cell" | "joint", converged: boolean, assessed?: OptimizationAssessment): OptimizationResultForInterpretation {
  return { input: { mode, fmax_ev_per_angstrom: 0.02 }, result: { converged, assessment: assessed } };
}

describe("optimization interpretation", () => {
  it("cell mode: convergence of the cell is not presented as an atomic equilibrium and carries the residual warning", () => {
    const view = interpretOptimizationResult(record("cell", true, assessment()));
    expect(view.kind).toBe("assessed");
    if (view.kind !== "assessed") return;
    expect(view.optimizerConverged).toBe(true);
    expect(view.atomicPositionsOptimized).toBe(false);
    expect(view.cellOptimized).toBe(true);
    expect(view.atomicResidualWithinFmax).toBe(false);
    expect(view.atomicResidualWarning).toBe(true);
    expect(view.atomicResidualEvPerAngstrom).toBeCloseTo(0.81476, 5);
  });

  it("cell mode: an atomic residual within the threshold produces no residual warning", () => {
    const view = interpretOptimizationResult(
      record("cell", true, assessment({
        warnings: [{ code: "atomic_positions_fixed", severity: "info" }],
        physical: { final_atomic_max_force_ev_per_angstrom: 0.01, final_atomic_residual_within_requested_fmax: true },
      })),
    );
    expect(view.kind).toBe("assessed");
    if (view.kind !== "assessed") return;
    expect(view.atomicResidualWarning).toBe(false);
    expect(view.atomicResidualWithinFmax).toBe(true);
  });

  it("joint mode: optimizer convergence and atomic residual are reported separately, and both are consistent", () => {
    const joint = assessment({
      scope: "atomic_positions_and_cell",
      optimizer_criterion: "maximum norm over the atomic rows and the three FrechetCellFilter cell rows is below fmax",
      optimizer_rows: { atomic_rows_max: 0.0089, cell_rows_max: 0.0053, units: "eV/angstrom (cell rows are scaled by exp_cell_factor)", exp_cell_factor: 4 },
      physical: {
        atomic_positions_optimized: true,
        cell_optimized: true,
        final_atomic_max_force_ev_per_angstrom: 0.01725,
        final_atomic_residual_within_requested_fmax: true,
        final_hydrostatic_pressure_gpa: -0.088,
      },
      warnings: [],
    });
    const view = interpretOptimizationResult(record("joint", true, joint));
    expect(view.kind).toBe("assessed");
    if (view.kind !== "assessed") return;
    expect(view.atomicPositionsOptimized).toBe(true);
    expect(view.atomicResidualWithinFmax).toBe(true);
    expect(view.atomicResidualWarning).toBe(false);
    // Pressure stays a stress quantity in GPa; it is never compared with the eV/Å thresholds.
    expect(view.hydrostaticPressureGpa).toBeCloseTo(-0.088, 6);
  });

  it("positions mode: a converged run must have an atomic residual within the threshold", () => {
    const positions = assessment({
      scope: "atomic_positions",
      optimizer_criterion: "maximum norm of the atomic force rows is below fmax",
      optimizer_rows: { atomic_rows_max: 0.0098, cell_rows_max: null, units: "eV/angstrom (cell rows are scaled by exp_cell_factor)", exp_cell_factor: null },
      physical: { atomic_positions_optimized: true, cell_optimized: false, final_atomic_max_force_ev_per_angstrom: 0.0098, final_atomic_residual_within_requested_fmax: true },
      warnings: [],
    });
    expect(interpretOptimizationResult(record("positions", true, positions)).kind).toBe("assessed");
  });

  it("refuses an assessment whose convergence disagrees with the stored flag", () => {
    const view = interpretOptimizationResult(record("cell", false, assessment({ optimizer_converged: true })));
    expect(view.kind).toBe("invalid");
    if (view.kind !== "invalid") return;
    expect(view.problems.join(" ")).toMatch(/convergence/);
  });

  it("refuses a converged positions or joint run whose atomic residual exceeds the threshold", () => {
    const hidden = assessment({
      scope: "atomic_positions_and_cell",
      physical: { atomic_positions_optimized: true, cell_optimized: true, final_atomic_max_force_ev_per_angstrom: 0.5, final_atomic_residual_within_requested_fmax: false },
      warnings: [],
    });
    const view = interpretOptimizationResult(record("joint", true, hidden));
    expect(view.kind).toBe("invalid");
    if (view.kind !== "invalid") return;
    expect(view.problems.join(" ")).toMatch(/converged run has an atomic residual/);
  });

  it("refuses a cell-mode assessment that claims atomic optimizer rows are non-zero", () => {
    const view = interpretOptimizationResult(
      record("cell", true, assessment({ optimizer_rows: { atomic_rows_max: 0.3, cell_rows_max: 0.004, units: "eV/angstrom (cell rows are scaled by exp_cell_factor)", exp_cell_factor: 4 } })),
    );
    expect(view.kind).toBe("invalid");
  });

  it("refuses an assessment whose scope does not match the mode", () => {
    const view = interpretOptimizationResult(record("positions", true, assessment({ scope: "cell_degrees_of_freedom" })));
    expect(view.kind).toBe("invalid");
  });

  it("treats a record without an assessment as legacy and never reinterprets it", () => {
    expect(interpretOptimizationResult(record("cell", true, undefined))).toEqual({ kind: "legacy" });
  });

  it("step limit: the warning is carried through and convergence is never claimed", () => {
    const limited = assessment({
      optimizer_converged: false,
      warnings: [
        { code: "atomic_positions_fixed", severity: "info" },
        { code: "step_limit_reached", severity: "warning" },
      ],
    });
    const view = interpretOptimizationResult(record("cell", false, limited));
    expect(view.kind).toBe("assessed");
    if (view.kind !== "assessed") return;
    expect(view.optimizerConverged).toBe(false);
    expect(view.warningCodes).toContain("step_limit_reached");
  });
});
