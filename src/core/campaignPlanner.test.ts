import { describe, expect, it } from "vitest";
import { calculationKey, campaignPlanDocument, planCampaign, type CampaignDraft } from "./campaignPlanner";

function draft(overrides: Partial<CampaignDraft> = {}): CampaignDraft {
  return {
    kind: "kpoint-convergence",
    materialId: "mat-test-cu",
    engine: { available: true, name: "gpaw" },
    kMeshValues: [12, 16, 20],
    cutoffValuesEv: [],
    smearingValuesEv: [],
    volumeScaleValues: [],
    repetitions: null,
    fixed: { cutoffEv: 500, smearingEv: 0.1 },
    maxNewRuns: null,
    ...overrides,
  };
}

const codes = (plan: ReturnType<typeof planCampaign>) => plan.issues.map((entry) => entry.code);

describe("planCampaign validation", () => {
  it("plans a valid k-point convergence in increasing order without starting anything", () => {
    const plan = planCampaign(draft({ kMeshValues: [20, 12, 16] }));
    expect(plan.valid).toBe(true);
    expect(plan.calculations.map((entry) => entry.kMesh)).toEqual([12, 16, 20]);
    expect(plan.calculations.every((entry) => entry.family === "monkhorst-pack")).toBe(true);
    expect(plan.newRuns).toBe(3);
    expect(plan.reusedRuns).toBe(0);
  });

  it("reports a missing engine as an error, and still shows the expansion without making it startable", () => {
    const plan = planCampaign(draft({ engine: { available: false, name: null } }));
    expect(plan.valid).toBe(false);
    expect(codes(plan)).toContain("ENGINE_UNAVAILABLE");
    expect(plan.calculations).toHaveLength(3);
  });

  it("reports missing fixed parameters by name", () => {
    const plan = planCampaign(draft({ fixed: { cutoffEv: null, smearingEv: 0.1 } }));
    expect(plan.valid).toBe(false);
    const issue = plan.issues.find((entry) => entry.code === "MISSING_PARAMETER");
    expect(issue?.field).toBe("fixed.cutoffEv");
  });

  it("rejects a series with too few points", () => {
    const plan = planCampaign(draft({ kMeshValues: [12] }));
    expect(plan.valid).toBe(false);
    expect(codes(plan)).toContain("TOO_FEW_POINTS");
  });

  it("rejects non-positive values and names the field", () => {
    const plan = planCampaign(draft({ kind: "cutoff-convergence", cutoffValuesEv: [400, -5], fixed: { kMesh: 12, smearingEv: 0.1 } }));
    expect(plan.valid).toBe(false);
    expect(plan.issues.some((entry) => entry.code === "NON_POSITIVE_VALUE" && entry.field === "cutoffValuesEv")).toBe(true);
  });

  it("warns about duplicate values and plans each one once", () => {
    const plan = planCampaign(draft({ kMeshValues: [12, 12, 16] }));
    expect(plan.valid).toBe(true);
    expect(plan.issues.some((entry) => entry.code === "DUPLICATE_VALUE" && entry.severity === "warning")).toBe(true);
    expect(plan.calculations).toHaveLength(2);
  });

  it("rejects Gamma-versus-Monkhorst-Pack with more than one mesh, because Gamma never mixes into an MP series", () => {
    const plan = planCampaign(draft({ kind: "gamma-vs-mp", kMeshValues: [12, 16], fixed: { cutoffEv: 500, smearingEv: 0.1 } }));
    expect(plan.valid).toBe(false);
    expect(codes(plan)).toContain("INCOMPATIBLE_PARAMETER");
  });

  it("plans Gamma and MP as two separate families for the comparison", () => {
    const plan = planCampaign(draft({ kind: "gamma-vs-mp", kMeshValues: [12], fixed: { cutoffEv: 500, smearingEv: 0.1 } }));
    expect(plan.valid).toBe(true);
    expect(plan.calculations.map((entry) => entry.family)).toEqual(["gamma", "monkhorst-pack"]);
    expect(plan.calculations[0]!.kMesh).toBeNull();
  });

  it("requires at least five volume points for an energy-volume campaign", () => {
    const four = planCampaign(draft({ kind: "energy-volume", kMeshValues: [], volumeScaleValues: [0.96, 0.98, 1, 1.02], fixed: { kMesh: 16, cutoffEv: 500, smearingEv: 0.1 } }));
    expect(four.valid).toBe(false);
    const five = planCampaign(draft({ kind: "energy-volume", kMeshValues: [], volumeScaleValues: [0.96, 0.98, 1, 1.02, 1.04], fixed: { kMesh: 16, cutoffEv: 500, smearingEv: 0.1 } }));
    expect(five.valid).toBe(true);
    expect(five.calculations).toHaveLength(5);
  });

  it("requires an integer count of at least two for repeatability", () => {
    const one = planCampaign(draft({ kind: "repeatability", repetitions: 1, fixed: { kMesh: 16, cutoffEv: 500, smearingEv: 0.1 } }));
    expect(one.valid).toBe(false);
    const three = planCampaign(draft({ kind: "repeatability", repetitions: 3, fixed: { kMesh: 16, cutoffEv: 500, smearingEv: 0.1 } }));
    expect(three.valid).toBe(true);
    expect(three.calculations.map((entry) => entry.value)).toEqual([1, 2, 3]);
  });

  it("flags a plan that exceeds the accepted budget of new runs", () => {
    const plan = planCampaign(draft({ maxNewRuns: 2 }));
    expect(plan.valid).toBe(false);
    expect(codes(plan)).toContain("BUDGET_EXCEEDED");
  });

  it("requires a kind and a material before anything else", () => {
    const plan = planCampaign(draft({ kind: null, materialId: null }));
    expect(codes(plan)).toEqual(expect.arrayContaining(["MISSING_KIND", "MISSING_MATERIAL"]));
  });
});

describe("reuse of exact verified results", () => {
  it("reuses only an identical verified calculation", () => {
    const exactKey = calculationKey({ materialId: "mat-test-cu", family: "monkhorst-pack", kMesh: 16, cutoffEv: 500, smearingEv: 0.1, volumeScale: null, repetition: null });
    const plan = planCampaign(draft({ kMeshValues: [12, 16], existingVerifiedKeys: [exactKey] }));
    expect(plan.reusedRuns).toBe(1);
    expect(plan.newRuns).toBe(1);
    expect(plan.calculations.find((entry) => entry.kMesh === 16)?.reused).toBe(true);
  });

  it("does not reuse a result that differs in cutoff even when the k mesh is the same", () => {
    const keyAt400 = calculationKey({ materialId: "mat-test-cu", family: "monkhorst-pack", kMesh: 16, cutoffEv: 400, smearingEv: 0.1, volumeScale: null, repetition: null });
    const plan = planCampaign(draft({ kMeshValues: [16], existingVerifiedKeys: [keyAt400] }));
    expect(plan.reusedRuns).toBe(0);
  });

  it("never reuses repetitions, because each repetition is a separate run by definition", () => {
    const key = calculationKey({ materialId: "mat-test-cu", family: "monkhorst-pack", kMesh: 16, cutoffEv: 500, smearingEv: 0.1, volumeScale: null, repetition: 1 });
    const plan = planCampaign(draft({ kind: "repeatability", repetitions: 2, fixed: { kMesh: 16, cutoffEv: 500, smearingEv: 0.1 }, existingVerifiedKeys: [key] }));
    expect(plan.reusedRuns).toBe(0);
    expect(plan.newRuns).toBe(2);
  });
});

describe("plan document", () => {
  it("records that nothing was started and carries the calculation list", () => {
    const plan = planCampaign(draft());
    const text = campaignPlanDocument(plan, draft(), { createdUtc: "2026-11-11T00:00:00Z" });
    const parsed = JSON.parse(text) as { schema: string; status: string; calculations: unknown[]; notice: string };
    expect(parsed.schema).toBe("averyn.campaign-plan/1");
    expect(parsed.status).toBe("planned_not_started");
    expect(parsed.calculations).toHaveLength(3);
    expect(parsed.notice).toMatch(/No calculation was started/);
  });
});
