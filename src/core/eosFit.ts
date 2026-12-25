import { invoke } from "@tauri-apps/api/core";

// Desktop contract for the EOS engine. The fit is computed now by the Python/ASE engine through the supervised process boundary
// (operation experimental.eos_fit). This module validates the response shape; the physics is checked by the engine.

export const EOS_FIT_SCHEMA = "averyn.eos-fit/1";
export const EOS_MODELS = ["birchmurnaghan", "murnaghan", "vinet"] as const;
export type EosModel = (typeof EOS_MODELS)[number];
export type EosDataOrigin = "synthetic" | "dft" | "imported";

export type EosFitResult = {
  schema: typeof EOS_FIT_SCHEMA;
  data_origin: EosDataOrigin;
  model: EosModel;
  n_points: number;
  software: { ase_version: string };
  units: Record<string, string>;
  fit: {
    v0_ang3_per_atom: number;
    e0_ev_per_atom: number;
    a0_ang: number;
    b0_gpa: number;
    b1: number;
    b1_defensible: boolean;
    rms_mev_per_atom: number;
    max_abs_mev_per_atom: number;
    inside_interval: boolean;
    residuals_mev: number[];
    curve: { volume_ang3_per_atom: number[]; energy_ev_per_atom: number[] };
  };
  comparison: Array<{
    model: EosModel;
    v0_ang3_per_atom: number;
    e0_ev_per_atom: number;
    a0_ang: number;
    b0_gpa: number;
    b1: number;
    rms_mev_per_atom: number;
    inside_interval: boolean;
  }>;
  sensitivity: { spread: Record<string, number>; leave_one_out: Array<Record<string, unknown>> };
  verdict: string;
  reasons: string[];
  warnings: string[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Validates the response of experimental.eos_fit. Throws on any shape problem; never returns a partial result. */
export function parseEosFitResult(raw: unknown): EosFitResult {
  if (!isRecord(raw)) throw new Error("EOS result is not an object");
  if (raw.schema !== EOS_FIT_SCHEMA) throw new Error("EOS result has an unexpected schema");
  if (!EOS_MODELS.includes(raw.model as EosModel)) throw new Error("EOS result has an unknown model");
  if (raw.data_origin !== "synthetic" && raw.data_origin !== "dft" && raw.data_origin !== "imported") {
    throw new Error("EOS result has an unknown data origin");
  }
  const fit = raw.fit;
  if (!isRecord(fit)) throw new Error("EOS result has no fit");
  for (const key of ["v0_ang3_per_atom", "e0_ev_per_atom", "a0_ang", "b0_gpa", "b1", "rms_mev_per_atom", "max_abs_mev_per_atom"]) {
    if (!finiteNumber(fit[key])) throw new Error(`EOS fit field ${key} is not a finite number`);
  }
  const residuals = fit.residuals_mev;
  const curve = isRecord(fit.curve) ? fit.curve : null;
  if (!Array.isArray(residuals) || !residuals.every(finiteNumber)) throw new Error("EOS residuals are not finite numbers");
  if (!curve || !Array.isArray(curve.volume_ang3_per_atom) || !Array.isArray(curve.energy_ev_per_atom)) {
    throw new Error("EOS curve is missing");
  }
  if (curve.volume_ang3_per_atom.length !== curve.energy_ev_per_atom.length) throw new Error("EOS curve lengths differ");
  if (!Array.isArray(raw.comparison) || raw.comparison.length !== EOS_MODELS.length) {
    throw new Error("EOS comparison must list the three models");
  }
  return raw as unknown as EosFitResult;
}

function newRunId(): string {
  return `eos-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Recomputes the fit for the chosen model on the given series. Nothing is cached: each call is a new engine operation.
 * Rejects when the desktop engine has no configured Python; the message says so and no earlier result is returned.
 */
export async function runEosFit(args: {
  model: EosModel;
  volumesAng3PerAtom: number[];
  energiesEvPerAtom: number[];
  dataOrigin: EosDataOrigin;
}): Promise<EosFitResult> {
  const raw = await invoke<unknown>("run_eos_fit", {
    runId: newRunId(),
    model: args.model,
    volumesAng3PerAtom: args.volumesAng3PerAtom,
    energiesEvPerAtom: args.energiesEvPerAtom,
    dataOrigin: args.dataOrigin,
  });
  return parseEosFitResult(raw);
}
