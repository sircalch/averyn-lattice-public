// Analytics on convergence and EOS series that are already measured. Pure functions: no I/O, no rendering.
//
// Rules: every number here is a difference or a position of an observed value. There are no confidence intervals (the
// series do not carry replicate uncertainty), no extrapolation beyond the data, and no causal wording. Results name the
// rule that produced them so a reader can check it.

import { convergenceSteps, countSignChanges, NOISE_MEV_PER_ATOM, type CoreConvergencePoint, type CoreStep } from "./convergenceCore";

export const ANALYTICS_NOTICE =
  "Differences of observed values. No confidence intervals are computed because the series carry no replicate uncertainty.";

export const MIN_SMEARING_POINTS = 2;
export const MIN_EOS_POINTS = 5;

export interface FamilyComparison {
  readonly status: "compared" | "insufficient";
  readonly differenceMeVPerAtom: number | null;
  readonly rule: string;
}

/** Gamma-point energy minus Monkhorst-Pack energy, both per atom, in meV per atom. Sign follows the first argument. */
export function familyComparison(gammaEvPerAtom: number | null, monkhorstPackEvPerAtom: number | null): FamilyComparison {
  const rule = "difference = (Gamma - Monkhorst-Pack) x 1000 meV/atom at the same cutoff, smearing and atom count";
  if (gammaEvPerAtom === null || monkhorstPackEvPerAtom === null || !Number.isFinite(gammaEvPerAtom) || !Number.isFinite(monkhorstPackEvPerAtom)) {
    return { status: "insufficient", differenceMeVPerAtom: null, rule };
  }
  return { status: "compared", differenceMeVPerAtom: (gammaEvPerAtom - monkhorstPackEvPerAtom) * 1000, rule };
}

export interface SmearingSensitivity {
  readonly status: "measured" | "insufficient";
  readonly points: number;
  readonly spreadMeVPerAtom: number | null;
  /** Energies ordered by increasing smearing: true when the energy is monotonic in smearing (a trend, not a verdict). */
  readonly monotonic: boolean | null;
  readonly rule: string;
}

/** Spread of energies across smearing widths at fixed k mesh and cutoff. */
export function smearingSensitivity(points: ReadonlyArray<{ smearingEv: number; energyEvPerAtom: number }>): SmearingSensitivity {
  const rule = "spread = max - min of energy per atom across the smearing values, in meV/atom; monotonic = no sign change in successive differences";
  const usable = points.filter((point) => Number.isFinite(point.smearingEv) && Number.isFinite(point.energyEvPerAtom));
  const unique = [...new Map(usable.map((point) => [point.smearingEv, point])).values()].sort((a, b) => a.smearingEv - b.smearingEv);
  if (unique.length < MIN_SMEARING_POINTS) return { status: "insufficient", points: unique.length, spreadMeVPerAtom: null, monotonic: null, rule };
  const energies = unique.map((point) => point.energyEvPerAtom);
  const spread = (Math.max(...energies) - Math.min(...energies)) * 1000;
  const diffs = energies.slice(1).map((value, index) => value - energies[index]!);
  const signs = diffs.filter((value) => Math.abs(value) * 1000 > NOISE_MEV_PER_ATOM).map((value) => Math.sign(value));
  const monotonic = signs.every((sign) => sign === signs[0]);
  return { status: "measured", points: unique.length, spreadMeVPerAtom: spread, monotonic, rule };
}

export interface JumpReport {
  readonly status: "measured" | "insufficient";
  readonly steps: readonly CoreStep[];
  /** Steps whose magnitude exceeds the jump threshold. */
  readonly jumps: readonly CoreStep[];
  readonly signChanges: number;
  readonly rule: string;
}

/**
 * Reports jumps between consecutive points of a convergence series. Uses the same step definition as the convergence
 * verdict (convergenceSteps), so the two views agree on every number.
 */
export function jumpReport(points: CoreConvergencePoint[], thresholdMeVPerAtom: number, integerAxis = true): JumpReport {
  const rule = `jump = consecutive step with |delta| > ${thresholdMeVPerAtom} meV/atom; sign changes count steps above the noise level ${NOISE_MEV_PER_ATOM} meV/atom`;
  const steps = convergenceSteps(points, thresholdMeVPerAtom, integerAxis);
  if (steps.length === 0) return { status: "insufficient", steps: [], jumps: [], signChanges: 0, rule };
  const jumps = steps.filter((step) => Math.abs(step.deltaMevPerAtom) > thresholdMeVPerAtom);
  return { status: "measured", steps, jumps, signChanges: countSignChanges(steps), rule };
}

export interface EosMinimumCheck {
  readonly status: "bracketed" | "minimum_outside_interval" | "insufficient";
  readonly minimumIndex: number | null;
  readonly minimumVolume: number | null;
  readonly points: number;
  readonly rule: string;
}

/**
 * Checks whether the lowest energy of the sampled curve is bracketed by its neighbours. A minimum at either end of the
 * sampled volume range is reported as outside the interval: the equilibrium volume is then not determined by the data.
 */
export function eosMinimumCheck(points: ReadonlyArray<{ volume: number; energy: number }>): EosMinimumCheck {
  const rule = "minimum = lowest energy among the sampled volumes; bracketed when it is not at either end of the volume range";
  const sorted = [...points].filter((p) => Number.isFinite(p.volume) && Number.isFinite(p.energy)).sort((a, b) => a.volume - b.volume);
  if (sorted.length < MIN_EOS_POINTS) return { status: "insufficient", minimumIndex: null, minimumVolume: null, points: sorted.length, rule };
  let index = 0;
  for (let i = 1; i < sorted.length; i += 1) if (sorted[i]!.energy < sorted[index]!.energy) index = i;
  const bracketed = index > 0 && index < sorted.length - 1;
  return {
    status: bracketed ? "bracketed" : "minimum_outside_interval",
    minimumIndex: index,
    minimumVolume: sorted[index]!.volume,
    points: sorted.length,
    rule,
  };
}

export interface EosResiduals {
  readonly residualsMeVPerAtom: readonly number[];
  readonly maxAbsMeVPerAtom: number;
  readonly rule: string;
}

/** Residuals of observed energies against predicted energies on the same volumes (both per atom, eV). */
export function eosResiduals(observedEv: readonly number[], predictedEv: readonly number[]): EosResiduals {
  if (observedEv.length !== predictedEv.length) throw new Error("observed and predicted series must have the same length");
  const residualsMeVPerAtom = observedEv.map((value, index) => (value - predictedEv[index]!) * 1000);
  return {
    residualsMeVPerAtom,
    maxAbsMeVPerAtom: residualsMeVPerAtom.reduce((acc, value) => Math.max(acc, Math.abs(value)), 0),
    rule: "residual = (observed - predicted) x 1000 meV/atom at each sampled volume",
  };
}
