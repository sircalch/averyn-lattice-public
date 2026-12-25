/**
 * Physical interpretation of a geometry optimization, kept separate from the optimizer's own test.
 *
 * The optimizer reports `converged` when ASE's gradient rows are all below the requested threshold.
 * Which rows exist depends on the mode (see `OPTIMIZER_CRITERIA` in
 * scripts/experimental/ase_emt_structure_optimize.py). This module never re-derives the optimizer
 * test from a single number and never reinterprets a stored record: a record without `assessment`
 * (written before optimize assessment existed) is shown as legacy and its original values are kept.
 */

export type OptimizationModeName = "positions" | "cell" | "joint";

export type OptimizationAssessmentWarning = { code: string; severity: string };

export type OptimizationAssessment = {
  assessment_version: number;
  scope: "atomic_positions" | "cell_degrees_of_freedom" | "atomic_positions_and_cell";
  optimizer_criterion: string;
  optimizer_converged: boolean;
  optimizer_rows: { atomic_rows_max: number | null; cell_rows_max: number | null; units: string; exp_cell_factor: number | null };
  physical: {
    atomic_positions_optimized: boolean;
    cell_optimized: boolean;
    final_atomic_max_force_ev_per_angstrom: number;
    final_atomic_residual_within_requested_fmax: boolean;
    final_hydrostatic_pressure_gpa: number;
  };
  warnings: OptimizationAssessmentWarning[];
  interpretation: string;
};

/** The subset of a stored optimization result this module reads. */
export type OptimizationResultForInterpretation = {
  input: { mode: OptimizationModeName; fmax_ev_per_angstrom: number };
  result: { converged: boolean; assessment?: OptimizationAssessment };
};

const SCOPE_BY_MODE: Record<OptimizationModeName, OptimizationAssessment["scope"]> = {
  positions: "atomic_positions",
  cell: "cell_degrees_of_freedom",
  joint: "atomic_positions_and_cell",
};

/** Tolerance for comparing a stored force with the requested threshold; the optimizer evaluates the same forces. */
const FORCE_TOLERANCE = 1e-9;

export type OptimizationInterpretation =
  | { kind: "legacy" }
  | { kind: "invalid"; problems: string[] }
  | {
      kind: "assessed";
      mode: OptimizationModeName;
      scope: OptimizationAssessment["scope"];
      optimizerConverged: boolean;
      atomicResidualEvPerAngstrom: number;
      requestedFmax: number;
      atomicResidualWithinFmax: boolean;
      /** Cell mode only: the cell can converge while atomic residual forces stay above the requested threshold. */
      atomicResidualWarning: boolean;
      atomicPositionsOptimized: boolean;
      cellOptimized: boolean;
      atomicRowsMax: number | null;
      cellRowsMax: number | null;
      hydrostaticPressureGpa: number;
      warningCodes: string[];
      criterion: string;
    };

/**
 * Checks the stored assessment against the stored raw values and the mode. Any mismatch is reported
 * as `invalid` rather than repaired, so a tampered or inconsistent record cannot look convergent.
 */
export function interpretOptimizationResult(run: OptimizationResultForInterpretation): OptimizationInterpretation {
  const assessment = run.result.assessment;
  if (!assessment) return { kind: "legacy" };

  const mode = run.input.mode;
  const requestedFmax = run.input.fmax_ev_per_angstrom;
  const problems: string[] = [];
  if (assessment.scope !== SCOPE_BY_MODE[mode]) problems.push(`scope ${assessment.scope} does not match mode ${mode}`);
  if (assessment.optimizer_converged !== run.result.converged) problems.push("optimizer convergence differs from the stored convergence flag");
  if (assessment.physical.atomic_positions_optimized !== (mode !== "cell")) problems.push("atomic_positions_optimized disagrees with the mode");
  if (assessment.physical.cell_optimized !== (mode !== "positions")) problems.push("cell_optimized disagrees with the mode");

  const residual = assessment.physical.final_atomic_max_force_ev_per_angstrom;
  const withinFmax = residual <= requestedFmax + FORCE_TOLERANCE;
  if (assessment.physical.final_atomic_residual_within_requested_fmax !== withinFmax) {
    problems.push("atomic residual flag disagrees with the stored force and requested threshold");
  }
  // Atomic rows are part of the optimizer test in positions and joint modes, so a converged run must have a small residual.
  if (run.result.converged && mode !== "cell" && !withinFmax) {
    problems.push("converged run has an atomic residual above the requested threshold");
  }
  if (mode === "cell" && assessment.optimizer_rows.atomic_rows_max !== null && assessment.optimizer_rows.atomic_rows_max > FORCE_TOLERANCE) {
    problems.push("cell mode must have zero atomic optimizer rows under FixScaled");
  }

  if (problems.length > 0) return { kind: "invalid", problems };

  return {
    kind: "assessed",
    mode,
    scope: assessment.scope,
    optimizerConverged: assessment.optimizer_converged,
    atomicResidualEvPerAngstrom: residual,
    requestedFmax,
    atomicResidualWithinFmax: withinFmax,
    atomicResidualWarning: assessment.warnings.some((warning) => warning.code === "atomic_residual_above_requested_fmax"),
    atomicPositionsOptimized: assessment.physical.atomic_positions_optimized,
    cellOptimized: assessment.physical.cell_optimized,
    atomicRowsMax: assessment.optimizer_rows.atomic_rows_max,
    cellRowsMax: assessment.optimizer_rows.cell_rows_max,
    hydrostaticPressureGpa: assessment.physical.final_hydrostatic_pressure_gpa,
    warningCodes: assessment.warnings.map((warning) => warning.code),
    criterion: assessment.optimizer_criterion,
  };
}
