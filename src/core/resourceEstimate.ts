// Resource estimate for a planned campaign, built only from recorded per-run timings. Pure functions.
//
// It is always an ESTIMATE, labelled as one. It is a range from the observed spread of earlier runs of the same engine,
// scaled linearly by atom count. It does not model k-point cost, cutoff cost, memory or cores, and it does not know about
// the machine it will run on. When the history is too small (fewer than MIN_SAMPLES_FOR_ESTIMATE usable runs) it returns
// the status INSUFFICIENT_DATA with the fixed message below, and it gives no number.

export const RESOURCE_ESTIMATE_SCHEMA = "averyn.resource-estimate/1";
export const INSUFFICIENT_DATA_MESSAGE = "INSUFFICIENT DATA FOR RELIABLE ESTIMATE";
export const MIN_SAMPLES_FOR_ESTIMATE = 3;
/** A spread between the fastest and slowest sample larger than this factor is reported as a wide interval. */
export const WIDE_SPREAD_FACTOR = 3;

export interface TimingSample {
  readonly seconds: number;
  readonly atoms: number;
  readonly engine: string;
  /** Monkhorst-Pack divisions per axis of the run; samples are compared only when this matches the plan. */
  readonly kMesh?: number | null;
  readonly cutoffEv?: number | null;
  /** Where the sample came from, for the report. Not used in the arithmetic. */
  readonly source?: string;
}

export type ResourceEstimate =
  | {
      readonly schema: typeof RESOURCE_ESTIMATE_SCHEMA;
      readonly status: "estimate";
      readonly label: "ESTIMATE";
      readonly newRuns: number;
      readonly atomsPerRun: number;
      readonly samples: number;
      readonly centralSeconds: number;
      readonly lowSeconds: number;
      readonly highSeconds: number;
      readonly wideSpread: boolean;
      readonly assumptions: readonly string[];
    }
  | {
      readonly schema: typeof RESOURCE_ESTIMATE_SCHEMA;
      readonly status: "insufficient";
      readonly message: typeof INSUFFICIENT_DATA_MESSAGE;
      readonly newRuns: number;
      readonly samples: number;
      readonly assumptions: readonly string[];
    };

const ASSUMPTIONS = [
  "Per-run time is assumed to scale linearly with the number of atoms.",
  "Only samples from the same engine are used.",
  "The interval is the observed minimum and maximum of the usable samples; it is not a statistical confidence interval.",
  "Samples are used only when k mesh and cutoff match the plan (when given); cost is not modelled as a function of them.",
  "Memory, core count and machine load are not modelled.",
];

function median(sorted: readonly number[]): number {
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
}

export function estimateResources(args: {
  readonly newRuns: number;
  readonly atomsPerRun: number;
  readonly engine: string;
  /** Planned k mesh and cutoff. When given, only samples with the same values are used: cost depends strongly on both. */
  readonly kMesh?: number | null;
  readonly cutoffEv?: number | null;
  readonly samples: readonly TimingSample[];
}): ResourceEstimate {
  const usable = args.samples.filter(
    (sample) =>
      sample.engine === args.engine &&
      (args.kMesh === undefined || sample.kMesh === args.kMesh) &&
      (args.cutoffEv === undefined || sample.cutoffEv === args.cutoffEv) &&
      Number.isFinite(sample.seconds) &&
      sample.seconds > 0 &&
      Number.isFinite(sample.atoms) &&
      sample.atoms > 0,
  );
  if (usable.length < MIN_SAMPLES_FOR_ESTIMATE || !Number.isFinite(args.atomsPerRun) || args.atomsPerRun <= 0) {
    return {
      schema: RESOURCE_ESTIMATE_SCHEMA,
      status: "insufficient",
      message: INSUFFICIENT_DATA_MESSAGE,
      newRuns: args.newRuns,
      samples: usable.length,
      assumptions: ASSUMPTIONS,
    };
  }
  const scaled = usable.map((sample) => (sample.seconds / sample.atoms) * args.atomsPerRun).sort((a, b) => a - b);
  const low = scaled[0]!;
  const high = scaled[scaled.length - 1]!;
  return {
    schema: RESOURCE_ESTIMATE_SCHEMA,
    status: "estimate",
    label: "ESTIMATE",
    newRuns: args.newRuns,
    atomsPerRun: args.atomsPerRun,
    samples: usable.length,
    centralSeconds: median(scaled) * args.newRuns,
    lowSeconds: low * args.newRuns,
    highSeconds: high * args.newRuns,
    wideSpread: high / low > WIDE_SPREAD_FACTOR,
    assumptions: ASSUMPTIONS,
  };
}

/** Human-readable text for a duration; keeps the estimate label visible wherever the number is shown. */
export function describeEstimate(estimate: ResourceEstimate): string {
  if (estimate.status === "insufficient") return `${INSUFFICIENT_DATA_MESSAGE} (${estimate.samples} usable samples; ${MIN_SAMPLES_FOR_ESTIMATE} needed).`;
  const minutes = (seconds: number) => `${(seconds / 60).toFixed(1)} min`;
  const spread = estimate.wideSpread ? " Wide spread between samples: treat as a rough order of magnitude." : "";
  return `ESTIMATE: about ${minutes(estimate.centralSeconds)} for ${estimate.newRuns} new runs (range ${minutes(estimate.lowSeconds)} to ${minutes(estimate.highSeconds)}, from ${estimate.samples} samples).${spread}`;
}
