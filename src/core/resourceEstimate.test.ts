import { describe, expect, it } from "vitest";
import { describeEstimate, estimateResources, INSUFFICIENT_DATA_MESSAGE, type TimingSample } from "./resourceEstimate";

const sample = (seconds: number, extra: Partial<TimingSample> = {}): TimingSample => ({
  seconds,
  atoms: 1,
  engine: "gpaw",
  kMesh: 16,
  cutoffEv: 500,
  ...extra,
});

describe("estimateResources", () => {
  it("gives no number with fewer than three usable samples and uses the fixed message", () => {
    const result = estimateResources({ newRuns: 7, atomsPerRun: 1, engine: "gpaw", kMesh: 16, cutoffEv: 500, samples: [sample(30), sample(32)] });
    expect(result.status).toBe("insufficient");
    if (result.status === "insufficient") expect(result.message).toBe(INSUFFICIENT_DATA_MESSAGE);
    expect(describeEstimate(result)).toMatch(/^INSUFFICIENT DATA FOR RELIABLE ESTIMATE/);
  });

  it("does not use samples from another k mesh or cutoff, since cost depends strongly on both", () => {
    const samples = [sample(30, { kMesh: 12 }), sample(31, { kMesh: 12 }), sample(32, { kMesh: 12 })];
    const result = estimateResources({ newRuns: 7, atomsPerRun: 1, engine: "gpaw", kMesh: 20, cutoffEv: 500, samples });
    expect(result.status).toBe("insufficient");
  });

  it("does not use samples from another engine", () => {
    const samples = [sample(30, { engine: "other" }), sample(31, { engine: "other" }), sample(32, { engine: "other" })];
    expect(estimateResources({ newRuns: 2, atomsPerRun: 1, engine: "gpaw", kMesh: 16, cutoffEv: 500, samples }).status).toBe("insufficient");
  });

  it("returns a labelled ESTIMATE with a range from comparable samples and scales by atom count", () => {
    const samples = [sample(30, { atoms: 2 }), sample(40, { atoms: 2 }), sample(50, { atoms: 2 })];
    const result = estimateResources({ newRuns: 4, atomsPerRun: 4, engine: "gpaw", kMesh: 16, cutoffEv: 500, samples });
    expect(result.status).toBe("estimate");
    if (result.status !== "estimate") return;
    expect(result.label).toBe("ESTIMATE");
    // Per-run cost scaled to 4 atoms: 60, 80, 100 s; four runs.
    expect(result.lowSeconds).toBeCloseTo(240, 9);
    expect(result.centralSeconds).toBeCloseTo(320, 9);
    expect(result.highSeconds).toBeCloseTo(400, 9);
    expect(result.wideSpread).toBe(false);
    expect(describeEstimate(result)).toMatch(/^ESTIMATE:/);
  });

  it("flags a wide spread between samples", () => {
    const samples = [sample(10), sample(20), sample(60)];
    const result = estimateResources({ newRuns: 1, atomsPerRun: 1, engine: "gpaw", kMesh: 16, cutoffEv: 500, samples });
    expect(result.status === "estimate" && result.wideSpread).toBe(true);
  });

  it("ignores samples that are not finite, zero, or without atoms", () => {
    const samples = [sample(0), sample(Number.NaN), sample(30, { atoms: 0 }), sample(30), sample(31), sample(32)];
    const result = estimateResources({ newRuns: 1, atomsPerRun: 1, engine: "gpaw", kMesh: 16, cutoffEv: 500, samples });
    expect(result.status === "estimate" && result.samples).toBe(3);
  });
});

/**
 * Regression on the historical Cu bulk EOS evidence (read only). Each file holds 7 evaluations with recorded
 * duration_seconds and an elapsed total. The three files at k=16 and 500 eV form a comparable group. Each file is
 * predicted from the other two; the prediction must sit within 25 % of the recorded elapsed time and its range must cover it.
 * Samples from other k meshes or cutoffs are not comparable and must not be pooled into the estimate.
 */
