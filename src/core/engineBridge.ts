import { Channel, invoke } from "@tauri-apps/api/core";
import { isDesktopHost } from "./desktopHost";

export { isDesktopHost };
import type { EngineStructureInput } from "./engineInput";

export type EngineEnvelope = {
  protocol: "averyn.engine-host/1";
  request_id: string;
  status: "ok";
  result: Record<string, unknown>;
};

export type EngineRunSummary = {
  run_id: string;
  finished_at_utc: string;
  operation?: string;
  atom_count?: number;
  potential_energy_ev?: number;
  max_force_ev_per_angstrom?: number;
  points?: number;
  volume_strain_fraction?: number;
  equilibrium_conventional_lattice_angstrom?: number;
  bulk_modulus_gpa?: number;
  steps?: number;
  converged?: boolean;
  equilibrium_volume_per_atom_angstrom3?: number;
  rmse_ev?: number;
  mode?: string;
  optimizer?: string;
  stopped_reason?: string;
  final_potential_energy_ev?: number;
  final_max_generalized_force?: number;
  final_pressure_gpa?: number;
};

export type EngineProgress = {
  type: "progress";
  protocol: "averyn.engine-host/1";
  request_id: string;
  step: number;
  max_steps: number;
  potential_energy_ev: number;
  max_force_ev_per_angstrom: number;
};

export function detectLocalEngine(): Promise<EngineEnvelope> {
  return invoke<EngineEnvelope>("detect_engine_environment");
}

export function runCopperEos(runId: string, points: number, volumeStrain: number): Promise<EngineEnvelope> {
  return invoke<EngineEnvelope>("run_engine_pilot", {
    runId,
    points,
    volumeStrain,
  });
}

export function runCopperStructureStatic(runId: string, structure: EngineStructureInput): Promise<EngineEnvelope> {
  return invoke<EngineEnvelope>("run_engine_structure_static", {
    runId,
    structure,
  });
}

export function runCopperStructureRelax(
  runId: string,
  structure: EngineStructureInput,
  maxSteps: number,
  fmaxEvPerAngstrom: number,
  maxStepAngstrom: number,
  onProgress: (event: EngineProgress) => void,
): Promise<EngineEnvelope> {
  const progressChannel = new Channel<EngineProgress>();
  progressChannel.onmessage = onProgress;
  return invoke<EngineEnvelope>("run_engine_structure_relax", {
    runId,
    structure,
    maxSteps,
    fmaxEvPerAngstrom,
    maxStepAngstrom,
    onProgress: progressChannel,
  });
}

export function runStructureEos(
  runId: string,
  structure: EngineStructureInput,
  points: number,
  volumeStrainFraction: number,
): Promise<EngineEnvelope> {
  return invoke<EngineEnvelope>("run_engine_structure_eos", {
    runId,
    structure,
    points,
    volumeStrainFraction,
  });
}

export type OptimizationMode = "positions" | "cell" | "joint";
export type OptimizerName = "FIRE" | "BFGS";

export function runStructureOptimize(
  runId: string,
  structure: EngineStructureInput,
  mode: OptimizationMode,
  optimizer: OptimizerName,
  fmaxEvPerAngstrom: number,
  maxSteps: number,
  maxStepAngstrom: number,
  onProgress: (event: EngineProgress) => void,
): Promise<EngineEnvelope> {
  const progressChannel = new Channel<EngineProgress>();
  progressChannel.onmessage = onProgress;
  return invoke<EngineEnvelope>("run_engine_structure_optimize", {
    runId,
    structure,
    mode,
    optimizer,
    fmaxEvPerAngstrom,
    maxSteps,
    maxStepAngstrom,
    onProgress: progressChannel,
  });
}

export function cancelCopperEos(runId: string): Promise<boolean> {
  return invoke<boolean>("cancel_engine_pilot", { runId });
}

export function listEngineRuns(): Promise<EngineRunSummary[]> {
  return invoke<EngineRunSummary[]>("list_engine_runs");
}

export function loadEngineRun(runId: string): Promise<Record<string, unknown>> {
  return invoke<Record<string, unknown>>("load_engine_run", { runId });
}

export function saveEngineRun(run: Record<string, unknown>): Promise<void> {
  return invoke<void>("save_engine_run", { run });
}

export function deleteEngineRun(runId: string): Promise<boolean> {
  return invoke<boolean>("delete_engine_run", { runId });
}

export function saveEngineResultHandoff(suggestedName: string, bytes: Uint8Array): Promise<boolean> {
  return invoke<boolean>("save_engine_result_handoff", {
    suggestedName,
    bytes: Array.from(bytes),
  });
}
