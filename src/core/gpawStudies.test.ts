import { describe, expect, it } from "vitest";
import {
  eosFitFor,
  isStudyId,
  missingSizes,
  parseStudyDocument,
  recomputeSteps,
  stepsAgree,
  type ConvergenceSeriesRecord,
  type EosStudy,
} from "./gpawStudies";

const provenance = { generator: "study_export/1", exported_utc: "2026-11-11T00:00:00Z", sources: [] };

function point(n: number, energy: number, origin: "dft" | "reproduced" = "dft") {
  return {
    n, run_id: `dft-${n}`, origin, reproduction_of: null, energy_ev: energy, energy_per_atom_ev: energy,
    energy_free_ev: null, fermi_ev: null, irreducible: null, scf_converged: true, iterations: 7,
    wall_seconds: null, max_rss_kb: null, integrity_recorded: null,
  };
}

function series(points: ReturnType<typeof point>[]): ConvergenceSeriesRecord {
  const sorted = [...points].sort((a, b) => a.n - b.n);
  const steps = recomputeSteps(sorted).map((s) => ({ ...s, adjacent: s.to_n - s.from_n === 1 }));
  return {
    series_id: "gamma|smear0.1|ecut600|reduced", family: "gamma", smearing_ev: 0.1, cutoff_ev: 600,
    symmetry_policy: "reduced", status: "not_converged", reasons: [], sign_changes: 0,
    max_abs_step_mev_per_atom: null, outliers_kept_and_flagged: [],
    criterion: { step_mev_per_atom: 1, window: 2, min_points: 3, note: "" },
    missing_sizes_between_min_and_max: [], points, steps,
  };
}

describe("study identifiers", () => {
  it("accepts the identifier pattern and refuses anything that could name a path", () => {
    expect(isStudyId("al-fcc-c2-smear010-n12-20")).toBe(true);
    for (const bad of ["../x", "a/b", "AL", "", "a".repeat(81), "al.json", "al_c2"]) {
      expect(isStudyId(bad), bad).toBe(false);
    }
  });
});

describe("parseStudyDocument", () => {
  it("refuses a document with the wrong schema", () => {
    expect(() => parseStudyDocument({ schema: "other", id: "x", kind: "campaign", title: "t", provenance })).toThrow(/schema/);
  });

  it("refuses a campaign calculation without a valid origin", () => {
    const doc = { schema: "averyn.gpaw-study/1", id: "x", kind: "campaign", title: "t", provenance,
      calculations: [{ origin: "guessed", integrity: "verified", energy_extrapolated_ev: -3.7 }] };
    expect(() => parseStudyDocument(doc)).toThrow(/origin/);
  });

  it("refuses a non-finite energy", () => {
    const doc = { schema: "averyn.gpaw-study/1", id: "x", kind: "convergence", title: "t", provenance,
      series: [{ points: [{ energy_ev: Number.NaN, origin: "dft" }] }] };
    expect(() => parseStudyDocument(doc)).toThrow(/finite/);
  });

  it("refuses an EOS demonstration that is not labelled synthetic", () => {
    const doc = { schema: "averyn.gpaw-study/1", id: "eos", kind: "eos-synthetic", title: "t", provenance,
      label_origin: "dft", fits: [], volumes_ang3_per_atom: [], energies_ev_per_atom: [] };
    expect(() => parseStudyDocument(doc)).toThrow(/synthetic/);
  });

  it("accepts a well-formed convergence document", () => {
    const doc = { schema: "averyn.gpaw-study/1", id: "conv", kind: "convergence", title: "t", provenance,
      series: [series([point(12, -3.745), point(14, -3.73)])] };
    expect(parseStudyDocument(doc).kind).toBe("convergence");
  });
});

describe("steps and mesh gaps", () => {
  it("recomputes differences in meV per atom from the energies", () => {
    const steps = recomputeSteps([point(12, -3.745227), point(14, -3.730196)]);
    expect(steps[0]?.delta_mev_per_atom).toBeCloseTo(15.031, 3);
  });

  it("detects a stored step that does not agree with the energies", () => {
    const good = series([point(12, -3.745), point(14, -3.73)]);
    expect(stepsAgree(good)).toBe(true);
    const tampered = { ...good, steps: good.steps.map((s) => ({ ...s, delta_mev_per_atom: s.delta_mev_per_atom + 1 })) };
    expect(stepsAgree(tampered)).toBe(false);
  });

  it("lists the absent sizes between the smallest and largest point, never interpolating them", () => {
    expect(missingSizes([{ n: 4 }, { n: 6 }, { n: 8 }])).toEqual([5, 7]);
    expect(missingSizes([{ n: 12 }, { n: 13 }])).toEqual([]);
    expect(missingSizes([])).toEqual([]);
  });
});

describe("EOS demonstration", () => {
  const eos: EosStudy = {
    schema: "averyn.gpaw-study/1", id: "eos", kind: "eos-synthetic", title: "SYNTHETIC DEMONSTRATION — NOT DFT RESULTS",
    warning: "", truth: { v0_ang3_per_atom: 16.4796, e0_ev_per_atom: -3.7, b0_gpa: 76.9, b1: 4.5 },
    volumes_ang3_per_atom: [16, 17], energies_ev_per_atom: [-3.7, -3.69], provenance: { ...provenance, method: "synthetic" },
    fits: [{ model: "vinet", v0_ang3_per_atom: 16.4, e0_ev_per_atom: -3.7, a0_ang: 4.03, b0_gpa: 77, b1: 4.5,
      rms_mev_per_atom: 0, max_abs_mev_per_atom: 0, inside_interval: true, residuals_mev: [0, 0],
      curve: { volume_ang3_per_atom: [16, 17], energy_ev_per_atom: [-3.7, -3.69] } }],
    verdict: "stable_under_criteria", verdict_reasons: [], spread: {}, leave_one_out: [],
    reference_published: { source: "DeltaCodesDFT WIEN2k", v0_ang3_per_atom: 16.4796, b0_gpa: 78.077, b1: 4.57, note: "" },
    label_origin: "synthetic",
  };

  it("returns the fit for a model that is present and null for one that is not", () => {
    expect(eosFitFor(eos, "vinet")?.v0_ang3_per_atom).toBe(16.4);
    expect(eosFitFor(eos, "birchmurnaghan")).toBeNull();
  });

  it("keeps its synthetic label; the reference is published, not a Lattice result", () => {
    expect(eos.label_origin).toBe("synthetic");
    expect(eos.reference_published.source).toMatch(/WIEN2k/);
  });
});
