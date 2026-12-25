import { describe, expect, it } from "vitest";
import {
  comparability,
  convergenceVerdict,
  convergenceSteps,
  countSignChanges,
  duplicateRuns,
  formatDeltaMev,
  missingValues,
  plotSegments,
  type CoreConvergencePoint,
} from "./convergenceCore";

function p(x: number, energy: number, runId = `run-${x}`, scf: boolean | null = true, atoms = 1): CoreConvergencePoint {
  return { x, energyExtrapolatedEv: energy, atoms, scfConverged: scf, runId };
}

// Real Al FCC series, 600 eV, Fermi-Dirac 0.10 eV, energies extrapolated to T=0 (evidence: al-kpoints-*, al-C2-*).
const AL_GAMMA_010 = [
  p(4, -3.455749, "dft-89b04287a3584394"), p(6, -3.804730, "dft-3e6beb2f38904878"), p(8, -3.732940, "dft-cde1350aed9c42d9"),
  p(12, -3.745227, "dft-ac1fc1c6febe419c"), p(14, -3.730196, "dft-69876314c47c450c"), p(16, -3.742764, "dft-96ef8544720d4fa2"),
  p(18, -3.735580, "dft-a5c4920c9dda4b17"), p(20, -3.737214, "dft-058f7b10f8d04ea5"),
];
const AL_MP_010 = [
  p(12, -3.736436), p(14, -3.735709), p(16, -3.737334), p(18, -3.738554), p(20, -3.738383),
];

describe("steps and sign changes", () => {
  it("computes differences in meV per atom from the extrapolated energies", () => {
    const steps = convergenceSteps([p(12, -3.745227), p(14, -3.730196)], 1);
    expect(steps[0]?.deltaMevPerAtom).toBeCloseTo(15.031, 3);
    expect(steps[0]?.accepted).toBe(false);
  });

  it("divides by the atom count", () => {
    const steps = convergenceSteps([p(4, -2, "a", true, 2), p(6, -2.001, "b", true, 2)], 1);
    expect(steps[0]?.deltaMevPerAtom).toBeCloseTo(-0.5, 9);
  });

  it("does not count noise at the resolution of the data as a sign change", () => {
    const steps = convergenceSteps([p(4, -1), p(6, -1 - 1e-7), p(8, -1 - 2e-7)], 1);
    expect(countSignChanges(steps)).toBe(0);
  });

  it("counts a real sign change: down then up is one change", () => {
    const steps = convergenceSteps([p(4, -1), p(6, -1.01), p(8, -1.0)], 1);
    expect(countSignChanges(steps)).toBe(1);
  });
});

describe("verdict", () => {
  it("a flat series is converged under the declared criteria", () => {
    const verdict = convergenceVerdict([p(4, -1.0), p(6, -1.0000001), p(8, -1.0000002), p(10, -1.0000001)], 1);
    expect(verdict.status).toBe("CONVERGED_UNDER_CRITERIA");
    expect(verdict.claimed).toBe(true);
  });

  it("a series whose last step is outside the tolerance is NOT_CONVERGED, even if an earlier one was inside", () => {
    const verdict = convergenceVerdict([p(4, -1.0), p(6, -1.0000001), p(8, -1.0000002), p(10, -1.02)], 1);
    expect(verdict.status).toBe("NOT_CONVERGED");
  });

  it("one small increment is not enough: the window needs the last two steps", () => {
    const verdict = convergenceVerdict([p(4, -1.0), p(6, -1.05), p(8, -1.0000001)], 1);
    expect(verdict.status).toBe("NOT_CONVERGED");
  });

  it("too few points is insufficient data, not a verdict", () => {
    expect(convergenceVerdict([p(4, -1), p(6, -1)], 1).status).toBe("INSUFFICIENT_DATA");
  });

  it("an unconverged SCF prevents the claim", () => {
    const verdict = convergenceVerdict([p(4, -1), p(6, -1), p(8, -1, "x", false), p(10, -1)], 1);
    expect(verdict.claimed).toBe(false);
    expect(verdict.reasons.some((r) => r.includes("SCF"))).toBe(true);
  });

  it("a repeated run is reported and not used in the steps", () => {
    const points = [p(4, -1), p(6, -1), p(6, -1, "repeat"), p(8, -1)];
    const verdict = convergenceVerdict(points, 1);
    expect(verdict.steps).toHaveLength(2);
    expect(duplicateRuns(points)).toEqual([{ x: 6, runId: "repeat" }]);
    expect(verdict.reasons.some((r) => r.includes("repeated run"))).toBe(true);
  });
});

describe("regression on the real aluminium series at 0.10 eV", () => {
  it("the gamma series stays NOT_CONVERGED and oscillates (six sign changes, as the engine reports)", () => {
    const verdict = convergenceVerdict(AL_GAMMA_010, 1);
    expect(verdict.status).toBe("NOT_CONVERGED");
    expect(verdict.signChanges).toBe(6);
    expect(verdict.largestAbsMevPerAtom).toBeGreaterThan(300);
  });

  it("the Monkhorst–Pack series 12–20 is NOT_CONVERGED under the 1 meV criterion, with two sign changes", () => {
    const verdict = convergenceVerdict(AL_MP_010, 1);
    expect(verdict.status).toBe("NOT_CONVERGED");
    expect(verdict.signChanges).toBe(2);
    const last = verdict.steps.slice(-2).map((s) => s.deltaMevPerAtom);
    expect(last[0]).toBeCloseTo(-1.2196, 3);
    expect(last[1]).toBeCloseTo(0.1709, 3);
  });

  it("gaps in the gamma series are reported, and drawn dashed, never as a uniform sequence", () => {
    expect(missingValues(AL_GAMMA_010)).toEqual([5, 7, 9, 10, 11, 13, 15, 17, 19]);
    const segments = plotSegments(AL_GAMMA_010);
    expect(segments.dashed.length, "every gamma step crosses an absent integer").toBe(AL_GAMMA_010.length - 1);
    expect(segments.solid).toEqual([]);
  });

  it("the monkhorst-pack 12–20 series is consecutive only where the mesh has no gap", () => {
    const segments = plotSegments(AL_MP_010);
    expect(segments.dashed).toEqual([[12, 14], [14, 16], [16, 18], [18, 20]]);
  });

  it("the largest step of the MP series is the 12 to 14 step, not an artefact of the ordering", () => {
    const verdict = convergenceVerdict(AL_MP_010, 1);
    expect(verdict.largestAbsMevPerAtom).toBeCloseTo(1.6251, 3);
  });
});

describe("cutoff axis", () => {
  it("cutoff values are not treated as integer mesh sizes", () => {
    const cutoff = [p(300, -3.740635), p(400, -3.741416), p(500, -3.741729), p(600, -3.741924)];
    expect(missingValues(cutoff, false)).toEqual([]);
    expect(plotSegments(cutoff, false).dashed).toEqual([]);
    expect(convergenceVerdict(cutoff, 1, 2, false).steps.map((s) => s.consecutive)).toEqual([true, true, true]);
  });

  it("the 600 eV cutoff step of the Al series is 0.19 meV per atom, printed with its precision", () => {
    const verdict = convergenceVerdict([p(300, -3.740635), p(400, -3.741416), p(500, -3.741729), p(600, -3.741924)], 1, 2, false);
    expect(formatDeltaMev(verdict.steps[2]?.deltaMevPerAtom)).toBe("-0.1950");
  });
});

describe("presentation", () => {
  it("a difference below 0.01 meV is never shown as zero", () => {
    expect(formatDeltaMev(0.000004)).toBe("+4.000e-6");
    expect(formatDeltaMev(0)).toBe("0.0000");
    expect(formatDeltaMev(null)).toBe("—");
  });
});

describe("comparability", () => {
  it("series are comparable only when every fixed parameter is identical", () => {
    const a = { family: "gamma", smearing: 0.1, cutoff: 600, symmetry: "reduced" };
    expect(comparability(a, { ...a }, ["family", "smearing", "cutoff", "symmetry"]).comparable).toBe(true);
    const different = comparability(a, { ...a, smearing: 0.05 }, ["family", "smearing", "cutoff", "symmetry"]);
    expect(different.comparable).toBe(false);
    expect(different.reasons[0]).toContain("smearing");
  });

  it("a missing fixed parameter makes the series incomparable, not comparable by default", () => {
    const result = comparability({ family: "gamma" }, { family: "gamma" }, ["family", "smearing"]);
    expect(result.comparable).toBe(false);
  });
});
