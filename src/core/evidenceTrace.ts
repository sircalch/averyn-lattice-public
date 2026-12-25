// Evidence traceability per run. Pure functions: this module reads nothing from disk and writes nothing. The caller supplies
// what it has observed (manifest entries, recomputed hashes, reproduction records); the functions only classify it.
//
// Four reproducibility states are kept SEPARATE. None implies another:
//   documented                  the record names inputs, engine, parameters and outputs. Nothing has been checked.
//   intact                      every file listed in the original manifest exists and its SHA-256 equals the manifest value.
//                               This shows the bytes are unchanged. It does not show the science is right.
//   independently_reproduced    a different run (different id and different origin) reproduced the declared key outputs
//                               within the declared tolerance. Only this state speaks about reproduction.
//   not_demonstrated            the state above is not met. This is the default; it is never upgraded silently.

export const EVIDENCE_TRACE_SCHEMA = "averyn.evidence-trace/1";

export type ReproducibilityState = "documented" | "intact" | "independently_reproduced" | "not_demonstrated";

export interface RunRecord {
  readonly runId: string;
  readonly engine: string | null;
  readonly inputs: Readonly<Record<string, string | number | boolean | null>>;
  readonly outputs: Readonly<Record<string, number | null>>;
  /** Manifest entries as originally written. Never edited by this module. */
  readonly manifest: ReadonlyArray<{ readonly path: string; readonly sha256: string }>;
  /** Hashes recomputed by the caller from the files now on disk. Missing entries mean the file was not found. */
  readonly recomputed?: Readonly<Record<string, string>>;
}

export interface ReproductionRecord {
  readonly originalRunId: string;
  readonly reproducedRunId: string;
  readonly independentOrigin: boolean;
  readonly toleranceRelative: number;
  readonly outputs: Readonly<Record<string, number | null>>;
}

export type IntegrityStatus = "verified" | "modified" | "missing" | "not_checked";

export interface RunTrace {
  readonly runId: string;
  readonly documented: { readonly ok: boolean; readonly missing: readonly string[] };
  readonly intact: { readonly status: IntegrityStatus; readonly modified: readonly string[]; readonly missing: readonly string[] };
  readonly reproduction: {
    readonly status: "independently_reproduced" | "not_demonstrated";
    readonly reasons: readonly string[];
  };
  readonly states: readonly ReproducibilityState[];
}

const REQUIRED_DOCUMENTED_FIELDS = ["engine"] as const;

/** Classifies one run. The states are reported as a list; `states` contains each state the run satisfies. */
export function traceRun(run: RunRecord, reproductions: readonly ReproductionRecord[] = []): RunTrace {
  const missingDocumented: string[] = [];
  if (!run.runId) missingDocumented.push("runId");
  for (const field of REQUIRED_DOCUMENTED_FIELDS) {
    if (run[field] === null || run[field] === undefined || run[field] === "") missingDocumented.push(field);
  }
  if (Object.keys(run.inputs).length === 0) missingDocumented.push("inputs");
  if (Object.keys(run.outputs).length === 0) missingDocumented.push("outputs");
  if (run.manifest.length === 0) missingDocumented.push("manifest");
  const documented = { ok: missingDocumented.length === 0, missing: missingDocumented };

  let integrityStatus: IntegrityStatus = "not_checked";
  const modified: string[] = [];
  const missing: string[] = [];
  if (run.recomputed !== undefined && run.manifest.length > 0) {
    for (const entry of run.manifest) {
      const current = run.recomputed[entry.path];
      if (current === undefined) missing.push(entry.path);
      else if (current.toLowerCase() !== entry.sha256.toLowerCase()) modified.push(entry.path);
    }
    integrityStatus = missing.length > 0 ? "missing" : modified.length > 0 ? "modified" : "verified";
  }
  const intact = { status: integrityStatus, modified, missing };

  const reasons: string[] = [];
  const matching = reproductions.filter((record) => record.originalRunId === run.runId);
  let reproduced = false;
  for (const record of matching) {
    if (!record.independentOrigin) {
      reasons.push(`reproduction ${record.reproducedRunId} shares its origin with the original; not independent`);
      continue;
    }
    if (record.reproducedRunId === run.runId) {
      reasons.push("a run cannot reproduce itself");
      continue;
    }
    const mismatch = Object.keys(run.outputs).filter((key) => {
      const original = run.outputs[key];
      const repeated = record.outputs[key];
      if (original === null || original === undefined || repeated === null || repeated === undefined) return true;
      const scale = Math.max(Math.abs(original), Number.EPSILON);
      return Math.abs(original - repeated) / scale > record.toleranceRelative;
    });
    if (mismatch.length === 0) {
      reproduced = true;
    } else {
      reasons.push(`reproduction ${record.reproducedRunId} differs or lacks outputs: ${mismatch.join(", ")}`);
    }
  }
  if (matching.length === 0) reasons.push("no independent reproduction record");
  const reproduction = {
    status: reproduced ? ("independently_reproduced" as const) : ("not_demonstrated" as const),
    reasons: reproduced ? [] : reasons,
  };

  const states: ReproducibilityState[] = [];
  if (documented.ok) states.push("documented");
  if (intact.status === "verified") states.push("intact");
  if (reproduction.status === "independently_reproduced") states.push("independently_reproduced");
  if (states.length === 0) states.push("not_demonstrated");
  return { runId: run.runId, documented, intact, reproduction, states };
}

export const STATE_TEXT: Record<ReproducibilityState, { en: string; es: string }> = {
  documented: { en: "Documented", es: "Documentada" },
  intact: { en: "Intact (bytes match manifest)", es: "Íntegra (bytes igual al manifiesto)" },
  independently_reproduced: { en: "Independently reproduced", es: "Reproducción independiente" },
  not_demonstrated: { en: "Not demonstrated", es: "No demostrada" },
};

/** One row per run for a table. Never claims a state the run does not satisfy. */
export function traceRows(traces: readonly RunTrace[]): Array<Record<string, string>> {
  return traces.map((trace) => ({
    run_id: trace.runId,
    documented: trace.documented.ok ? "yes" : `no (${trace.documented.missing.join(", ")})`,
    integrity: trace.intact.status,
    reproduction: trace.reproduction.status,
    states: trace.states.join("|"),
  }));
}
