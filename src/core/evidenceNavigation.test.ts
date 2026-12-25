import { describe, expect, it } from "vitest";
import type { ConvergenceStudy, CampaignStudy, EosStudy } from "./gpawStudies";
import { artifactsFor, campaignsOf, coverageOf, EMPTY_SELECTION, mayShowScientificDetail, runDetail, selectAt, seriesOf } from "./evidenceNavigation";

// SYNTHETIC FIXTURE — TEST ONLY. These documents exercise navigation and attribution rules. They are not calculations and
// carry no physical result.
function point(runId: string, n: number, overrides: Record<string, unknown> = {}) {
  return {
    n, run_id: runId, origin: "synthetic", reproduction_of: null, energy_ev: -100 - n, energy_per_atom_ev: -3.5 - n / 100,
    energy_free_ev: null, fermi_ev: 5.1, irreducible: 4 + n, scf_converged: true, iterations: 9, wall_seconds: 60 + n,
    max_rss_kb: 1000 + n, integrity_recorded: "verified", ...overrides,
  };
}

const convergence = {
  schema: "averyn.gpaw-study/1", id: "synthetic-convergence", kind: "convergence", title: "SYNTHETIC convergence fixture",
  material: "synthetic", comparability: "synthetic", smearing_sensitivity: {}, gamma_6_minus_8: {}, label_origin: "synthetic",
  provenance: { generator: "test", exported_utc: "2026-01-01", sources: [] },
  series: [
    { series_id: "mp-0.05", family: "monkhorst-pack", smearing_ev: 0.05, cutoff_ev: 600, symmetry_policy: "reduced", status: "not_converged",
      points: [point("run-A", 12), point("run-B", 16, { wall_seconds: undefined })] },
    { series_id: "gamma-0.05", family: "gamma", smearing_ev: 0.05, cutoff_ev: 600, symmetry_policy: "reduced", status: "insufficient_data",
      points: [point("run-C", 4)] },
  ],
  artifacts: [
    { name: "a.png", kind: "figure", mime: "image/png", title: "Figure for run A", study: "synthetic-convergence", bytes: 10, sha256: "a".repeat(64), run_id: "run-A", coverage: "original_manifest" },
    { name: "d-supplement.json", kind: "diagnostic", mime: "application/json", title: "Supplement diagnostic", study: "synthetic-convergence", bytes: 20, sha256: "b".repeat(64), run_id: "run-B", coverage: "external_supplement", coverage_note: "added after the original manifest" },
    { name: "study-note.md", kind: "report", mime: "text/markdown", title: "Study note", study: "synthetic-convergence", bytes: 30, sha256: "c".repeat(64), run_id: null },
    { name: "unlabelled.md", kind: "report", mime: "text/markdown", title: "No coverage recorded", study: "synthetic-convergence", bytes: 40, sha256: "d".repeat(64), run_id: "run-A" },
    { name: "orphan.json", kind: "diagnostic", mime: "application/json", title: "Cites a run the document lacks", study: "synthetic-convergence", bytes: 50, sha256: "e".repeat(64), run_id: "run-ghost", coverage: "external_supplement" },
  ],
  diagnostics: [],
} as unknown as ConvergenceStudy;

const campaign = {
  schema: "averyn.gpaw-study/1", id: "synthetic-campaign", kind: "campaign", title: "SYNTHETIC campaign fixture", material: "synthetic",
  objective: "test", independent_variable: "n", constants: {}, state: "completed", state_reason: "", budget: { max_new_runs: 1, new_runs_used: 1, blocked_before_start: 0, note: "" },
  label_origin: "synthetic", provenance: { generator: "test", exported_utc: "2026-01-01", sources: [] },
  calculations: [
    { index: 1, family: "monkhorst-pack", n: 12, state: "completed", origin: "synthetic", run_id: "camp-run-1", reused_from: null, energy_extrapolated_ev: -10.5, fermi_ev: 5.0, scf_converged: true, irreducible: 4, full_mesh: 1728, integrity: "verified", wall_seconds: 61, max_rss_kb: 2000, reason: "" },
    { index: 2, family: "gamma", n: 1, state: "reused", origin: "synthetic", run_id: null, reused_from: "camp-run-0", energy_extrapolated_ev: null, fermi_ev: null, scf_converged: null, irreducible: null, full_mesh: null, integrity: "not_checked", wall_seconds: null, max_rss_kb: null, reason: "" },
  ],
  artifacts: [], diagnostics: [],
} as unknown as CampaignStudy;

const eos = { schema: "averyn.gpaw-study/1", id: "synthetic-eos", kind: "eos-synthetic", title: "SYNTHETIC EOS", label_origin: "synthetic" } as unknown as EosStudy;

describe("selection", () => {
  it("clears every child level when the study changes, so no stale run is kept", () => {
    const deep = { studyId: "s1", campaignId: "c1", seriesId: "x1", runId: "r1" };
    expect(selectAt(deep, "study", "s2")).toEqual({ studyId: "s2", campaignId: null, seriesId: null, runId: null });
  });

  it("clears series and run when the campaign changes, and the run when the series changes", () => {
    const deep = { studyId: "s1", campaignId: "c1", seriesId: "x1", runId: "r1" };
    expect(selectAt(deep, "campaign", "c2")).toEqual({ studyId: "s1", campaignId: "c2", seriesId: null, runId: null });
    expect(selectAt(deep, "series", "x2")).toEqual({ studyId: "s1", campaignId: "c1", seriesId: "x2", runId: null });
    expect(selectAt(deep, "run", "r2")).toEqual({ ...deep, runId: "r2" });
  });

  it("starts with nothing selected", () => {
    expect(EMPTY_SELECTION).toEqual({ studyId: null, campaignId: null, seriesId: null, runId: null });
  });
});

describe("study → campaign → series", () => {
  it("treats a convergence study as one campaign whose series are the study's series", () => {
    expect(campaignsOf(convergence)).toEqual([{ id: "synthetic-convergence", label: "SYNTHETIC convergence fixture" }]);
    const series = seriesOf(convergence, "synthetic-convergence");
    expect(series.map((s) => s.id)).toEqual(["mp-0.05", "gamma-0.05"]);
    expect(series[0]!.runIds).toEqual(["run-A", "run-B"]);
    expect(series[0]!.status).toBe("not_converged");
  });

  it("returns no series for a campaign that is not the selected one", () => {
    expect(seriesOf(convergence, "some-other-campaign")).toEqual([]);
  });

  it("groups a campaign's calculations into one series per family", () => {
    const series = seriesOf(campaign, "synthetic-campaign");
    expect(series.map((s) => s.id)).toEqual(["family:monkhorst-pack", "family:gamma"]);
    expect(series[0]!.runIds).toEqual(["camp-run-1"]);
    expect(series[1]!.runIds).toEqual([]);
  });

  it("offers no campaigns for the synthetic EOS demonstration", () => {
    expect(campaignsOf(eos)).toEqual([]);
  });
});

describe("run detail", () => {
  it("shows the values of the selected run with their units, not of another run", () => {
    const detail = runDetail(convergence, "mp-0.05", "run-A");
    expect(detail).not.toBeNull();
    expect(detail!.runId).toBe("run-A");
    expect(detail!.energyEv).toBe(-112);
    expect(detail!.wallSeconds).toBe(72);
    expect(detail!.maxRssKb).toBe(1012);
    expect(detail!.mesh).toBe(12);
    expect(detail!.family).toBe("monkhorst-pack");
    expect(detail!.smearingEv).toBe(0.05);
    expect(detail!.cutoffEv).toBe(600);
    expect(detail!.seriesStatus).toBe("not_converged");
  });

  it("reports a missing field as null instead of inventing it", () => {
    const detail = runDetail(convergence, "mp-0.05", "run-B");
    expect(detail!.wallSeconds).toBeNull();
    expect(detail!.maxRssKb).toBe(1016);
  });

  it("does not attribute a run to a series it does not belong to", () => {
    expect(runDetail(convergence, "gamma-0.05", "run-A")).toBeNull();
    expect(runDetail(convergence, "mp-0.05", "run-C")).toBeNull();
  });

  it("returns nothing until both a series and a run are chosen", () => {
    expect(runDetail(convergence, null, "run-A")).toBeNull();
    expect(runDetail(convergence, "mp-0.05", null)).toBeNull();
  });

  it("reads campaign calculations, including the state and the reuse link", () => {
    const detail = runDetail(campaign, "family:monkhorst-pack", "camp-run-1");
    expect(detail!.energyEv).toBe(-10.5);
    expect(detail!.calculationState).toBe("completed");
    expect(detail!.integrityRecorded).toBe("verified");
    expect(runDetail(campaign, "family:gamma", "camp-run-1")).toBeNull();
  });
});

describe("artefacts and coverage", () => {
  it("separates the artefacts of one run from study-level artefacts", () => {
    const { forRun, studyLevel } = artifactsFor(convergence, "run-A");
    expect(forRun.map((a) => a.name)).toEqual(["a.png", "unlabelled.md"]);
    expect(studyLevel.map((a) => a.name)).toEqual(["study-note.md"]);
  });

  it("reports an external supplement as a supplement, never as covered by the original manifest", () => {
    const supplement = artifactsFor(convergence, "run-B").forRun[0]!;
    expect(supplement.name).toBe("d-supplement.json");
    expect(coverageOf(supplement)).toBe("external_supplement");
  });

  it("reports an artefact without a recorded coverage as not recorded", () => {
    const unlabelled = artifactsFor(convergence, "run-A").forRun.find((a) => a.name === "unlabelled.md")!;
    expect(coverageOf(unlabelled)).toBe("not_recorded");
  });

  it("covers an artefact by the original manifest only when the document says so", () => {
    const figure = artifactsFor(convergence, "run-A").forRun.find((a) => a.name === "a.png")!;
    expect(coverageOf(figure)).toBe("original_manifest");
  });

  it("lists an artefact that cites a run the document lacks as a broken reference, attributed to no run", () => {
    const { brokenReferences, forRun } = artifactsFor(convergence, "run-A");
    expect(brokenReferences.map((a) => a.name)).toEqual(["orphan.json"]);
    expect(forRun.some((a) => a.name === "orphan.json")).toBe(false);
    expect(artifactsFor(convergence, "run-B").brokenReferences.map((a) => a.name)).toEqual(["orphan.json"]);
  });

  it("reports no broken reference when every cited run exists", () => {
    expect(artifactsFor(campaign, "camp-run-1").brokenReferences).toEqual([]);
  });

  it("gives no artefacts for a run that has none, instead of listing another run's", () => {
    expect(artifactsFor(convergence, "run-C").forRun).toEqual([]);
  });

  it("treats the EOS demonstration as having no artefact list", () => {
    expect(artifactsFor(eos, "anything")).toEqual({ forRun: [], studyLevel: [], brokenReferences: [] });
  });
});

describe("scientific detail is gated by the backend's integrity", () => {
  it("allows scientific detail only for a verified study", () => {
    expect(mayShowScientificDetail("verified")).toBe(true);
    expect(mayShowScientificDetail("not_verified")).toBe(false);
    expect(mayShowScientificDetail("modified")).toBe(false);
    expect(mayShowScientificDetail("missing")).toBe(false);
    expect(mayShowScientificDetail(undefined)).toBe(false);
  });
});
