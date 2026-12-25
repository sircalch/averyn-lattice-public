// Single source of truth for the GPAW convergence rules, shared by every view that shows a convergence series
// (the desktop index view and the scientific study view). Pure functions: no I/O, no rendering.
//
// The rules mirror scripts/experimental/gpaw_convergence_v2.py (series_steps and verdict): a step is accepted when its
// magnitude is within the tolerance (inclusive); the claim needs the last `window` steps accepted and SCF converged at
// every point. The claim is a numerical diagnosis under the declared criteria only; it is not the infinite-mesh limit.

export type CoreConvergencePoint = {
  /** Mesh points per axis (or the cutoff value when the series varies the cutoff). */
  x: number;
  energyExtrapolatedEv: number;
  atoms: number;
  scfConverged: boolean | null;
  runId: string;
};

export type CoreStep = {
  from: number;
  to: number;
  deltaMevPerAtom: number;
  accepted: boolean;
  /** False when intermediate values of the varied parameter are absent between `from` and `to`. */
  consecutive: boolean;
};

export type CoreVerdictStatus = "CONVERGED_UNDER_CRITERIA" | "NOT_CONVERGED" | "INSUFFICIENT_DATA";

export type CoreVerdict = {
  status: CoreVerdictStatus;
  claimed: boolean;
  steps: CoreStep[];
  allScfConverged: boolean;
  signChanges: number;
  largestAbsMevPerAtom: number | null;
  reasons: string[];
};

/** Steps below this magnitude are at the resolution of the data: they are neither a sign change nor an oscillation. */
export const NOISE_MEV_PER_ATOM = 0.01;

/** Keeps a difference that is small in meV from being shown as zero by rounding. */
export function formatDeltaMev(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const sign = value > 0 ? "+" : "";
  if (value !== 0 && Math.abs(value) < 0.01) return `${sign}${value.toExponential(3)}`;
  return `${sign}${value.toFixed(4)}`;
}

/**
 * Points sorted by the varied parameter, with unusable points removed. When a value appears more than once (a repetition),
 * the first run is used and the others are reported by `duplicateRuns`: they are never silently dropped.
 */
export function orderPoints(points: CoreConvergencePoint[]): CoreConvergencePoint[] {
  const usable = points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.energyExtrapolatedEv) && p.atoms > 0);
  const sorted = [...usable].sort((a, b) => a.x - b.x);
  const unique: CoreConvergencePoint[] = [];
  for (const point of sorted) {
    if (unique.length === 0 || unique[unique.length - 1]?.x !== point.x) unique.push(point);
  }
  return unique;
}

/** Runs that share a value with an earlier run in the same series. They are not part of the steps; they are listed. */
export function duplicateRuns(points: CoreConvergencePoint[]): Array<{ x: number; runId: string }> {
  const usable = points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.energyExtrapolatedEv) && p.atoms > 0);
  const sorted = [...usable].sort((a, b) => a.x - b.x);
  const duplicates: Array<{ x: number; runId: string }> = [];
  for (let i = 1; i < sorted.length; i += 1) {
    const previous = sorted[i - 1];
    const current = sorted[i];
    if (previous && current && previous.x === current.x) duplicates.push({ x: current.x, runId: current.runId });
  }
  return duplicates;
}

/**
 * Steps between consecutive values. On the mesh axis (integers) a step is consecutive only when the next integer is the
 * next value; on the cutoff axis (eV values listed by the series) every listed step is consecutive by definition.
 */
export function convergenceSteps(points: CoreConvergencePoint[], toleranceMevPerAtom: number, integerAxis = true): CoreStep[] {
  const ordered = orderPoints(points);
  const steps: CoreStep[] = [];
  for (let i = 1; i < ordered.length; i += 1) {
    const left = ordered[i - 1];
    const right = ordered[i];
    if (!left || !right) continue;
    const delta = ((right.energyExtrapolatedEv - left.energyExtrapolatedEv) * 1000) / right.atoms;
    steps.push({
      from: left.x,
      to: right.x,
      deltaMevPerAtom: delta,
      accepted: Math.abs(delta) <= toleranceMevPerAtom,
      consecutive: integerAxis ? right.x - left.x === 1 : true,
    });
  }
  return steps;
}

/** Absent values of the varied parameter between the smallest and largest point. They are listed, never interpolated. */
export function missingValues(points: CoreConvergencePoint[], integerAxis = true): number[] {
  if (!integerAxis) return [];
  const ordered = orderPoints(points);
  if (ordered.length === 0) return [];
  const present = new Set(ordered.map((p) => p.x));
  const low = ordered[0]?.x ?? 0;
  const high = ordered[ordered.length - 1]?.x ?? 0;
  const missing: number[] = [];
  for (let value = low; value <= high; value += 1) if (!present.has(value)) missing.push(value);
  return missing;
}

/** Sign changes among the steps that are above the resolution of the data. */
export function countSignChanges(steps: CoreStep[]): number {
  const signs = steps
    .filter((s) => Math.abs(s.deltaMevPerAtom) >= NOISE_MEV_PER_ATOM)
    .map((s) => (s.deltaMevPerAtom > 0 ? 1 : -1));
  let changes = 0;
  for (let i = 1; i < signs.length; i += 1) if (signs[i] !== signs[i - 1]) changes += 1;
  return changes;
}

export function convergenceVerdict(
  points: CoreConvergencePoint[],
  toleranceMevPerAtom: number,
  window = 2,
  integerAxis = true,
): CoreVerdict {
  const ordered = orderPoints(points);
  const steps = convergenceSteps(ordered, toleranceMevPerAtom, integerAxis);
  const allScfConverged = ordered.length > 0 && ordered.every((p) => p.scfConverged === true);
  const reasons: string[] = [];
  const largest = steps.length > 0 ? Math.max(...steps.map((s) => Math.abs(s.deltaMevPerAtom))) : null;
  const signChanges = countSignChanges(steps);
  const duplicates = duplicateRuns(points);
  if (duplicates.length > 0) {
    reasons.push(`${duplicates.length} repeated run(s) not used in the steps: ${duplicates.map((d) => d.runId).join(", ")}`);
  }
  if (ordered.length < window + 1) {
    reasons.push(`fewer than ${window + 1} mesh points: the ${window}-step window cannot be evaluated`);
    return { status: "INSUFFICIENT_DATA", claimed: false, steps, allScfConverged, signChanges, largestAbsMevPerAtom: largest, reasons };
  }
  const tail = steps.slice(-window);
  const windowOk = tail.length === window && tail.every((s) => s.accepted);
  if (!windowOk) reasons.push(`a step in the last ${window} exceeds ${toleranceMevPerAtom} meV/atom`);
  if (!allScfConverged) reasons.push("some point has an SCF that is not converged");
  if (signChanges > 0) reasons.push(`${signChanges} sign change(s): an oscillating series`);
  const claimed = windowOk && allScfConverged;
  if (claimed) reasons.push(`the last ${window} steps are within ${toleranceMevPerAtom} meV/atom`);
  return {
    status: claimed ? "CONVERGED_UNDER_CRITERIA" : "NOT_CONVERGED",
    claimed,
    steps,
    allScfConverged,
    signChanges,
    largestAbsMevPerAtom: largest,
    reasons,
  };
}

/** Line segments of the plot: solid between consecutive values, dashed across an absent intermediate value. */
export function plotSegments(points: CoreConvergencePoint[], integerAxis = true): { solid: Array<[number, number]>; dashed: Array<[number, number]> } {
  const steps = convergenceSteps(points, Number.POSITIVE_INFINITY, integerAxis);
  const solid: Array<[number, number]> = [];
  const dashed: Array<[number, number]> = [];
  for (const step of steps) (step.consecutive ? solid : dashed).push([step.from, step.to]);
  return { solid, dashed };
}

export type Comparability = { comparable: boolean; reasons: string[] };

/**
 * Whether two series may be drawn together. Series are compared only when every parameter that is not the varied one is
 * identical. The caller states those parameters explicitly; nothing is inferred from labels.
 */
export function comparability(
  a: Record<string, string | number | null | undefined>,
  b: Record<string, string | number | null | undefined>,
  fixed: string[],
): Comparability {
  const reasons: string[] = [];
  for (const key of fixed) {
    const left = a[key];
    const right = b[key];
    if (left === null || left === undefined || right === null || right === undefined) {
      reasons.push(`${key} is missing`);
    } else if (left !== right) {
      reasons.push(`${key} differs (${left} vs ${right})`);
    }
  }
  return { comparable: reasons.length === 0, reasons };
}
