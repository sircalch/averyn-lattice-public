import { invoke } from "@tauri-apps/api/core";
import { formatMevPerAtom } from "./formatEnergy";

export { formatMevPerAtom };
import { convergenceSteps as coreSteps, convergenceVerdict as coreVerdict, type CoreConvergencePoint } from "./convergenceCore";

// Typed bridge to the GPAW static operations (experimental). The frontend supplies only validated data:
// structure, preset, timeout and a run identifier. The interpreter, distribution and host script are trusted
// configuration on the Rust side and are never accepted from here.

export const GPAW_PRESET_NAME = "gpaw-static-pw-pbe-v1";
export const GPAW_ALLOWED_ELEMENTS = ["Al", "Cu", "Si"] as const;
export const GPAW_MAX_ATOMS = 8;
export const GPAW_MIN_NEAREST_NEIGHBOR_ANGSTROM = 1.5;
export const GPAW_MAX_CELL_LENGTH_ANGSTROM = 25;
export const GPAW_MAX_TIMEOUT_S = 600;

// Limits mirror PRESET_LIMITS in scripts/experimental/dft_gpaw_adapter.py. Keep them identical.
export const GPAW_PRESET_LIMITS = {
  ecut_ev: { min: 200, max: 1000, unit: "eV" },
  kpts_per_axis: { min: 1, max: 12, unit: "points per axis" },
  smearing_ev: { min: 0.001, max: 0.2, unit: "eV" },
  scf_energy_tolerance_ev: { min: 1e-8, max: 1e-3, unit: "eV per valence electron" },
  max_scf_iterations: { min: 10, max: 300, unit: "iterations" },
} as const;

// Mirrors KPOINT_POLICIES in scripts/experimental/dft_gpaw_adapter.py. "gamma" is the default: the Γ-centred mesh.
export const GPAW_KPOINT_POLICIES = ["gamma", "monkhorst-pack"] as const;
export type GpawKpointPolicy = (typeof GPAW_KPOINT_POLICIES)[number];
export const GPAW_DEFAULT_KPOINT_POLICY: GpawKpointPolicy = "gamma";

export type GpawPreset = {
  name: typeof GPAW_PRESET_NAME;
  kpoint_policy: GpawKpointPolicy;
  functional: "PBE";
  mode: "pw";
  ecut_ev: number;
  kpts_per_axis: number;
  smearing_ev: number;
  spin: "unpolarized";
  scf_energy_tolerance_ev: number;
  max_scf_iterations: number;
};

export type GpawDetection = {
  status: string;
  location: string;
  gpaw_version: string | null;
  ase_version: string | null;
  python_version: string | null;
  missing_paw: string[];
  functional: boolean;
  message: string;
};

export type GpawRunState =
  | "starting"
  | "running"
  | "cancelling"
  | "pending_reconciliation"
  | "supervisor_lost"
  | "completed"
  | "not_converged"
  | "error"
  | "timeout"
  | "cancelled"
  | "start_failed"
  | "cleanup_unconfirmed"
  | "unknown";

// Evidence state of a run, reported by the host separately from the calculation state. "completed" never means "finalized".
export type GpawEvidenceStatus = "finalized" | "finalizing" | "not_finalized" | "finalization_failed" | "not_started" | string;

export type GpawRunStatus = {
  run_id: string;
  state: GpawRunState;
  reconciled: string | null;
  run_dir: string;
  result: GpawRunResult | null;
  launch: Record<string, unknown> | null;
  cleanup: { clean?: boolean; found_before?: unknown[]; remaining_after?: unknown[]; actions?: unknown[] } | null;
  cancel: Record<string, unknown> | null;
  live_processes: number;
  classification: string | null;
  request?: GpawRunRequest | null;
  evidence?: { status: GpawEvidenceStatus } | null;
  integrity?: {
    evidence_status?: GpawEvidenceStatus;
    final_log_sha256: string | null;
    final_log_bytes?: number | null;
    finalized_utc?: string | null;
    result_recorded_log_sha256: string | null;
    log_matches_result: boolean | null;
  } | null;
  supervisor?: { mode: string; guard_alive: boolean | null; work_unit_state: string | null; work_unit_result: string | null } | null;
};

// The validated request as the host stored it in request.json (structure in the runner's shape, plus the preset).
export type GpawRunRequest = {
  structure?: {
    cell_vectors_angstrom?: number[][];
    sites?: Array<{ element: string; position_angstrom: number[] }>;
    pbc?: boolean[];
  };
  preset?: Partial<GpawPreset> & Record<string, unknown>;
};

export type GpawRunResult = {
  status: string;
  error: string | null;
  energy_free_ev: number | null;
  energy_extrapolated_t0_ev: number | null;
  smearing_contribution_ev: number | null;
  fermi_level_ev: number | null;
  valence_electrons: number | null;
  scf_converged: boolean | null;
  iterations: number | null;
  wall_seconds: number | null;
  engine: { name: string; version: string };
  ase_version: string;
  python: string;
  parameters: Record<string, unknown>;
  setups: Array<{ element: string; file: string; sha256: string }>;
  log_sha256: string | null;
  // Effective k-point data as GPAW used it (after the SCF). Absent in runs recorded before the policy existed.
  kpoint_policy?: string;
  kpoint_grid?: { size: number[]; gamma: boolean } | null;
  full_mesh_points?: number | null;
  irreducible_points?: number | null;
  contains_gamma?: boolean | null;
  max_rss_kb?: number | null;
};

// Same shape the host validator (dft_gpaw_adapter.validate_structure) reads: cell.vectors, sites[].position.
export type GpawStructureInput = {
  cell: { vectors: number[][] };
  sites: Array<{ element: string; position: number[] }>;
  pbc: boolean[];
};

export function detectGpaw(): Promise<{ detection: GpawDetection }> {
  return invoke("gpaw_detect");
}

export function startGpawStatic(structure: GpawStructureInput, preset: GpawPreset, timeoutS: number): Promise<Record<string, unknown>> {
  return invoke("gpaw_start_static", { structure, preset, timeoutS });
}

export function gpawRunStatus(runId: string): Promise<GpawRunStatus> {
  return invoke("gpaw_run_status", { runId });
}

export function cancelGpawRun(runId: string): Promise<{ cleanup: GpawRunStatus["cleanup"]; clean: boolean }> {
  return invoke("gpaw_cancel_run", { runId });
}

export function listGpawRuns(): Promise<Array<Record<string, unknown>>> {
  return invoke("gpaw_list_runs");
}

export function loadGpawRun(runId: string): Promise<Record<string, unknown>> {
  return invoke("gpaw_load_run", { runId });
}

export type PreflightCheck = { id: string; ok: boolean; message: string };

export type StructureLike = {
  cell?: { vectors: readonly (readonly number[])[] } | null;
  sites: ReadonlyArray<{ element: string; position: readonly number[] }>;
  pbc: readonly boolean[];
};

/** Pure preflight of the structure against the pilot's limits. Returns explicit messages for each check. */
export function preflightStructure(structure: StructureLike | null | undefined): { checks: PreflightCheck[]; input: GpawStructureInput | null } {
  const checks: PreflightCheck[] = [];
  if (!structure) {
    return { checks: [{ id: "structure", ok: false, message: "Select a structure in the Builder." }], input: null };
  }
  const vectors = structure.cell?.vectors;
  checks.push({ id: "cell", ok: Array.isArray(vectors) && vectors.length === 3, message: "A periodic cell with three vectors is required." });
  const periodic = Array.isArray(structure.pbc) && structure.pbc.length === 3 && structure.pbc.every(Boolean);
  checks.push({ id: "periodicity", ok: periodic, message: "The structure must be periodic on all three axes." });
  const elements = [...new Set(structure.sites.map((site) => site.element))];
  const allowed = elements.every((element) => (GPAW_ALLOWED_ELEMENTS as readonly string[]).includes(element));
  checks.push({
    id: "elements",
    ok: allowed && elements.length > 0,
    message: `Supported elements: ${GPAW_ALLOWED_ELEMENTS.join(", ")}. Found: ${elements.join(", ") || "none"}.`,
  });
  checks.push({
    id: "atom_count",
    ok: structure.sites.length >= 1 && structure.sites.length <= GPAW_MAX_ATOMS,
    message: `At most ${GPAW_MAX_ATOMS} atoms in the pilot (found ${structure.sites.length}).`,
  });
  const finite = (vectors ?? []).every((row) => row.length === 3 && row.every(Number.isFinite));
  const lengths = (vectors ?? []).map((row) => { const [x, y, z] = vec3(row); return Math.hypot(x, y, z); });
  const lengthOk = finite && lengths.every((length) => length > 0 && length <= GPAW_MAX_CELL_LENGTH_ANGSTROM);
  checks.push({ id: "cell_length", ok: lengthOk, message: `Each cell vector must be 0 to ${GPAW_MAX_CELL_LENGTH_ANGSTROM} angstrom.` });
  const nearest = nearestNeighbourDistance(structure);
  checks.push({
    id: "overlap",
    ok: nearest !== null && nearest >= GPAW_MIN_NEAREST_NEIGHBOR_ANGSTROM,
    message: `Sites must be at least ${GPAW_MIN_NEAREST_NEIGHBOR_ANGSTROM} angstrom apart (periodic images included).`,
  });
  const ok = checks.every((check) => check.ok);
  const input: GpawStructureInput | null = ok && vectors
    ? {
        cell: { vectors: vectors.map((row) => [...row]) },
        sites: structure.sites.map((site) => ({ element: site.element, position: [...site.position] })),
        pbc: [true, true, true],
      }
    : null;
  return { checks, input };
}

function vec3(row: readonly number[] | undefined): [number, number, number] {
  return [row?.[0] ?? 0, row?.[1] ?? 0, row?.[2] ?? 0];
}

function nearestNeighbourDistance(structure: StructureLike): number | null {
  const vectors = structure.cell?.vectors;
  if (!vectors || vectors.length !== 3 || structure.sites.length === 0) return null;
  const [v0, v1, v2] = [vec3(vectors[0]), vec3(vectors[1]), vec3(vectors[2])];
  let best = Number.POSITIVE_INFINITY;
  for (const site of structure.sites) {
    for (const other of structure.sites) {
      for (let a = -1; a <= 1; a += 1) {
        for (let b = -1; b <= 1; b += 1) {
          for (let c = -1; c <= 1; c += 1) {
            if (site === other && a === 0 && b === 0 && c === 0) continue;
            const p = vec3(site.position);
            const q = vec3(other.position);
            const sx = a * v0[0] + b * v1[0] + c * v2[0];
            const sy = a * v0[1] + b * v1[1] + c * v2[1];
            const sz = a * v0[2] + b * v1[2] + c * v2[2];
            const d = Math.hypot(q[0] + sx - p[0], q[1] + sy - p[1], q[2] + sz - p[2]);
            if (d < best) best = d;
          }
        }
      }
    }
  }
  return Number.isFinite(best) ? best : null;
}

export type PresetField = keyof typeof GPAW_PRESET_LIMITS;

export type PresetErrorField = PresetField | "kpoint_policy";

/** Pure validation of the preset fields, with the limit and unit that each message refers to. */
export function validatePreset(
  values: Record<PresetField, number>,
  kpointPolicy: unknown = GPAW_DEFAULT_KPOINT_POLICY,
): { errors: Partial<Record<PresetErrorField, string>>; preset: GpawPreset | null } {
  const errors: Partial<Record<PresetErrorField, string>> = {};
  (Object.keys(GPAW_PRESET_LIMITS) as PresetField[]).forEach((field) => {
    const limit = GPAW_PRESET_LIMITS[field];
    const value = values[field];
    if (!Number.isFinite(value)) {
      errors[field] = `Enter a number.`;
    } else if (value < limit.min || value > limit.max) {
      errors[field] = `Must be between ${limit.min} and ${limit.max} ${limit.unit}.`;
    } else if ((field === "kpts_per_axis" || field === "max_scf_iterations") && !Number.isInteger(value)) {
      errors[field] = "Must be a whole number.";
    }
  });
  const policy = typeof kpointPolicy === "string" && (GPAW_KPOINT_POLICIES as readonly string[]).includes(kpointPolicy)
    ? (kpointPolicy as GpawKpointPolicy)
    : null;
  if (policy === null) errors.kpoint_policy = `Choose a k-point mesh: ${GPAW_KPOINT_POLICIES.join(" or ")}.`;
  if (Object.keys(errors).length > 0 || policy === null) return { errors, preset: null };
  return {
    errors,
    preset: {
      name: GPAW_PRESET_NAME,
      kpoint_policy: policy,
      functional: "PBE",
      mode: "pw",
      ecut_ev: values.ecut_ev,
      kpts_per_axis: values.kpts_per_axis,
      smearing_ev: values.smearing_ev,
      spin: "unpolarized",
      scf_energy_tolerance_ev: values.scf_energy_tolerance_ev,
      max_scf_iterations: values.max_scf_iterations,
    },
  };
}

export type KpointMeshDescription = { title: string; meaning: string; fullMesh: string };

/** What the chosen mesh means, with the full mesh size before symmetry reduction. Language is only es or en. */
export function describeKpointMesh(policy: GpawKpointPolicy, size: number, language: "es" | "en"): KpointMeshDescription {
  const count = Number.isInteger(size) && size > 0 ? size ** 3 : null;
  const fullMesh = count === null
    ? (language === "es" ? "Malla no válida." : "Invalid mesh.")
    : (language === "es"
      ? `${size}×${size}×${size} = ${count} puntos antes de aplicar simetría.`
      : `${size}×${size}×${size} = ${count} points before symmetry reduction.`);
  if (policy === "gamma") {
    return {
      title: language === "es" ? "Γ-centrada (por defecto)" : "Γ-centred (default)",
      meaning: language === "es"
        ? "La malla incluye el punto Γ (k = 0). Es la malla de la serie histórica."
        : "The mesh includes the Γ point (k = 0). It is the mesh used by the historical series.",
      fullMesh,
    };
  }
  return {
    title: "Monkhorst–Pack",
    meaning: language === "es"
      ? "Malla de Monkhorst–Pack: con N par se desplaza medio paso y no incluye Γ; con N impar incluye Γ."
      : "Monkhorst–Pack mesh: for even N it is shifted by half a step and does not include Γ; for odd N it includes Γ.",
    fullMesh,
  };
}

/** Policy of a stored request. Records written before the policy existed are Γ-centred by definition. */
export function kpointPolicyOf(value: unknown): GpawKpointPolicy | null {
  if (value === undefined || value === null) return GPAW_DEFAULT_KPOINT_POLICY;
  return typeof value === "string" && (GPAW_KPOINT_POLICIES as readonly string[]).includes(value) ? (value as GpawKpointPolicy) : null;
}

export type GpawRunSummary = {
  runId: string;
  state: GpawRunState;
  finalized: boolean;
  evidence: GpawEvidenceStatus;
  kpointPolicy: GpawKpointPolicy | null;
  kpointsPerAxis: number | null;
  ecutEv: number | null;
  atoms: number | null;
  energyExtrapolatedEv: number | null;
  energyPerAtomEv: number | null;
  scfConverged: boolean | null;
  iterations: number | null;
  runtimeS: number | null;
  maxMemoryMb: number | null;
  logMatches: boolean | null;
  engineVersion: string | null;
  aseVersion: string | null;
  // Fingerprint of the PAW datasets used (element and file SHA-256). Null when the record does not state them.
  pawFingerprint: string | null;
  // Data a comparison needs that this record does not state. Runs with missing data are never compared.
  missingForComparison: string[];
  // Runs with the same key differ only in the varied parameters (k mesh and cutoff), so their energies can be compared.
  compatibilityKey: string | null;
  origin: RunOrigin | null;
};

/** Where a stored run's evidence comes from. Set by the local index; absent for runs the index does not know. */
export type RunOrigin = {
  // Evidence file the run was imported from (name only; the file itself is never modified).
  importedFrom?: string | null;
  // "finalized_original": the run directory holds its own manifest. "historical_pre_finalization": the run was made
  // before the finalization system existed and has no manifest in its directory.
  evidenceOrigin?: "finalized_original" | "historical_pre_finalization" | null;
  // External supplement: a manifest kept outside the run directory. It is never presented as the original manifest.
  supplement?: { kind: "external_backfill"; path: string; logMatchesResult: boolean | null } | null;
};

function roundCoordinate(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value * 1e6) / 1e6 : null;
}

/** Pure summary of one run status, built from the host's record. Evidence and calculation state stay apart. */
export function summarizeRun(status: GpawRunStatus, origin: RunOrigin | null = null): GpawRunSummary {
  const request = status.request ?? null;
  const preset = request?.preset ?? {};
  const result = status.result;
  const sites = request?.structure?.sites ?? [];
  const atoms = sites.length > 0 ? sites.length : null;
  const evidence: GpawEvidenceStatus = status.evidence?.status ?? status.integrity?.evidence_status ?? "not_started";
  const policy = kpointPolicyOf(preset.kpoint_policy);
  const kpointsPerAxis = typeof preset.kpts_per_axis === "number" ? preset.kpts_per_axis : null;
  const ecutEv = typeof preset.ecut_ev === "number" ? preset.ecut_ev : null;
  const energy = result?.energy_extrapolated_t0_ev ?? null;
  const cell = request?.structure?.cell_vectors_angstrom ?? null;
  const pawFingerprint = result?.setups && result.setups.length > 0 && result.setups.every((s) => typeof s?.sha256 === "string")
    ? JSON.stringify(result.setups.map((s) => [s.element, s.sha256]).sort())
    : null;
  const structureKey = atoms === null || cell === null ? null : JSON.stringify({
    cell: cell.map((row) => row.map(roundCoordinate)),
    sites: sites.map((site) => [site.element, site.position_angstrom.map(roundCoordinate)]),
    pbc: request?.structure?.pbc ?? null,
  });
  // Every parameter that a comparison must hold constant. Anything missing is listed, and the run is not compared.
  const required: Array<[string, unknown]> = [
    ["structure", structureKey],
    ["kpoint_policy", policy],
    ["engine version", result?.engine?.version ?? null],
    ["ASE version", result?.ase_version ?? null],
    ["PAW datasets", pawFingerprint],
    ["functional", preset.functional ?? null],
    ["mode", preset.mode ?? null],
    ["smearing", preset.smearing_ev ?? null],
    ["spin", preset.spin ?? null],
    ["SCF tolerance", preset.scf_energy_tolerance_ev ?? null],
    ["SCF iterations", preset.max_scf_iterations ?? null],
    ["energy", energy],
    ["k-mesh and cutoff", kpointsPerAxis !== null && ecutEv !== null ? "present" : null],
  ];
  const missingForComparison = required.filter(([, value]) => value === null || value === undefined).map(([name]) => name);
  const compatibilityKey = missingForComparison.length > 0 ? null : JSON.stringify({
    structure: structureKey,
    policy,
    engine: result?.engine?.version,
    ase: result?.ase_version,
    paw: pawFingerprint,
    functional: preset.functional,
    mode: preset.mode,
    smearing_ev: preset.smearing_ev,
    spin: preset.spin,
    scf_energy_tolerance_ev: preset.scf_energy_tolerance_ev,
    max_scf_iterations: preset.max_scf_iterations,
  });
  return {
    runId: status.run_id,
    state: status.state,
    finalized: evidence === "finalized",
    evidence,
    kpointPolicy: policy,
    kpointsPerAxis,
    ecutEv,
    atoms,
    energyExtrapolatedEv: energy,
    energyPerAtomEv: energy !== null && atoms !== null ? energy / atoms : null,
    scfConverged: result?.scf_converged ?? null,
    iterations: result?.iterations ?? null,
    runtimeS: result?.wall_seconds ?? null,
    maxMemoryMb: typeof result?.max_rss_kb === "number" ? result.max_rss_kb / 1024 : null,
    logMatches: status.integrity?.log_matches_result ?? null,
    engineVersion: result?.engine?.version ?? null,
    aseVersion: result?.ase_version ?? null,
    pawFingerprint,
    missingForComparison,
    compatibilityKey,
    origin,
  };
}

export type ConvergenceVariable = "kpointsPerAxis" | "ecutEv";
export type ConvergenceStep = { from: number; to: number; deltaMevPerAtom: number; accepted: boolean };
export type ConvergencePoint = Pick<GpawRunSummary, "runId" | "kpointsPerAxis" | "ecutEv" | "energyPerAtomEv" | "scfConverged" | "finalized" | "evidence" | "atoms" | "state" | "origin" | "logMatches">
  & { energyExtrapolatedEv: number | null };

/**
 * Classes of evidence. A missing manifest in a run directory is NOT, by itself, a lost supervisor: the class states what
 * the persisted files show and where the run came from. Historical records are never presented as finalized originals.
 */
export type EvidenceClass =
  | "finalized_original"
  | "external_backfill"
  | "external_supplement_log_differs"
  | "external_supplement_unverified"
  | "pre_finalization_historical"
  | "supervisor_lost"
  | "finalization_failed"
  | "finalizing"
  | "not_started"
  | "unknown";

const EVIDENCE_CLASS_TEXT: Record<EvidenceClass, { es: string; en: string }> = {
  finalized_original: {
    es: "finalizada: manifiesto original en el directorio del run",
    en: "finalized: original manifest in the run directory",
  },
  external_backfill: {
    es: "sin manifiesto original; suplemento externo (backfill) que coincide con el hash del resultado",
    en: "no original manifest; external supplement (backfill) matching the result's log hash",
  },
  external_supplement_log_differs: {
    es: "sin manifiesto original; suplemento externo. El log final difiere del hash del resultado: crecimiento posterior documentado, no un fallo del cálculo",
    en: "no original manifest; external supplement. The final log differs from the result's hash: documented growth after the result, not a calculation failure",
  },
  external_supplement_unverified: {
    es: "sin manifiesto original; suplemento externo cuya coincidencia con el resultado no está verificada",
    en: "no original manifest; external supplement whose match with the result is not verified",
  },
  pre_finalization_historical: {
    es: "histórica: anterior al sistema de finalización; sin manifiesto en el directorio. No es una pérdida del supervisor",
    en: "historical: predates the finalization system; no manifest in the directory. Not a supervisor loss",
  },
  supervisor_lost: {
    es: "supervisor perdido antes de cerrar el run (registrado por el host)",
    en: "supervisor lost before the run closed (recorded by the host)",
  },
  finalization_failed: { es: "fallo al escribir la finalización", en: "finalization failed" },
  finalizing: { es: "finalizando: el supervisor aún no ha cerrado la evidencia", en: "finalizing: the supervisor has not closed the evidence yet" },
  not_started: { es: "no iniciada", en: "not started" },
  unknown: {
    es: "sin manifiesto y sin origen registrado: estado desconocido a partir de los archivos",
    en: "no manifest and no recorded origin: state unknown from the files",
  },
};

/** Classifies a run's evidence from its host-reported evidence state, its calculation state and its recorded origin. */
export function classifyEvidence(summary: Pick<GpawRunSummary, "evidence" | "state" | "origin" | "logMatches">): EvidenceClass {
  const { evidence, state, origin } = summary;
  if (evidence === "finalized") return "finalized_original";
  if (state === "supervisor_lost") return "supervisor_lost";
  if (evidence === "finalization_failed") return "finalization_failed";
  if (evidence === "finalizing") return "finalizing";
  if (evidence === "not_started") return "not_started";
  if (evidence === "not_finalized") {
    const supplement = origin?.supplement ?? null;
    if (supplement) {
      if (supplement.logMatchesResult === true) return "external_backfill";
      if (supplement.logMatchesResult === false) return "external_supplement_log_differs";
      return "external_supplement_unverified";
    }
    if (origin?.evidenceOrigin === "historical_pre_finalization") return "pre_finalization_historical";
  }
  return "unknown";
}

/** Text for an evidence class in the requested language. */
export function evidenceClassLabel(evidenceClass: EvidenceClass, language: "es" | "en"): string {
  return EVIDENCE_CLASS_TEXT[evidenceClass][language];
}

/** Text for a raw evidence state, used where no origin is known. Unknown states are shown as reported. */
export function evidenceLabel(evidence: string, language: "es" | "en"): string {
  const cls: EvidenceClass | null = evidence === "finalized" ? "finalized_original"
    : evidence === "finalizing" ? "finalizing"
    : evidence === "finalization_failed" ? "finalization_failed"
    : evidence === "not_started" ? "not_started"
    : evidence === "not_finalized" ? "unknown"
    : null;
  return cls ? evidenceClassLabel(cls, language) : evidence;
}

/** Number shown with its magnitude kept: tiny differences use exponential notation instead of rounding to zero. */

/**
 * Steps between consecutive points of one series, sorted by the varied parameter. Mirrors series_steps in
 * scripts/experimental/gpaw_convergence_v2.py: a step is accepted when its magnitude is within the tolerance (inclusive).
 */
export function convergenceSteps(points: ConvergencePoint[], variable: ConvergenceVariable, toleranceMevPerAtom: number): ConvergenceStep[] {
  // The rule lives in convergenceCore.ts (the single source shared with the study view). This adapter only maps the types.
  return coreSteps(toCorePoints(points, variable), toleranceMevPerAtom, variable === "kpointsPerAxis").map((step) => ({
    from: step.from,
    to: step.to,
    deltaMevPerAtom: step.deltaMevPerAtom,
    accepted: step.accepted,
  }));
}

function toCorePoints(points: ConvergencePoint[], variable: ConvergenceVariable): CoreConvergencePoint[] {
  return points
    .filter((point) => point[variable] !== null && point.energyExtrapolatedEv !== null && point.atoms !== null && point.scfConverged !== null)
    .map((point) => ({
      x: point[variable] as number,
      energyExtrapolatedEv: point.energyExtrapolatedEv as number,
      atoms: point.atoms as number,
      scfConverged: point.scfConverged,
      runId: point.runId,
    }));
}

/**
 * Numerical verdict of one series. Claimed only when the last two steps both meet the tolerance and every point's
 * SCF converged. SCF convergence alone is never a numerical claim. Mirrors verdict() in gpaw_convergence_v2.py.
 */
export function convergenceVerdict(points: ConvergencePoint[], variable: ConvergenceVariable, toleranceMevPerAtom: number): {
  steps: ConvergenceStep[];
  allScfConverged: boolean;
  claimed: boolean;
} {
  const verdict = coreVerdict(toCorePoints(points, variable), toleranceMevPerAtom, 2, variable === "kpointsPerAxis");
  const steps = verdict.steps.map((step) => ({ from: step.from, to: step.to, deltaMevPerAtom: step.deltaMevPerAtom, accepted: step.accepted }));
  return { steps, allScfConverged: verdict.allScfConverged, claimed: verdict.claimed };
}

export const GPAW_DEFAULT_PRESET_VALUES: Record<PresetField, number> = {
  ecut_ev: 200,
  kpts_per_axis: 2,
  smearing_ev: 0.05,
  scf_energy_tolerance_ev: 1e-6,
  max_scf_iterations: 100,
};

/** Non-terminal states keep the run active (Cancel stays available until a terminal state). */
export function isTerminalGpawState(state: GpawRunState): boolean {
  return (
    state !== "starting" &&
    state !== "running" &&
    state !== "cancelling" &&
    state !== "pending_reconciliation"
  );
}

/** Reads a run's provenance from its local index record. Only fields the importer or the desktop app wrote are used. */
export function originFromRecord(record: Record<string, unknown>): RunOrigin {
  const supplement = record.supplement as { kind?: unknown; path?: unknown; log_matches_result?: unknown } | undefined;
  return {
    importedFrom: typeof record.imported_from === "string" ? record.imported_from : null,
    evidenceOrigin: record.evidence_origin === "finalized_original" || record.evidence_origin === "historical_pre_finalization"
      ? record.evidence_origin
      : null,
    supplement: supplement && supplement.kind === "external_backfill" && typeof supplement.path === "string"
      ? { kind: "external_backfill", path: supplement.path, logMatchesResult: typeof supplement.log_matches_result === "boolean" ? supplement.log_matches_result : null }
      : null,
  };
}

