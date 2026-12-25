// Historical performance observations (schema averyn.performance-record/1). These are measurements of computational cost,
// not physical results. They never become a convergence or EOS study. Pure functions: no I/O.
//
// Two separate questions are answered here:
//   1. Is the record a valid, interpretable timing measurement? (adapter + validation)
//   2. Is it eligible for a resource estimate for a given plan? (eligibility, with explicit reasons)
// A record can be imported and valid and still not be eligible.
//
// Unit of independence: an execution (a run with its own record). Evaluations inside one run are a single sweep over
// the same structure and volume grid, so they are never counted as independent observations.

import { type TimingSample, estimateResources, type ResourceEstimate } from "./resourceEstimate";

export const PERFORMANCE_RECORD_SCHEMA = "averyn.performance-record/1";
export const CU_SCREEN_SOURCE_SCHEMA = "mmp.cu-gpaw-bulk-eos-screen/1";
export const ADAPTER_VERSION = "cu-screen-adapter/1";

export type TimingKind = "evaluation_wall_clock" | "run_elapsed";

export interface PerformanceRecord {
  readonly schema: typeof PERFORMANCE_RECORD_SCHEMA;
  readonly id: string;
  readonly run_id: string;
  readonly kind: TimingKind;
  readonly engine: { readonly name: string; readonly version: string | null };
  readonly material: { readonly formula: string | null; readonly provenance: "document.material" | "document.scope" | null };
  readonly atom_count: number;
  readonly cutoff: { readonly value: number; readonly unit: "eV" };
  readonly kmesh: readonly [number, number, number] | null;
  readonly kmesh_policy: "monkhorst-pack" | "gamma" | "unknown";
  readonly irreducible_points: number | null;
  readonly smearing: { readonly value: number; readonly unit: "eV" } | null;
  readonly timing: { readonly seconds: number; readonly unit: "s"; readonly source_field: string };
  readonly hardware: { readonly platform: string | null; readonly documented: boolean; readonly missing: readonly string[] };
  readonly started_utc: string | null;
  readonly source: {
    readonly file_name: string;
    readonly file_sha256: string;
    readonly source_schema: string;
    readonly adapter: string;
    readonly evaluation_index: number | null;
  };
  readonly validation: "validated";
  readonly missing: readonly string[];
}

export interface AdapterOutcome {
  readonly records: readonly PerformanceRecord[];
  readonly rejected: ReadonlyArray<{ readonly location: string; readonly reason: string }>;
}

export class PerformanceAdapterError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positiveFinite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/**
 * Reads one historical Cu bulk-EOS screen. Only fields that are present and well typed are used; nothing is inferred from
 * the file name. Evaluations that did not converge, or whose duration is not a positive finite number, are rejected with a
 * reason and never produce a timing record. The run's total elapsed time is kept as a separate record kind.
 */
export function adaptCuScreen(text: string, fileName: string, fileSha256: string): AdapterOutcome {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    throw new PerformanceAdapterError("The source is not valid JSON.");
  }
  if (!isRecord(document)) throw new PerformanceAdapterError("The source is not an object.");
  if (document.schema !== CU_SCREEN_SOURCE_SCHEMA) {
    throw new PerformanceAdapterError(`Unsupported source schema '${String(document.schema)}'. This adapter reads ${CU_SCREEN_SOURCE_SCHEMA}.`);
  }
  const method = isRecord(document.method) ? document.method : null;
  const software = isRecord(document.software) ? document.software : null;
  if (!method || !software) throw new PerformanceAdapterError("The source has no method or software section.");

  const kmeshRaw = method.kmesh_primitive_fcc;
  const kmesh =
    Array.isArray(kmeshRaw) && kmeshRaw.length === 3 && kmeshRaw.every((n) => Number.isInteger(n) && (n as number) > 0)
      ? ([kmeshRaw[0], kmeshRaw[1], kmeshRaw[2]] as [number, number, number])
      : null;
  const cutoff = positiveFinite(method.cutoff_ev) ? method.cutoff_ev : null;
  const smearing = positiveFinite(method.smearing_width_ev) ? method.smearing_width_ev : null;
  const engine = typeof software.engine === "string" && software.engine.length > 0 ? software.engine : null;
  const engineVersion = typeof software.gpaw_version === "string" ? software.gpaw_version : null;
  const platform = typeof software.platform === "string" ? software.platform : null;
  // The formula is taken only from a declared field, or from the documented scope sentence when it names the element
  // explicitly. Nothing is inferred from the file name.
  const scopeText = typeof document.scope === "string" ? document.scope : "";
  const declared = typeof document.material === "string" ? document.material : null;
  const formula = declared ?? (scopeText.includes("fcc-Cu") ? "Cu" : null);
  const formulaProvenance: "document.material" | "document.scope" | null = declared ? "document.material" : formula ? "document.scope" : null;
  const started = typeof document.started_at_utc === "string" ? document.started_at_utc : null;
  const runId = typeof document.run_id === "string" && document.run_id.length > 0 ? document.run_id : fileName.replace(/\.json$/, "");

  const sharedMissing: string[] = [];
  if (!engine) sharedMissing.push("engine");
  if (!engineVersion) sharedMissing.push("engine_version");
  if (!cutoff) sharedMissing.push("cutoff_ev");
  if (!kmesh) sharedMissing.push("kmesh");
  if (!smearing) sharedMissing.push("smearing_width_ev");
  if (!formula) sharedMissing.push("material_formula");
  const hardwareMissing = ["cpu", "memory", "core_count"];
  const hardware = { platform, documented: false, missing: hardwareMissing };

  const records: PerformanceRecord[] = [];
  const rejected: Array<{ location: string; reason: string }> = [];
  const evaluations = Array.isArray(document.evaluations) ? document.evaluations : [];
  if (evaluations.length === 0) rejected.push({ location: "evaluations", reason: "no evaluations section" });

  const base = {
    engine: { name: engine ?? "unknown", version: engineVersion },
    material: { formula, provenance: formulaProvenance },
    cutoff: { value: cutoff ?? Number.NaN, unit: "eV" as const },
    kmesh,
    kmesh_policy: kmesh ? ("monkhorst-pack" as const) : ("unknown" as const),
    irreducible_points: null,
    smearing: smearing ? { value: smearing, unit: "eV" as const } : null,
    hardware,
    source: { file_name: fileName, file_sha256: fileSha256, source_schema: CU_SCREEN_SOURCE_SCHEMA, adapter: ADAPTER_VERSION },
    validation: "validated" as const,
  };

  evaluations.forEach((entry, index) => {
    const location = `evaluations[${index}]`;
    if (!isRecord(entry)) {
      rejected.push({ location, reason: "evaluation is not an object" });
      return;
    }
    if (entry.status !== "scf_converged") {
      rejected.push({ location, reason: `evaluation status is '${String(entry.status)}', not scf_converged` });
      return;
    }
    if (!positiveFinite(entry.duration_seconds)) {
      rejected.push({ location, reason: "duration_seconds is missing, zero, negative or not finite" });
      return;
    }
    if (!Number.isInteger(entry.atom_count) || (entry.atom_count as number) < 1) {
      rejected.push({ location, reason: "atom_count is missing or not a positive integer" });
      return;
    }
    const evaluationStarted = typeof entry.started_at_utc === "string" ? entry.started_at_utc : started;
    records.push({
      ...base,
      schema: PERFORMANCE_RECORD_SCHEMA,
      id: `${runId}#eval-${index + 1}`,
      run_id: runId,
      kind: "evaluation_wall_clock",
      atom_count: entry.atom_count as number,
      timing: { seconds: entry.duration_seconds, unit: "s", source_field: "evaluations[].duration_seconds" },
      started_utc: evaluationStarted,
      source: { ...base.source, evaluation_index: index + 1 },
      missing: sharedMissing,
    });
  });

  if (positiveFinite(document.elapsed_seconds)) {
    const atomCount = records[0]?.atom_count ?? (evaluations.find((e) => isRecord(e) && Number.isInteger(e.atom_count)) as Record<string, unknown> | undefined)?.atom_count;
    if (Number.isInteger(atomCount) && (atomCount as number) >= 1) {
      records.push({
        ...base,
        schema: PERFORMANCE_RECORD_SCHEMA,
        id: `${runId}#run-total`,
        run_id: runId,
        kind: "run_elapsed",
        atom_count: atomCount as number,
        timing: { seconds: document.elapsed_seconds, unit: "s", source_field: "elapsed_seconds" },
        started_utc: started,
        source: { ...base.source, evaluation_index: null },
        missing: sharedMissing,
      });
    } else {
      rejected.push({ location: "elapsed_seconds", reason: "no atom count available for the run total" });
    }
  }
  return { records, rejected };
}

export interface PlanQuery {
  readonly engine: string;
  readonly atomCount: number;
  readonly kmesh: readonly [number, number, number] | null;
  readonly cutoffEv: number;
  readonly smearingEv: number | null;
  readonly formula: string | null;
}

export type EligibilityState =
  | "ESTIMATE AVAILABLE"
  | "INSUFFICIENT DATA FOR RELIABLE ESTIMATE"
  | "INCOMPATIBLE HISTORICAL DATA"
  | "HISTORICAL DATA NOT VERIFIED"
  | "INDEPENDENCE NOT ESTABLISHED";

export interface Exclusion {
  readonly id: string;
  readonly reasons: readonly string[];
}

export interface EligibilityResult {
  readonly state: EligibilityState;
  readonly messages: readonly string[];
  readonly eligible: readonly PerformanceRecord[];
  readonly excluded: readonly Exclusion[];
  readonly independentGroups: number;
  readonly estimate: ResourceEstimate | null;
}

function sameNumber(left: number | null | undefined, right: number | null | undefined): boolean {
  if (left === null || left === undefined || right === null || right === undefined) return false;
  return Math.abs(left - right) <= 1e-12 * Math.max(1, Math.abs(left));
}

/** Why a record is or is not comparable with a plan. Every mismatch is listed, never summarised away. */
export function comparabilityReasons(record: PerformanceRecord, plan: PlanQuery): string[] {
  const reasons: string[] = [];
  if (record.kind !== "evaluation_wall_clock") reasons.push("run total is not a per-evaluation timing; it is not mixed with evaluation times");
  if (record.engine.name !== plan.engine) reasons.push(`engine differs (${record.engine.name} vs ${plan.engine})`);
  if (record.atom_count !== plan.atomCount) reasons.push(`atom count differs (${record.atom_count} vs ${plan.atomCount})`);
  if (!sameNumber(record.cutoff.value, plan.cutoffEv)) reasons.push(`cutoff differs (${record.cutoff.value} vs ${plan.cutoffEv} eV)`);
  const samePolicy = record.kmesh !== null && plan.kmesh !== null && record.kmesh.every((n, i) => n === plan.kmesh![i]);
  if (!samePolicy) reasons.push(`k mesh differs or is unknown (${record.kmesh ? record.kmesh.join("x") : "unknown"} vs ${plan.kmesh ? plan.kmesh.join("x") : "unknown"})`);
  if (plan.smearingEv !== null && !sameNumber(record.smearing?.value ?? null, plan.smearingEv)) {
    reasons.push(`smearing differs (${record.smearing?.value ?? "unknown"} vs ${plan.smearingEv} eV)`);
  }
  if (plan.formula !== null && record.material.formula !== plan.formula) reasons.push(`material differs (${record.material.formula} vs ${plan.formula})`);
  return reasons;
}

/**
 * Eligibility for an estimate. Order of decisions: no history; not verified; incompatible; not independent; too few
 * independent runs; otherwise an estimate. Independence needs a documented hardware identity for each run: without it,
 * two runs made in the same session cannot be treated as independent of machine load.
 */
export function assessEligibility(
  plan: PlanQuery,
  records: readonly PerformanceRecord[],
  options: { readonly sourcesVerified: boolean } = { sourcesVerified: false },
): EligibilityResult {
  if (records.length === 0) {
    return { state: "INSUFFICIENT DATA FOR RELIABLE ESTIMATE", messages: ["No historical timing records are imported."], eligible: [], excluded: [], independentGroups: 0, estimate: null };
  }
  const excluded: Exclusion[] = [];
  const comparable: PerformanceRecord[] = [];
  for (const record of records) {
    const reasons = comparabilityReasons(record, plan);
    if (reasons.length === 0) comparable.push(record);
    else excluded.push({ id: record.id, reasons });
  }
  const evaluationsOnly = comparable.filter((record) => record.kind === "evaluation_wall_clock");
  if (evaluationsOnly.length === 0) {
    return {
      state: "INCOMPATIBLE HISTORICAL DATA",
      messages: ["Records exist, but none matches this plan's engine, atom count, cutoff, k mesh and smearing."],
      eligible: [],
      excluded,
      independentGroups: 0,
      estimate: null,
    };
  }
  if (!options.sourcesVerified) {
    return {
      state: "HISTORICAL DATA NOT VERIFIED",
      messages: ["The original files' SHA-256 has not been recomputed against the stored value. No estimate is shown."],
      eligible: evaluationsOnly,
      excluded,
      independentGroups: 0,
      estimate: null,
    };
  }

  // One group per execution. Evaluations inside it are one sweep and are summarised by their median.
  const groups = new Map<string, PerformanceRecord[]>();
  for (const record of evaluationsOnly) {
    const key = record.run_id;
    groups.set(key, [...(groups.get(key) ?? []), record]);
  }
  const undocumented = [...groups.entries()].filter(([, members]) => !members[0]!.hardware.documented).map(([run]) => run);
  if (undocumented.length > 0) {
    return {
      state: "INDEPENDENCE NOT ESTABLISHED",
      messages: [
        `Hardware is not documented for ${undocumented.length} run(s): ${undocumented.join(", ")}.`,
        "Runs made in one session on one machine may share load, so they are not treated as independent observations.",
      ],
      eligible: evaluationsOnly,
      excluded,
      independentGroups: 0,
      estimate: null,
    };
  }
  if (groups.size < 3) {
    return {
      state: "INSUFFICIENT DATA FOR RELIABLE ESTIMATE",
      messages: [`Only ${groups.size} independent run(s) are comparable; three are needed.`],
      eligible: evaluationsOnly,
      excluded,
      independentGroups: groups.size,
      estimate: null,
    };
  }
  const samples: TimingSample[] = [...groups.values()].map((members) => {
    const seconds = members.map((member) => member.timing.seconds).sort((a, b) => a - b);
    const middle = Math.floor(seconds.length / 2);
    const median = seconds.length % 2 === 0 ? (seconds[middle - 1]! + seconds[middle]!) / 2 : seconds[middle]!;
    return { seconds: median, atoms: members[0]!.atom_count, engine: plan.engine, kMesh: plan.kmesh?.[0] ?? null, cutoffEv: plan.cutoffEv, source: members[0]!.run_id };
  });
  const estimate = estimateResources({
    newRuns: 1,
    atomsPerRun: plan.atomCount,
    engine: plan.engine,
    kMesh: plan.kmesh?.[0] ?? null,
    cutoffEv: plan.cutoffEv,
    samples,
  });
  return {
    state: estimate.status === "estimate" ? "ESTIMATE AVAILABLE" : "INSUFFICIENT DATA FOR RELIABLE ESTIMATE",
    messages: ["Estimate per evaluation from independent runs. It is not a prediction outside the conditions covered."],
    eligible: evaluationsOnly,
    excluded,
    independentGroups: groups.size,
    estimate,
  };
}
