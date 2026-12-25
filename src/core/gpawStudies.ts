import { invoke } from "@tauri-apps/api/core";
import { convergenceSteps as coreSteps, missingValues } from "./convergenceCore";

// Read-only bridge to the scientific studies exported by scripts/experimental/study_export.py into the app-owned folder.
// The frontend supplies only a study identifier, never a path. The Rust side checks each file against its recorded SHA-256
// before returning it. This module validates the shape of every document again, so a malformed file is refused here too.

export const STUDY_SCHEMA = "averyn.gpaw-study/1";
const STUDY_ID_PATTERN = /^[a-z0-9-]{1,80}$/;

/** Where a number or a result came from. Each view must show it; no value is presented without its origin. */
export type LabelOrigin = "dft" | "reproduced" | "reused" | "synthetic" | "published" | "imported";

export type StudyIntegrity = "verified" | "modified" | "missing" | "not_verified" | "not_checked" | "not_applicable" | "original_manifest" | "external_supplement";

export type StudyIndexEntry = {
  id: string;
  kind: "campaign" | "convergence" | "eos-synthetic";
  title: string;
  label_origin: LabelOrigin;
  integrity: StudyIntegrity;
};

export type StudyList = { available: boolean; studies: StudyIndexEntry[]; reason?: string };

export type CampaignCalculation = {
  index: number;
  family: "gamma" | "monkhorst-pack";
  n: number;
  state: string;
  origin: LabelOrigin;
  run_id: string | null;
  reused_from: string | null;
  energy_extrapolated_ev: number | null;
  fermi_ev: number | null;
  scf_converged: boolean | null;
  irreducible: number | null;
  full_mesh: number | null;
  integrity: StudyIntegrity;
  wall_seconds: number | null;
  max_rss_kb: number | null;
  reason: string;
};

export type CampaignStudy = {
  schema: typeof STUDY_SCHEMA;
  id: string;
  kind: "campaign";
  title: string;
  material: string;
  objective: string;
  independent_variable: string;
  constants: Record<string, string | number>;
  state: string;
  state_reason: string;
  budget: { max_new_runs: number; new_runs_used: number; blocked_before_start: number; note: string };
  calculations: CampaignCalculation[];
  artifacts?: ArtifactRecord[];
  diagnostics?: ArtifactRecord[];
  provenance: StudyProvenance;
  label_origin: LabelOrigin;
};

export type ConvergencePointRecord = {
  n: number;
  run_id: string;
  origin: LabelOrigin;
  reproduction_of: string | null;
  energy_ev: number;
  energy_per_atom_ev: number;
  energy_free_ev: number | null;
  fermi_ev: number | null;
  irreducible: number | null;
  scf_converged: boolean | null;
  iterations: number | null;
  wall_seconds: number | null;
  max_rss_kb: number | null;
  integrity_recorded: string | null;
};

export type ConvergenceSeriesRecord = {
  series_id: string;
  family: "gamma" | "monkhorst-pack";
  smearing_ev: number;
  cutoff_ev: number;
  symmetry_policy: string;
  status: "converged_under_criteria" | "not_converged" | "insufficient_data";
  reasons: string[];
  sign_changes: number;
  max_abs_step_mev_per_atom: number | null;
  outliers_kept_and_flagged: number[];
  criterion: { step_mev_per_atom: number; window: number; min_points: number; note: string };
  missing_sizes_between_min_and_max: number[];
  points: ConvergencePointRecord[];
  steps: Array<{ from_n: number; to_n: number; delta_mev_per_atom: number; adjacent: boolean }>;
};

export type ConvergenceStudy = {
  schema: typeof STUDY_SCHEMA;
  id: string;
  kind: "convergence";
  title: string;
  material: string;
  comparability: string;
  series: ConvergenceSeriesRecord[];
  smearing_sensitivity: Record<string, unknown>;
  gamma_6_minus_8: Record<string, { mev_per_atom: number; text: string }>;
  artifacts?: ArtifactRecord[];
  diagnostics?: ArtifactRecord[];
  provenance: StudyProvenance;
  label_origin: LabelOrigin;
};

export type EosFit = {
  model: "birchmurnaghan" | "murnaghan" | "vinet";
  v0_ang3_per_atom: number;
  e0_ev_per_atom: number;
  a0_ang: number;
  b0_gpa: number;
  b1: number;
  rms_mev_per_atom: number;
  max_abs_mev_per_atom: number;
  inside_interval: boolean;
  residuals_mev: number[];
  curve: { volume_ang3_per_atom: number[]; energy_ev_per_atom: number[] };
};

export type EosStudy = {
  schema: typeof STUDY_SCHEMA;
  id: string;
  kind: "eos-synthetic";
  title: string;
  warning: string;
  truth: { v0_ang3_per_atom: number; e0_ev_per_atom: number; b0_gpa: number; b1: number };
  volumes_ang3_per_atom: number[];
  energies_ev_per_atom: number[];
  fits: EosFit[];
  verdict: string;
  verdict_reasons: string[];
  spread: Record<string, number>;
  leave_one_out: Array<Record<string, unknown>>;
  reference_published: { source: string; v0_ang3_per_atom: number; b0_gpa: number; b1: number; note: string };
  provenance: StudyProvenance;
  label_origin: "synthetic";
};

export type StudyProvenance = {
  generator: string;
  exported_utc: string;
  sources: Array<{ file: string; sha256: string; bytes: number }>;
  method?: string;
};

export type StudyDocument = CampaignStudy | ConvergenceStudy | EosStudy;

const ORIGINS: readonly LabelOrigin[] = ["dft", "reproduced", "reused", "synthetic", "published", "imported"];
const INTEGRITY: readonly StudyIntegrity[] = ["verified", "modified", "missing", "not_verified", "not_checked", "not_applicable", "original_manifest", "external_supplement"];

export function isStudyId(id: string): boolean {
  return STUDY_ID_PATTERN.test(id);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteOrNull(value: unknown): boolean {
  return value === null || (typeof value === "number" && Number.isFinite(value));
}

/** Validates the shape of a study document. Throws with the first problem found; never returns a partial document. */
export function parseStudyDocument(value: unknown): StudyDocument {
  if (!isRecord(value)) throw new Error("study document is not an object");
  if (value.schema !== STUDY_SCHEMA) throw new Error("study document has an unexpected schema");
  if (typeof value.id !== "string" || !isStudyId(value.id)) throw new Error("study document has an invalid identifier");
  if (typeof value.title !== "string") throw new Error("study document has no title");
  if (!isRecord(value.provenance) || typeof value.provenance.generator !== "string") throw new Error("study document has no provenance");
  if (value.kind === "campaign") {
    if (!Array.isArray(value.calculations)) throw new Error("campaign has no calculations list");
    for (const calc of value.calculations) {
      if (!isRecord(calc) || !ORIGINS.includes(calc.origin as LabelOrigin)) throw new Error("calculation has no valid origin");
      if (!INTEGRITY.includes(calc.integrity as StudyIntegrity)) throw new Error("calculation has no valid integrity status");
      if (!finiteOrNull(calc.energy_extrapolated_ev)) throw new Error("calculation energy is not a finite number");
    }
    return value as unknown as CampaignStudy;
  }
  if (value.kind === "convergence") {
    if (!Array.isArray(value.series)) throw new Error("convergence study has no series list");
    for (const series of value.series) {
      if (!isRecord(series) || !Array.isArray(series.points)) throw new Error("series has no points list");
      for (const point of series.points) {
        if (!isRecord(point) || !finiteOrNull(point.energy_ev) || typeof point.energy_ev !== "number") {
          throw new Error("series point energy is not a finite number");
        }
        if (!ORIGINS.includes(point.origin as LabelOrigin)) throw new Error("series point has no valid origin");
      }
    }
    return value as unknown as ConvergenceStudy;
  }
  if (value.kind === "eos-synthetic") {
    if (value.label_origin !== "synthetic") throw new Error("EOS demonstration must be labelled synthetic");
    if (!Array.isArray(value.fits) || !Array.isArray(value.volumes_ang3_per_atom)) throw new Error("EOS study has no fits or volumes");
    if (value.volumes_ang3_per_atom.length !== (value.energies_ev_per_atom as unknown[]).length) {
      throw new Error("EOS volumes and energies have different lengths");
    }
    return value as unknown as EosStudy;
  }
  throw new Error("study document has an unknown kind");
}

/** Lists the exported studies with their integrity status. Empty and unavailable are different states. */
export async function listGpawStudies(): Promise<StudyList> {
  const raw = await invoke<unknown>("gpaw_list_studies");
  if (!isRecord(raw) || typeof raw.available !== "boolean" || !Array.isArray(raw.studies)) {
    throw new Error("study list has an unexpected shape");
  }
  return raw as unknown as StudyList;
}

export type StudyImportResult = { status: "imported" | "already_imported" | "cancelled"; id?: string };

/**
 * Opens the system file dialog and imports the chosen study. The frontend never supplies a path: the file is chosen by the
 * user in the dialog, and the Rust side validates it (schema version, identifier, kind, origin, provenance, size, hash).
 */
export async function importGpawStudy(): Promise<StudyImportResult> {
  const raw = await invoke<unknown>("gpaw_import_study");
  if (!isRecord(raw) || typeof raw.status !== "string") throw new Error("import result has an unexpected shape");
  if (raw.status !== "imported" && raw.status !== "already_imported" && raw.status !== "cancelled") {
    throw new Error("import result has an unknown status");
  }
  return raw as unknown as StudyImportResult;
}

/** Loads one study. Refused by the Rust side unless its file matches the recorded hash. */
export async function loadGpawStudy(id: string): Promise<StudyDocument> {
  if (!isStudyId(id)) throw new Error("invalid study identifier");
  return parseStudyDocument(await invoke<unknown>("gpaw_load_study", { id }));
}

/**
 * Differences between consecutive points of a series, recomputed here from the energies. The steps in the file are
 * checked against these values: a mismatch means the file is not trusted for that series.
 */
export function recomputeSteps(points: Array<{ n: number; energy_per_atom_ev: number }>): Array<{ from_n: number; to_n: number; delta_mev_per_atom: number }> {
  // The step rule is the shared convergence core's (convergenceCore.ts): one source for both views. The energies here are
  // per atom already, so the atom count is 1.
  return coreSteps(
    points.map((point) => ({ x: point.n, energyExtrapolatedEv: point.energy_per_atom_ev, atoms: 1, scfConverged: null, runId: "" })),
    Number.POSITIVE_INFINITY,
    true,
  ).map((step) => ({ from_n: step.from, to_n: step.to, delta_mev_per_atom: step.deltaMevPerAtom }));
}

/** True when the steps stored in a series agree with the energies (to 1e-9 meV per atom). */
export function stepsAgree(series: ConvergenceSeriesRecord): boolean {
  const recomputed = recomputeSteps(series.points);
  if (recomputed.length !== series.steps.length) return false;
  return recomputed.every((step, i) => {
    const stored = series.steps[i];
    return stored !== undefined && stored.from_n === step.from_n && stored.to_n === step.to_n
      && Math.abs(stored.delta_mev_per_atom - step.delta_mev_per_atom) < 1e-9;
  });
}

/** Mesh sizes between the smallest and largest point that are absent. They are shown, never interpolated. */
export function missingSizes(points: Array<{ n: number }>): number[] {
  return missingValues(points.map((point) => ({ x: point.n, energyExtrapolatedEv: 0, atoms: 1, scfConverged: null, runId: "" })));
}

export type ArtifactKind = "figure" | "report" | "diagnostic";
export type ArtifactRecord = {
  name: string;
  kind: ArtifactKind;
  mime: string;
  title: string;
  study: string;
  bytes: number;
  sha256: string;
  run_id?: string | null;
  coverage?: "original_manifest" | "external_supplement" | "unverified" | null;
  coverage_note?: string | null;
  source_note?: string | null;
};

export type LoadedArtifact = ArtifactRecord & {
  /** The decoded bytes exactly as the Rust side verified them. */
  data: Uint8Array;
};

const ARTIFACT_MIMES: Record<ArtifactKind, string[]> = {
  figure: ["image/png", "image/svg+xml"],
  report: ["text/markdown"],
  diagnostic: ["application/json"],
};

function decodeBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * Loads one artifact that a study lists. The Rust side checks the name, the listing, the recorded hash, the real content type
 * and active content. This function checks the response shape again and decodes the bytes; it never builds a path.
 */
export async function loadGpawArtifact(studyId: string, name: string): Promise<LoadedArtifact> {
  if (!isStudyId(studyId)) throw new Error("invalid study identifier");
  const raw = await invoke<unknown>("gpaw_load_artifact", { studyId, name });
  if (!isRecord(raw) || typeof raw.content_base64 !== "string" || typeof raw.kind !== "string" || typeof raw.mime !== "string") {
    throw new Error("artifact response has an unexpected shape");
  }
  const kind = raw.kind as ArtifactKind;
  if (!ARTIFACT_MIMES[kind]?.includes(raw.mime)) throw new Error("artifact has a type the viewer does not accept");
  const data = decodeBase64(raw.content_base64);
  if (data.length !== raw.bytes) throw new Error("artifact size does not match its recorded size");
  return { ...(raw as unknown as ArtifactRecord), data };
}

/** Text content of a report or diagnostic, shown as plain text. Never rendered as HTML. */
export function textOf(artifact: LoadedArtifact): string {
  return new TextDecoder("utf-8", { fatal: true }).decode(artifact.data);
}

export const ORIGIN_TEXT: Record<LabelOrigin, { es: string; en: string }> = {
  dft: { es: "Resultado DFT", en: "DFT result" },
  reproduced: { es: "Reproducido independientemente", en: "Independently reproduced" },
  reused: { es: "Reutilizado (coincidencia exacta)", en: "Reused (exact match)" },
  synthetic: { es: "SYNTHETIC DEMONSTRATION — NOT DFT RESULTS", en: "SYNTHETIC DEMONSTRATION — NOT DFT RESULTS" },
  published: { es: "Referencia publicada (no es resultado de Lattice)", en: "Published reference (not a Lattice result)" },
  imported: { es: "Importado", en: "Imported" },
};

export const INTEGRITY_TEXT: Record<StudyIntegrity, { es: string; en: string }> = {
  verified: { es: "Integridad verificada", en: "Integrity verified" },
  original_manifest: { es: "Cubierto por el manifiesto original", en: "Covered by the original manifest" },
  external_supplement: { es: "Suplemento externo", en: "External supplement" },
  modified: { es: "Archivo alterado: no se muestra", en: "File altered: not shown" },
  missing: { es: "Archivo ausente", en: "File missing" },
  not_verified: { es: "Integridad no verificada", en: "Integrity not verified" },
  not_checked: { es: "Integridad no comprobada", en: "Integrity not checked" },
  not_applicable: { es: "No aplicable", en: "Not applicable" },
};

/** The eos fit for one model, or null if the model is not in the document. */
export function eosFitFor(study: EosStudy, model: EosFit["model"]): EosFit | null {
  return study.fits.find((fit) => fit.model === model) ?? null;
}

export type ArtifactExportOutcome =
  | { status: "cancelled" }
  | { status: "saved"; bytes: number; sha256: string };

/** Saves a verified artifact through the native save dialog in the backend. The frontend never supplies a destination. */
export async function exportGpawArtifact(studyId: string, name: string): Promise<ArtifactExportOutcome> {
  if (!isStudyId(studyId)) throw new Error("invalid study identifier");
  const raw = await invoke<unknown>("gpaw_export_artifact", { studyId, name });
  if (!isRecord(raw) || typeof raw.status !== "string") throw new Error("export response has an unexpected shape");
  if (raw.status === "cancelled") return { status: "cancelled" };
  const result = isRecord(raw.result) ? raw.result : {};
  if (typeof result.bytes !== "number" || typeof result.sha256 !== "string") throw new Error("export result is incomplete");
  return { status: "saved", bytes: result.bytes, sha256: result.sha256 };
}
