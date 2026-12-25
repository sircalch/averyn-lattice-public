import type { ConvergencePoint, ConvergenceVariable, GpawKpointPolicy, GpawRunSummary } from "./gpawBridge";

// Pure grouping of stored runs into comparable series. Only runs that share a compatibility key (same structure,
// policy, engine and the fixed SCF settings) are compared. Inside a group, a series varies one parameter with the other
// fixed: the k mesh at one cutoff, or the cutoff at one k mesh.

export type ConvergenceSeries = {
  variable: ConvergenceVariable;
  fixedParameter: ConvergenceVariable;
  fixedValue: number;
  points: ConvergencePoint[];
};

export type ConvergenceGroup = {
  key: string;
  policy: GpawKpointPolicy | null;
  engineVersion: string | null;
  atoms: number | null;
  kSeries: ConvergenceSeries | null;
  cutoffSeries: ConvergenceSeries | null;
};

function bestSeries(runs: GpawRunSummary[], variable: ConvergenceVariable, fixed: ConvergenceVariable): ConvergenceSeries | null {
  const byFixed = new Map<number, GpawRunSummary[]>();
  for (const run of runs) {
    const value = run[fixed];
    if (typeof value !== "number") continue;
    const members = byFixed.get(value) ?? [];
    members.push(run);
    byFixed.set(value, members);
  }
  let best: { value: number; members: GpawRunSummary[]; distinct: number } | null = null;
  for (const [value, members] of byFixed) {
    const distinct = new Set(members.map((member) => member[variable])).size;
    if (distinct >= 2 && (best === null || distinct > best.distinct)) best = { value, members, distinct };
  }
  if (best === null) return null;
  // One point per varied value. Runs arrive newest first, so the most recent run for a value is the one kept.
  const seen = new Set<number>();
  const points: ConvergencePoint[] = [];
  for (const member of best.members) {
    const value = member[variable];
    if (typeof value !== "number" || seen.has(value)) continue;
    seen.add(value);
    points.push(member);
  }
  return { variable, fixedParameter: fixed, fixedValue: best.value, points };
}

/** Groups comparable runs. Runs without a compatibility key or without an energy are not comparable and are left out. */
export function groupConvergenceSeries(summaries: GpawRunSummary[]): ConvergenceGroup[] {
  const byKey = new Map<string, GpawRunSummary[]>();
  for (const summary of summaries) {
    if (summary.compatibilityKey === null || summary.kpointsPerAxis === null || summary.ecutEv === null) continue;
    if (summary.energyPerAtomEv === null || summary.atoms === null) continue;
    const members = byKey.get(summary.compatibilityKey) ?? [];
    members.push(summary);
    byKey.set(summary.compatibilityKey, members);
  }
  const groups: ConvergenceGroup[] = [];
  for (const [key, runs] of byKey) {
    const kSeries = bestSeries(runs, "kpointsPerAxis", "ecutEv");
    const cutoffSeries = bestSeries(runs, "ecutEv", "kpointsPerAxis");
    if (kSeries === null && cutoffSeries === null) continue;
    const first = runs[0];
    if (first === undefined) continue;
    groups.push({
      key,
      policy: first.kpointPolicy,
      engineVersion: first.engineVersion,
      atoms: first.atoms,
      kSeries,
      cutoffSeries,
    });
  }
  return groups;
}

/**
 * Runs with a finished energy that cannot be compared, with the data that is missing from their record. Such runs are
 * listed, never completed with assumed values.
 */
export function nonComparableRuns(summaries: GpawRunSummary[]): Array<{ runId: string; missing: string[] }> {
  return summaries
    .filter((summary) => summary.compatibilityKey === null && summary.energyExtrapolatedEv !== null)
    .map((summary) => ({ runId: summary.runId, missing: summary.missingForComparison }));
}
