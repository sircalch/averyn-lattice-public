import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OptimizationResultView } from "./EnginePilotPanel";
import type { OptimizationAssessment } from "../core/optimizationInterpretation";

// Scientific fixture: the displaced Cu cell-mode run recorded in docs/evidence (fmax 0.02 eV/Å).
// Values are the stored ones; the tests check presentation only, not new physics.
const cell: OptimizationAssessment = {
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
  },
  warnings: [
    { code: "atomic_positions_fixed", severity: "info" },
    { code: "atomic_residual_above_requested_fmax", severity: "warning" },
  ],
  interpretation: "text",
};

function cellRun(assessment?: OptimizationAssessment, converged = true, mode: "positions" | "cell" | "joint" = "cell", finalForce = 0.81476) {
  const cellVectors = [[3.6, 0, 0], [0, 3.6, 0], [0, 0, 3.6]];
  return {
    software: { ase_version: "3.29.0", python_version: "3.12.10", model: "EMT", optimizer: "FIRE", calculator: "EMT" },
    input: {
      mode,
      mode_description: "cell only",
      optimizer: "FIRE" as const,
      constraints: ["FixScaled: all fractional coordinates fixed"],
      structure_name: "fcc Cu displaced",
      atom_count: 4,
      source: { filename: "fcc-cu-displaced.extxyz", byte_length: 124, sha256: "c".repeat(64), hash_basis: "source-text-utf8" },
      fmax_ev_per_angstrom: 0.02,
      max_steps: 100,
      max_step_angstrom: 0.08,
      convergence_criterion: "criterion",
    },
    result: {
      converged,
      stopped_reason: converged ? ("fmax_reached" as const) : ("max_steps_reached" as const),
      steps: 4,
      initial_potential_energy_ev: 0.0133,
      final_potential_energy_ev: 0.0129618,
      energy_change_ev: -0.000318,
      initial_max_force_ev_per_angstrom: 0.80510,
      final_max_force_ev_per_angstrom: finalForce,
      final_max_generalized_force: 0.01577,
      initial_stress: { stress_voigt_gpa: [0, 0, 0, 0, 0, 0], hydrostatic_pressure_gpa: -0.573 },
      final_stress: { stress_voigt_gpa: [0, 0, 0, 0, 0, 0], hydrostatic_pressure_gpa: -0.204 },
      initial_cell: { vectors_angstrom: cellVectors, lengths_angstrom: [3.6, 3.6, 3.6], angles_degrees: [90, 90, 90], volume_angstrom3: 46.656 },
      final_cell: { vectors_angstrom: cellVectors, lengths_angstrom: [3.59684, 3.59654, 3.59654], angles_degrees: [90, 90, 90], volume_angstrom3: 46.5254 },
      initial_positions_angstrom: [],
      final_positions_angstrom: [],
      max_site_displacement_angstrom: 0.00245,
      trace: [],
      ...(assessment ? { assessment } : {}),
    },
    files: [],
    provenance: { limitations: [], method_scope: "scope" },
  };
}

function renderView(run: ReturnType<typeof cellRun>, language: "es" | "en" = "es") {
  return render(
    <OptimizationResultView
      language={language}
      run={run as never}
      applied={false}
      onDownloadJson={vi.fn()}
      onDownloadCsv={vi.fn()}
    />,
  );
}

describe("optimization result presentation by mode", () => {
  afterEach(() => cleanup());

  it("cell mode states that atomic positions are restricted and warns about the high atomic residual", () => {
    renderView(cellRun(cell));
    expect(screen.getByText(/Convergencia de celda: sí/)).toBeTruthy();
    expect(screen.getByText(/posiciones atómicas están restringidas/)).toBeTruthy();
    expect(screen.getByText(/no es una relajación completa/)).toBeTruthy();
    expect(screen.getByText(/Advertencia: la fuerza atómica residual final es 0\.81476 eV\/Å/)).toBeTruthy();
    expect(screen.getByText(/no implica equilibrio atómico/)).toBeTruthy();
  });

  it("cell mode never claims that the whole structure is relaxed", () => {
    renderView(cellRun(cell));
    expect(screen.queryByText(/relajada por completo|totalmente relajad|fully relaxed/i)).toBeNull();
  });

  it("cell mode without a residual warning shows no warning when the atomic residual is within the threshold", () => {
    const within: OptimizationAssessment = {
      ...cell,
      warnings: [{ code: "atomic_positions_fixed", severity: "info" }],
      physical: { ...cell.physical, final_atomic_max_force_ev_per_angstrom: 0.01, final_atomic_residual_within_requested_fmax: true },
    };
    renderView(cellRun(within));
    expect(screen.queryByText(/Advertencia: la fuerza atómica residual/)).toBeNull();
  });

  it("a step-limit cell run is not presented as convergent", () => {
    const limited: OptimizationAssessment = { ...cell, optimizer_converged: false, warnings: [...cell.warnings, { code: "step_limit_reached", severity: "warning" }] };
    renderView(cellRun(limited, false));
    expect(screen.getByText(/Convergencia de celda: no/)).toBeTruthy();
    expect(screen.queryByText(/Convergencia de celda: sí/)).toBeNull();
  });

  it("a record without an assessment is shown as legacy, with its original convergence line and no per-mode claim", () => {
    renderView(cellRun(undefined));
    expect(screen.getByText(/Registro anterior a la evaluación por modo/)).toBeTruthy();
    expect(screen.getByText("Convergencia: sí. La fuerza máxima alcanzó el umbral según el criterio de ASE.")).toBeTruthy();
    expect(screen.queryByText(/Convergencia de celda/)).toBeNull();
  });

  it("an inconsistent assessment is shown as invalid and convergence is not claimed", () => {
    renderView(cellRun({ ...cell, optimizer_converged: false }, true));
    expect(screen.getByRole("alert").textContent).toMatch(/inconsistente/);
    expect(screen.queryByText(/Convergencia de celda: sí/)).toBeNull();
  });

  it("joint mode separates the optimizer criterion from the atomic residual and the stress in GPa", () => {
    const joint: OptimizationAssessment = {
      ...cell,
      scope: "atomic_positions_and_cell",
      optimizer_criterion: "maximum norm over the atomic rows and the three FrechetCellFilter cell rows is below fmax",
      optimizer_rows: { atomic_rows_max: 0.009, cell_rows_max: 0.0053, units: "eV/angstrom (cell rows are scaled by exp_cell_factor)", exp_cell_factor: 4 },
      physical: { atomic_positions_optimized: true, cell_optimized: true, final_atomic_max_force_ev_per_angstrom: 0.01725, final_atomic_residual_within_requested_fmax: true, final_hydrostatic_pressure_gpa: -0.088 },
      warnings: [],
    };
    renderView(cellRun(joint, true, "joint", 0.01725));
    expect(screen.getByText(/Convergencia conjunta: sí/)).toBeTruthy();
    expect(screen.getByText(/0\.80510 → 0\.01725/)).toBeTruthy();
    expect(screen.queryByText(/Advertencia: la fuerza atómica residual/)).toBeNull();
    expect(screen.getByText(/Presión hidrostática inicial → final \(GPa\)/)).toBeTruthy();
  });

  it("English labels are used for the cell-mode warning", () => {
    renderView(cellRun(cell), "en");
    expect(screen.getByText(/Cell convergence: yes/)).toBeTruthy();
    expect(screen.getByText(/Warning: the final residual atomic force is 0\.81476/)).toBeTruthy();
  });
});
