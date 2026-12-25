// Campaign designer in PLANNING mode. Pure functions: it validates a draft, expands it into calculations, reports reuse of
// exact earlier results, and produces a plan document. It never starts a calculation: nothing here calls GPAW, the engine
// host, or the supervisor. Starting a campaign is a separate, explicit action that does not exist in this module.
//
// Campaign kinds mirror the sweeps the lab runs by hand: k-point convergence, cutoff convergence, smearing sensitivity,
// Gamma versus Monkhorst-Pack, energy-volume (EOS points), and repeatability (same parameters, repeated runs).

export const CAMPAIGN_PLAN_SCHEMA = "averyn.campaign-plan/1";
export const CAMPAIGN_KINDS = [
  "kpoint-convergence",
  "cutoff-convergence",
  "smearing-sensitivity",
  "gamma-vs-mp",
  "energy-volume",
  "repeatability",
] as const;
export type CampaignKind = (typeof CAMPAIGN_KINDS)[number];

export const MIN_EOS_POINTS = 5;
export const MIN_REPEATABILITY_RUNS = 2;
export const MAX_PLANNED_CALCULATIONS = 500;

export type KpointFamily = "gamma" | "monkhorst-pack";

export interface CampaignDraft {
  readonly kind: CampaignKind | null;
  readonly materialId: string | null;
  readonly engine: { readonly available: boolean; readonly name: string | null };
  /** Monkhorst-Pack divisions per axis (n for an n×n×n mesh). */
  readonly kMeshValues: readonly number[];
  readonly cutoffValuesEv: readonly number[];
  readonly smearingValuesEv: readonly number[];
  /** Volume scale factors relative to the reference structure, for energy-volume campaigns. */
  readonly volumeScaleValues: readonly number[];
  readonly repetitions: number | null;
  /** Fixed parameters used by every calculation that does not vary them. */
  readonly fixed: { readonly kMesh?: number | null; readonly cutoffEv?: number | null; readonly smearingEv?: number | null };
  /** Maximum number of new runs the user accepts; null means no budget was set. */
  readonly maxNewRuns: number | null;
  /** Exact keys of earlier verified results (see calculationKey). Only identical keys are reused. */
  readonly existingVerifiedKeys?: readonly string[];
}

export type IssueSeverity = "error" | "warning";
export type IssueCode =
  | "MISSING_MATERIAL"
  | "MISSING_KIND"
  | "ENGINE_UNAVAILABLE"
  | "MISSING_PARAMETER"
  | "INCOMPATIBLE_PARAMETER"
  | "NON_POSITIVE_VALUE"
  | "DUPLICATE_VALUE"
  | "UNSORTED_VALUES"
  | "TOO_FEW_POINTS"
  | "BUDGET_EXCEEDED"
  | "TOO_MANY_CALCULATIONS";

export interface ValidationIssue {
  readonly code: IssueCode;
  readonly severity: IssueSeverity;
  readonly field: string;
  readonly message: string;
}

export interface PlannedCalculation {
  readonly index: number;
  readonly kind: CampaignKind;
  readonly varied: "kMesh" | "cutoffEv" | "smearingEv" | "family" | "volumeScale" | "repetition";
  readonly value: number | string;
  readonly family: KpointFamily;
  readonly kMesh: number | null;
  readonly cutoffEv: number | null;
  readonly smearingEv: number | null;
  readonly volumeScale: number | null;
  readonly key: string;
  /** True when an identical verified result already exists; no new run is needed. */
  readonly reused: boolean;
}

export interface CampaignPlan {
  readonly valid: boolean;
  readonly issues: readonly ValidationIssue[];
  readonly calculations: readonly PlannedCalculation[];
  readonly newRuns: number;
  readonly reusedRuns: number;
}

function issue(code: IssueCode, severity: IssueSeverity, field: string, message: string): ValidationIssue {
  return { code, severity, field, message };
}

function isPositiveFinite(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

function duplicates(values: readonly number[]): number[] {
  const seen = new Set<number>();
  const repeated: number[] = [];
  for (const value of values) {
    if (seen.has(value) && !repeated.includes(value)) repeated.push(value);
    seen.add(value);
  }
  return repeated;
}

/** Exact identity of a calculation: every parameter that changes the numerical result, in a fixed order. */
export function calculationKey(parts: {
  materialId: string;
  family: KpointFamily;
  kMesh: number | null;
  cutoffEv: number | null;
  smearingEv: number | null;
  volumeScale: number | null;
  repetition: number | null;
}): string {
  const fmt = (value: number | null) => (value === null ? "-" : String(value));
  return [
    `material=${parts.materialId}`,
    `family=${parts.family}`,
    `kmesh=${fmt(parts.kMesh)}`,
    `cutoff=${fmt(parts.cutoffEv)}`,
    `smearing=${fmt(parts.smearingEv)}`,
    `volume=${fmt(parts.volumeScale)}`,
    `repetition=${fmt(parts.repetition)}`,
  ].join(";");
}

/** Validates a draft. Errors make the plan not startable; warnings are shown but do not block planning. */
export function validateDraft(draft: CampaignDraft): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!draft.kind) issues.push(issue("MISSING_KIND", "error", "kind", "Choose a campaign kind."));
  if (!draft.materialId) issues.push(issue("MISSING_MATERIAL", "error", "materialId", "Choose a material record."));
  if (!draft.engine.available) {
    issues.push(issue("ENGINE_UNAVAILABLE", "error", "engine", "No calculation engine is available. The plan can be saved but cannot start."));
  }
  if (!draft.kind) return issues;

  const checkPositive = (field: string, values: readonly number[]) => {
    for (const value of values) {
      if (!isPositiveFinite(value)) issues.push(issue("NON_POSITIVE_VALUE", "error", field, `${field} must contain only finite values greater than zero (found ${value}).`));
    }
  };
  const checkList = (field: string, values: readonly number[], minimum: number) => {
    if (values.length < minimum) issues.push(issue("TOO_FEW_POINTS", "error", field, `${field} needs at least ${minimum} values (found ${values.length}).`));
    checkPositive(field, values);
    for (const value of duplicates(values)) issues.push(issue("DUPLICATE_VALUE", "warning", field, `${field} repeats the value ${value}; the repeat is planned once.`));
    const sorted = [...values].sort((a, b) => a - b);
    if (sorted.some((value, index) => value !== values[index])) {
      issues.push(issue("UNSORTED_VALUES", "warning", field, `${field} is not in increasing order; the plan uses increasing order.`));
    }
  };
  const requireFixed = (field: string, value: number | null | undefined) => {
    if (value === null || value === undefined) issues.push(issue("MISSING_PARAMETER", "error", field, `${field} must be fixed for this campaign.`));
    else if (!isPositiveFinite(value)) issues.push(issue("NON_POSITIVE_VALUE", "error", field, `${field} must be greater than zero.`));
  };

  switch (draft.kind) {
    case "kpoint-convergence":
      checkList("kMeshValues", draft.kMeshValues, 2);
      requireFixed("fixed.cutoffEv", draft.fixed.cutoffEv);
      requireFixed("fixed.smearingEv", draft.fixed.smearingEv);
      break;
    case "cutoff-convergence":
      checkList("cutoffValuesEv", draft.cutoffValuesEv, 2);
      requireFixed("fixed.kMesh", draft.fixed.kMesh);
      requireFixed("fixed.smearingEv", draft.fixed.smearingEv);
      break;
    case "smearing-sensitivity":
      checkList("smearingValuesEv", draft.smearingValuesEv, 2);
      requireFixed("fixed.kMesh", draft.fixed.kMesh);
      requireFixed("fixed.cutoffEv", draft.fixed.cutoffEv);
      break;
    case "gamma-vs-mp":
      if (draft.kMeshValues.length !== 1) {
        issues.push(issue("INCOMPATIBLE_PARAMETER", "error", "kMeshValues", "Gamma versus Monkhorst-Pack needs exactly one Monkhorst-Pack mesh to compare with Gamma."));
      }
      checkList("kMeshValues", draft.kMeshValues, 1);
      requireFixed("fixed.cutoffEv", draft.fixed.cutoffEv);
      requireFixed("fixed.smearingEv", draft.fixed.smearingEv);
      break;
    case "energy-volume":
      checkList("volumeScaleValues", draft.volumeScaleValues, MIN_EOS_POINTS);
      requireFixed("fixed.kMesh", draft.fixed.kMesh);
      requireFixed("fixed.cutoffEv", draft.fixed.cutoffEv);
      requireFixed("fixed.smearingEv", draft.fixed.smearingEv);
      break;
    case "repeatability":
      if (draft.repetitions === null || draft.repetitions < MIN_REPEATABILITY_RUNS || !Number.isInteger(draft.repetitions)) {
        issues.push(issue("TOO_FEW_POINTS", "error", "repetitions", `Repeatability needs an integer count of at least ${MIN_REPEATABILITY_RUNS}.`));
      }
      requireFixed("fixed.kMesh", draft.fixed.kMesh);
      requireFixed("fixed.cutoffEv", draft.fixed.cutoffEv);
      requireFixed("fixed.smearingEv", draft.fixed.smearingEv);
      break;
  }
  return issues;
}

/** Expands a draft into calculations in a stable order. Assumes the draft has already passed validateDraft. */
function expand(draft: CampaignDraft): PlannedCalculation[] {
  const kind = draft.kind as CampaignKind;
  const materialId = draft.materialId ?? "";
  const existing = new Set(draft.existingVerifiedKeys ?? []);
  const sortedUnique = (values: readonly number[]) => [...new Set(values)].sort((a, b) => a - b);
  const rows: Array<Omit<PlannedCalculation, "index" | "reused">> = [];
  const fixedK = draft.fixed.kMesh ?? null;
  const fixedCut = draft.fixed.cutoffEv ?? null;
  const fixedSmear = draft.fixed.smearingEv ?? null;

  const push = (row: { family: KpointFamily; kMesh: number | null; cutoffEv: number | null; smearingEv: number | null; volumeScale: number | null; repetition: number | null; varied: PlannedCalculation["varied"]; value: number | string }) => {
    rows.push({
      kind,
      varied: row.varied,
      value: row.value,
      family: row.family,
      kMesh: row.kMesh,
      cutoffEv: row.cutoffEv,
      smearingEv: row.smearingEv,
      volumeScale: row.volumeScale,
      key: calculationKey({ materialId, family: row.family, kMesh: row.kMesh, cutoffEv: row.cutoffEv, smearingEv: row.smearingEv, volumeScale: row.volumeScale, repetition: row.repetition }),
    });
  };

  switch (kind) {
    case "kpoint-convergence":
      for (const k of sortedUnique(draft.kMeshValues)) push({ family: "monkhorst-pack", kMesh: k, cutoffEv: fixedCut, smearingEv: fixedSmear, volumeScale: null, repetition: null, varied: "kMesh", value: k });
      break;
    case "cutoff-convergence":
      for (const cut of sortedUnique(draft.cutoffValuesEv)) push({ family: "monkhorst-pack", kMesh: fixedK, cutoffEv: cut, smearingEv: fixedSmear, volumeScale: null, repetition: null, varied: "cutoffEv", value: cut });
      break;
    case "smearing-sensitivity":
      for (const sm of sortedUnique(draft.smearingValuesEv)) push({ family: "monkhorst-pack", kMesh: fixedK, cutoffEv: fixedCut, smearingEv: sm, volumeScale: null, repetition: null, varied: "smearingEv", value: sm });
      break;
    case "gamma-vs-mp": {
      // The Gamma point is a single-point sampling; it is never mixed into a Monkhorst-Pack series.
      push({ family: "gamma", kMesh: null, cutoffEv: fixedCut, smearingEv: fixedSmear, volumeScale: null, repetition: null, varied: "family", value: "gamma" });
      push({ family: "monkhorst-pack", kMesh: draft.kMeshValues[0] ?? null, cutoffEv: fixedCut, smearingEv: fixedSmear, volumeScale: null, repetition: null, varied: "family", value: "monkhorst-pack" });
      break;
    }
    case "energy-volume":
      for (const scale of sortedUnique(draft.volumeScaleValues)) push({ family: "monkhorst-pack", kMesh: fixedK, cutoffEv: fixedCut, smearingEv: fixedSmear, volumeScale: scale, repetition: null, varied: "volumeScale", value: scale });
      break;
    case "repeatability": {
      const count = draft.repetitions ?? 0;
      for (let repetition = 1; repetition <= count; repetition += 1) {
        // Repeats share one key on purpose: every repetition is a separate run, so keys carry the repetition number.
        push({ family: "monkhorst-pack", kMesh: fixedK, cutoffEv: fixedCut, smearingEv: fixedSmear, volumeScale: null, repetition, varied: "repetition", value: repetition });
      }
      break;
    }
  }

  return rows.map((row, index) => ({ ...row, index: index + 1, reused: existing.has(row.key) && row.varied !== "repetition" }));
}

/**
 * Plans a draft: validation, expansion, reuse of exact matches, and the budget check. A draft with error issues returns
 * `valid: false` and no calculations are reported as runnable; the expansion is still shown so the user can see it.
 */
export function planCampaign(draft: CampaignDraft): CampaignPlan {
  const issues = validateDraft(draft);
  const hasErrors = issues.some((entry) => entry.severity === "error");
  const calculations = draft.kind && draft.materialId ? expand(draft) : [];
  if (calculations.length > MAX_PLANNED_CALCULATIONS) {
    issues.push(issue("TOO_MANY_CALCULATIONS", "error", "calculations", `The plan has ${calculations.length} calculations; the limit is ${MAX_PLANNED_CALCULATIONS}.`));
  }
  const newRuns = calculations.filter((entry) => !entry.reused).length;
  const reusedRuns = calculations.length - newRuns;
  if (draft.maxNewRuns !== null && newRuns > draft.maxNewRuns) {
    issues.push(issue("BUDGET_EXCEEDED", "error", "maxNewRuns", `The plan needs ${newRuns} new runs; the budget is ${draft.maxNewRuns}.`));
  }
  const blocked = hasErrors || issues.some((entry) => entry.severity === "error");
  return { valid: !blocked, issues, calculations, newRuns, reusedRuns };
}

/**
 * The plan document saved by the user. It records what was planned and that nothing was started. Saving never starts a
 * calculation and never writes a run record.
 */
export function campaignPlanDocument(plan: CampaignPlan, draft: CampaignDraft, options: { createdUtc: string; estimate?: unknown }): string {
  const document = {
    schema: CAMPAIGN_PLAN_SCHEMA,
    status: "planned_not_started",
    created_utc: options.createdUtc,
    kind: draft.kind,
    material_id: draft.materialId,
    fixed: draft.fixed,
    budget_max_new_runs: draft.maxNewRuns,
    valid: plan.valid,
    new_runs: plan.newRuns,
    reused_runs: plan.reusedRuns,
    issues: plan.issues,
    calculations: plan.calculations.map((entry) => ({
      index: entry.index,
      varied: entry.varied,
      value: entry.value,
      family: entry.family,
      k_mesh: entry.kMesh,
      cutoff_ev: entry.cutoffEv,
      smearing_ev: entry.smearingEv,
      volume_scale: entry.volumeScale,
      key: entry.key,
      reused: entry.reused,
    })),
    resource_estimate: options.estimate ?? null,
    notice: "Plan only. No calculation was started. Reused entries are exact matches of verified earlier results.",
  };
  return JSON.stringify(document, null, 2) + "\n";
}
