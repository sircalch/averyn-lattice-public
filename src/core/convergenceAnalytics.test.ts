import { describe, expect, it } from "vitest";
import type { CoreConvergencePoint } from "./convergenceCore";
import { eosMinimumCheck, eosResiduals, familyComparison, jumpReport, smearingSensitivity } from "./convergenceAnalytics";

// Synthetic fixtures are labelled as such: they test the arithmetic, not any material.
const point = (x: number, energy: number, atoms = 1): CoreConvergencePoint => ({ x, energyExtrapolatedEv: energy, atoms, scfConverged: true, runId: `synthetic-${x}` });

describe("familyComparison", () => {
  it("reports Gamma minus Monkhorst-Pack in meV per atom", () => {
    const result = familyComparison(-3.7, -3.7005);
    expect(result.status).toBe("compared");
    expect(result.differenceMeVPerAtom).toBeCloseTo(0.5, 9);
  });

  it("does not compare when either family is missing", () => {
    expect(familyComparison(null, -3.7).status).toBe("insufficient");
    expect(familyComparison(-3.7, Number.NaN).differenceMeVPerAtom).toBeNull();
  });
});

describe("smearingSensitivity", () => {
  it("reports the spread across smearing values and a monotonic trend", () => {
    const result = smearingSensitivity([
      { smearingEv: 0.3, energyEvPerAtom: -3.70 },
      { smearingEv: 0.1, energyEvPerAtom: -3.72 },
      { smearingEv: 0.2, energyEvPerAtom: -3.71 },
    ]);
    expect(result.status).toBe("measured");
    expect(result.spreadMeVPerAtom).toBeCloseTo(20, 6);
    expect(result.monotonic).toBe(true);
  });

  it("reports non-monotonic behaviour when the energy turns back", () => {
    const result = smearingSensitivity([
      { smearingEv: 0.1, energyEvPerAtom: -3.70 },
      { smearingEv: 0.2, energyEvPerAtom: -3.72 },
      { smearingEv: 0.3, energyEvPerAtom: -3.71 },
    ]);
    expect(result.monotonic).toBe(false);
  });

  it("needs two distinct smearing values", () => {
    expect(smearingSensitivity([{ smearingEv: 0.1, energyEvPerAtom: -3.7 }, { smearingEv: 0.1, energyEvPerAtom: -3.7 }]).status).toBe("insufficient");
  });
});

describe("jumpReport", () => {
  it("lists steps above the jump threshold using the same step definition as the verdict", () => {
    const points = [point(12, -3.700), point(16, -3.7005), point(20, -3.6900), point(24, -3.6902)];
    const report = jumpReport(points, 0.5);
    expect(report.status).toBe("measured");
    expect(report.jumps.map((step) => [step.from, step.to])).toEqual([[16, 20]]);
    // Steps are -0.5, +10 and -0.2 meV/atom: two sign changes among the steps above the noise level.
    expect(report.signChanges).toBe(2);
  });

  it("counts sign changes of the steps above the noise level", () => {
    const points = [point(1, -3.70), point(2, -3.72), point(3, -3.70), point(4, -3.72)];
    expect(jumpReport(points, 1).signChanges).toBe(2);
  });
});

describe("eosMinimumCheck", () => {
  const curve = (minIndex: number) => Array.from({ length: 7 }, (_, index) => ({ volume: 15 + index, energy: -3.7 + 0.02 * (index - minIndex) ** 2 }));

  it("reports a bracketed minimum when the lowest energy is inside the sampled range", () => {
    const check = eosMinimumCheck(curve(3));
    expect(check.status).toBe("bracketed");
    expect(check.minimumVolume).toBe(18);
  });

  it("reports a minimum outside the interval when the lowest energy sits at an end", () => {
    expect(eosMinimumCheck(curve(0)).status).toBe("minimum_outside_interval");
    expect(eosMinimumCheck(curve(6)).status).toBe("minimum_outside_interval");
  });

  it("needs at least five volumes", () => {
    expect(eosMinimumCheck(curve(3).slice(0, 4)).status).toBe("insufficient");
  });
});

describe("eosResiduals", () => {
  it("returns residuals in meV per atom and the largest magnitude", () => {
    const result = eosResiduals([-3.70, -3.71, -3.70], [-3.699, -3.71, -3.7015]);
    expect(result.residualsMeVPerAtom[0]).toBeCloseTo(-1, 9);
    expect(result.maxAbsMeVPerAtom).toBeCloseTo(1.5, 9);
  });

  it("refuses series of different length rather than comparing them partially", () => {
    expect(() => eosResiduals([1, 2], [1])).toThrow(/same length/);
  });
});

/**
 * Regression on recorded Cu bulk EOS evidence (read only). For the three k=16, 500 eV files each evaluation has a
 * volume and a zero-temperature extrapolated energy per atom. The minimum of each sampled curve must be bracketed, which
 * is what the evidence's own sampling is designed to give.
 */
