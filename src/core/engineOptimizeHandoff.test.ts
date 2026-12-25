import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  createEngineResultHandoff,
  ENGINE_RESULT_FILENAME,
  ENGINE_RESULT_HANDOFF_MANIFEST_FILENAME,
  OPTIMIZE_CONTRACT_EXTENSION,
  OPTIMIZE_EVIDENCE_LEVEL,
  OPTIMIZE_OPERATION,
} from "./engineResultHandoff";
import type { StructureData } from "./structure";

const structure: StructureData = {
  name: "fcc Cu optimize",
  filename: "fcc-cu-displaced.extxyz",
  format: "extxyz",
  sourceText: "1\nLattice=\"3.6 0 0 0 3.6 0 0 0 3.6\"\n",
  sites: [{ id: "1", label: "Cu1", element: "Cu", position: [0, 0, 0] }],
  cell: { vectors: [[3.6, 0, 0], [0, 3.6, 0], [0, 0, 3.6]], lengths: [3.6, 3.6, 3.6], angles: [90, 90, 90], volume: 46.656 },
  pbc: [true, true, true],
  warnings: [],
  metadata: {},
};

const CELL = [[3.6, 0, 0], [0, 3.6, 0], [0, 0, 3.6]];
const FINAL_ENERGY = -0.02;

/**
 * A consistent optimize result for each mode. The assessment is derived from the same mode rules as
 * scripts/experimental/ase_emt_structure_optimize.py; the numbers are fixtures for the contract, not new physics.
 */
function assessmentFor(mode: string, converged: boolean) {
  const warnings: { code: string; severity: string }[] = [];
  if (mode === "cell") warnings.push({ code: "atomic_positions_fixed", severity: "info" });
  const atomicResidual = mode === "cell" ? 0.8 : 0.005;
  if (mode === "cell" && atomicResidual > 0.01) warnings.push({ code: "atomic_residual_above_requested_fmax", severity: "warning" });
  if (!converged) warnings.push({ code: "step_limit_reached", severity: "warning" });
  const scope = mode === "positions" ? "atomic_positions" : mode === "cell" ? "cell_degrees_of_freedom" : "atomic_positions_and_cell";
  return {
    assessment_version: 1,
    scope,
    optimizer_criterion: "criterion",
    optimizer_converged: converged,
    optimizer_rows: { atomic_rows_max: mode === "cell" ? 0 : 0.005, cell_rows_max: mode === "positions" ? null : 0.004, units: "eV/angstrom (cell rows are scaled by exp_cell_factor)", exp_cell_factor: mode === "positions" ? null : 1 },
    physical: {
      atomic_positions_optimized: mode !== "cell",
      cell_optimized: mode !== "positions",
      final_atomic_max_force_ev_per_angstrom: atomicResidual,
      final_atomic_residual_within_requested_fmax: atomicResidual <= 0.01,
      final_hydrostatic_pressure_gpa: -0.2,
      units: { atomic_force: "eV/angstrom", pressure: "GPa" },
    },
    warnings,
    interpretation: "text",
  };
}

function optimizeRun(overrides: { mode?: string; converged?: boolean; stoppedReason?: string; optimizer?: string; calculator?: string; maxSteps?: number; withAssessment?: boolean } = {}): Record<string, unknown> {
  const converged = overrides.converged ?? true;
  const mode = overrides.mode ?? "positions";
  const steps = converged ? 12 : 100;
  const withAssessment = overrides.withAssessment ?? true;
  return {
    schema: "averyn.materials-engine-run/5",
    run_id: "optimize-run-1",
    started_at_utc: "2026-11-06T06:00:00.000Z",
    finished_at_utc: "2026-11-06T06:00:02.000Z",
    request: {
      operation: OPTIMIZE_OPERATION,
      structure: {
        sites: structure.sites.map((site) => ({ id: site.id, element: site.element, position: site.position })),
        cell: { vectors: structure.cell!.vectors, volume: structure.cell!.volume },
        pbc: [true, true, true],
        source: { filename: "fcc-cu-displaced.extxyz", sha256: "b".repeat(64) },
      },
    },
    engine_response: {
      protocol: "averyn.engine-host/1",
      request_id: "optimize-run-1",
      status: "ok",
      result: {
        schema: "averyn.engine-structure-optimize-result/1",
        software: { model: "Effective Medium Theory (EMT)", ase_version: "3.29.0", optimizer: overrides.optimizer ?? "FIRE" },
        input: {
          mode,
          optimizer: overrides.optimizer ?? "FIRE",
          calculator: overrides.calculator ?? "EMT",
          force_convention: "unconstrained-calculator-forces",
          fmax_ev_per_angstrom: 0.01,
          max_steps: overrides.maxSteps ?? 100,
          max_step_angstrom: 0.2,
          constraints: mode === "cell" ? ["FixScaled: all fractional coordinates fixed"] : [],
          convergence_criterion: "criterion text",
          source: { filename: "fcc-cu-displaced.extxyz", sha256: "b".repeat(64) },
        },
        result: {
          converged,
          stopped_reason: overrides.stoppedReason ?? (converged ? "fmax_reached" : "max_steps_reached"),
          steps,
          final_potential_energy_ev: FINAL_ENERGY,
          final_max_force_ev_per_angstrom: mode === "cell" ? 0.8 : 0.005,
          final_max_generalized_force: 0.005,
          initial_cell: { vectors_angstrom: CELL, lengths_angstrom: [3.6, 3.6, 3.6], angles_degrees: [90, 90, 90], volume_angstrom3: 46.656 },
          final_cell: { vectors_angstrom: CELL, lengths_angstrom: [3.6, 3.6, 3.6], angles_degrees: [90, 90, 90], volume_angstrom3: 46.656 },
          final_positions_angstrom: [[0, 0, 0]],
          trace: [
            { step: 0, potential_energy_ev: 0.01, max_force_ev_per_angstrom: 0.8 },
            { step: steps, potential_energy_ev: FINAL_ENERGY, max_force_ev_per_angstrom: 0.005 },
          ],
          ...(withAssessment ? { assessment: assessmentFor(mode, converged) } : {}),
        },
        provenance: { limitations: ["EMT is an approximate model."] },
      },
    },
  };
}

describe("createEngineResultHandoff for optimization results", () => {
  it("writes optimize-3 with the final structure, evidence level, cell history, constraints and assessment summary", async () => {
    const output = await createEngineResultHandoff(structure, optimizeRun({ mode: "cell" }), new Date("2026-11-06T06:01:00.000Z"));
    const entries = unzipSync(output.bytes);
    const manifest = JSON.parse(strFromU8(entries[ENGINE_RESULT_HANDOFF_MANIFEST_FILENAME]!)) as typeof output.manifest;
    expect(manifest.run.operation).toBe(OPTIMIZE_OPERATION);
    expect(manifest.run.operation).not.toMatch(/_relax$/);
    expect(manifest.schemaVersion).toBe(1);
    // optimize-3: the final structure is a second hashed member; the historical optimize-2 shape is unchanged otherwise.
    expect(OPTIMIZE_CONTRACT_EXTENSION).toBe("optimize-3");
    expect(Object.keys(entries).sort()).toEqual(["engine-result-handoff.json", "engine-result.json", "ro-crate-metadata.json", "structure-final.extxyz", "structure.extxyz"]);
    expect(manifest.optimization?.finalStructure).toEqual({
      filename: "structure-final.extxyz",
      byteLength: strFromU8(entries["structure-final.extxyz"]!).length,
      sha256: expect.any(String),
      atomCount: 1,
      cellVectorsAngstrom: CELL,
      coordinateUnit: "angstrom",
    });
    expect(manifest.optimization).toEqual({
      finalStructure: expect.any(Object),
      contractExtension: OPTIMIZE_CONTRACT_EXTENSION,
      mode: "cell",
      optimizer: "FIRE",
      calculator: "EMT",
      calculatorModel: "ase.calculators.emt.EMT",
      calculatorVersion: "3.29.0",
      fmaxEvPerAngstrom: 0.01,
      maxSteps: 100,
      maxStepAngstrom: 0.2,
      converged: true,
      stoppedReason: "fmax_reached",
      steps: 12,
      constraints: ["FixScaled: all fractional coordinates fixed"],
      convergenceCriterion: "criterion text",
      initialCellVectorsAngstrom: CELL,
      finalCellVectorsAngstrom: CELL,
      trajectoryPoints: 2,
      finalPotentialEnergyEv: FINAL_ENERGY,
      finalAtomicMaxForceEvPerAngstrom: 0.8,
      assessment: {
        scope: "cell_degrees_of_freedom",
        optimizerConverged: true,
        atomicResidualEvPerAngstrom: 0.8,
        atomicResidualWithinFmax: false,
        warningCodes: ["atomic_positions_fixed", "atomic_residual_above_requested_fmax"],
      },
      evidenceLevel: OPTIMIZE_EVIDENCE_LEVEL,
    });
    expect(OPTIMIZE_EVIDENCE_LEVEL).toBe("unverified-model");
    expect(manifest.result.valueUnits.final_cell).toMatch(/^angstrom .*degrees/);
    expect(manifest.result.valueUnits.final_stress).toBe("GPa");
    expect(JSON.parse(strFromU8(entries[ENGINE_RESULT_FILENAME]!))).toEqual(optimizeRun({ mode: "cell" }));
  });

  it("explains the cell-mode warnings in the manifest and labels the evidence level", async () => {
    const output = await createEngineResultHandoff(structure, optimizeRun({ mode: "cell" }));
    expect(output.manifest.warnings.join(" ")).toMatch(/Cell mode: atomic positions were fixed/);
    expect(output.manifest.warnings.join(" ")).toMatch(/Cell convergence does not imply atomic equilibrium/);
    expect(output.manifest.warnings.join(" ")).toMatch(/Evidence level: unverified-model/);
  });

  it("records a non-converged step-limit run as such and never as converged", async () => {
    const output = await createEngineResultHandoff(structure, optimizeRun({ converged: false }));
    expect(output.manifest.optimization?.converged).toBe(false);
    expect(output.manifest.optimization?.stoppedReason).toBe("max_steps_reached");
    expect(output.manifest.optimization?.assessment.warningCodes).toContain("step_limit_reached");
  });

  it.each([
    ["an unknown mode", { mode: "volume" }],
    ["an unknown optimizer", { optimizer: "LBFGS" }],
    ["a non-EMT calculator", { calculator: "DFT" }],
    ["a convergence flag contradicting its stop reason", { converged: true, stoppedReason: "max_steps_reached" }],
    ["a step limit beyond the contract", { maxSteps: 500 }],
  ])("refuses %s", async (_label, overrides) => {
    await expect(createEngineResultHandoff(structure, optimizeRun(overrides as never))).rejects.toThrow(/optimization|invalid/i);
  });

  it("refuses a result without the per-mode assessment: optimize-2 must state its physical reading", async () => {
    await expect(createEngineResultHandoff(structure, optimizeRun({ withAssessment: false }))).rejects.toThrow(/assessment \(rerun/);
  });

  it("refuses an assessment that disagrees with the stored convergence flag", async () => {
    const run = optimizeRun({ mode: "cell" });
    const result = (run.engine_response as { result: { result: { assessment: { optimizer_converged: boolean } } } }).result.result;
    result.assessment.optimizer_converged = false;
    await expect(createEngineResultHandoff(structure, run)).rejects.toThrow(/assessment \(optimizer convergence/);
  });

  it("refuses a trajectory whose last point does not match the final energy", async () => {
    const run = optimizeRun();
    const result = (run.engine_response as { result: { result: { trace: { potential_energy_ev: number }[] } } }).result.result;
    result.trace[result.trace.length - 1]!.potential_energy_ev = 0.5;
    await expect(createEngineResultHandoff(structure, run)).rejects.toThrow(/trajectory end against final energy/);
  });

  it("refuses a legacy result that does not declare the unconstrained force convention", async () => {
    const run = optimizeRun();
    delete ((run.engine_response as { result: { input: Record<string, unknown> } }).result.input).force_convention;
    await expect(createEngineResultHandoff(structure, run)).rejects.toThrow(/force convention/);
  });

  it("still refuses operations outside the controlled list", async () => {
    const run = optimizeRun();
    (run.request as { operation: string }).operation = "experimental.emt_structure_mystery";
    await expect(createEngineResultHandoff(structure, run)).rejects.toThrow(/registered structure calculations/);
  });
});
