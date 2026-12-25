import { describe, expect, it } from "vitest";
import type { CampaignStudy, ConvergenceStudy, EosStudy } from "./gpawStudies";
import { buildStudyReport, NOT_AVAILABLE, ReportRefusedError, SYNTHETIC_BANNER } from "./studyReport";
import { buildReportFiles } from "./scientificReport";

// SYNTHETIC FIXTURES — TEST ONLY. Values exist to check the report's content and attribution. They are not calculations,
// not DFT results and not Al FCC data.
function point(runId: string, n: number, overrides: Record<string, unknown> = {}) {
  return {
    n, run_id: runId, origin: "synthetic", reproduction_of: null, energy_ev: -100 - n, energy_per_atom_ev: -3.5 - n / 100,
    energy_free_ev: null, fermi_ev: 5.1, irreducible: 4 + n, scf_converged: true, iterations: 9, wall_seconds: 60 + n,
    max_rss_kb: 1000 + n, integrity_recorded: "verified", ...overrides,
  };
}

const convergence = {
  schema: "averyn.gpaw-study/1", id: "synthetic-conv", kind: "convergence", title: "SYNTHETIC convergence fixture",
  material: "synthetic-material", comparability: "synthetic-comparability", smearing_sensitivity: {}, gamma_6_minus_8: {},
  label_origin: "synthetic", provenance: { generator: "synthetic-generator", exported_utc: "2026-01-01", sources: [] },
  series: [
    { series_id: "mp-0.05", family: "monkhorst-pack", smearing_ev: 0.05, cutoff_ev: 600, symmetry_policy: "reduced", status: "not_converged",
      sign_changes: 2, max_abs_step_mev_per_atom: 3.5, criterion: { step_mev_per_atom: 1, window: 2, min_points: 3, note: "" },
      reasons: [], outliers_kept_and_flagged: [], missing_sizes_between_min_and_max: [],
      points: [point("run-A", 12), point("run-B", 16, { wall_seconds: undefined })],
      steps: [{ from_n: 12, to_n: 16, delta_mev_per_atom: -3.5, adjacent: false }] },
    { series_id: "gamma-0.05", family: "gamma", smearing_ev: 0.05, cutoff_ev: 600, symmetry_policy: "reduced", status: "insufficient_data",
      sign_changes: 0, max_abs_step_mev_per_atom: null, criterion: { step_mev_per_atom: 1, window: 2, min_points: 3, note: "" },
      reasons: [], outliers_kept_and_flagged: [], missing_sizes_between_min_and_max: [], points: [point("run-C", 4)], steps: [] },
  ],
  artifacts: [
    { name: "supplement.json", kind: "diagnostic", mime: "application/json", title: "Supplement", study: "synthetic-conv", bytes: 20, sha256: "b".repeat(64), run_id: "run-B", coverage: "external_supplement", coverage_note: "added after the original manifest" },
    { name: "orphan.json", kind: "diagnostic", mime: "application/json", title: "Orphan", study: "synthetic-conv", bytes: 9, sha256: "e".repeat(64), run_id: "run-ghost", coverage: "original_manifest" },
    { name: "covered.png", kind: "figure", mime: "image/png", title: "Covered", study: "synthetic-conv", bytes: 9, sha256: "a".repeat(64), run_id: "run-A", coverage: "original_manifest" },
  ],
  diagnostics: [],
} as unknown as ConvergenceStudy;

const campaign = {
  schema: "averyn.gpaw-study/1", id: "synthetic-campaign", kind: "campaign", title: "SYNTHETIC campaign fixture", material: "synthetic-material",
  objective: "test", independent_variable: "n", constants: {}, state: "completed", state_reason: "", budget: { max_new_runs: 1, new_runs_used: 1, blocked_before_start: 0, note: "" },
  label_origin: "synthetic", provenance: { generator: "synthetic-generator", exported_utc: "2026-01-01", sources: [] },
  calculations: [
    { index: 1, family: "monkhorst-pack", n: 12, state: "completed", origin: "synthetic", run_id: "camp-1", reused_from: null, energy_extrapolated_ev: -10.5, fermi_ev: 5, scf_converged: true, irreducible: 4, full_mesh: 1728, integrity: "verified", wall_seconds: 61, max_rss_kb: 2000, reason: "" },
  ],
  artifacts: [], diagnostics: [],
} as unknown as CampaignStudy;

const eos = {
  schema: "averyn.gpaw-study/1", id: "synthetic-eos", kind: "eos-synthetic", title: "SYNTHETIC EOS", label_origin: "synthetic",
  warning: "synthetic demonstration", provenance: { generator: "synthetic-generator", exported_utc: "2026-01-01", sources: [] },
  volumes_ang3_per_atom: [1, 2], energies_ev_per_atom: [1, 2], truth: {}, verdict: "", verdict_reasons: [], spread: {}, leave_one_out: [],
  reference_published: {}, fits: [{ model: "birchmurnaghan", v0_ang3_per_atom: 16.5, e0_ev_per_atom: -3.7, a0_ang: 4.05, b0_gpa: 77, b1: 4.5, rms_mev_per_atom: 0, max_abs_mev_per_atom: 0, inside_interval: true, residuals_mev: [], curve: { volume_ang3_per_atom: [], energy_ev_per_atom: [] } }],
} as unknown as EosStudy;

const options = { integrity: "verified" as const, generatedUtc: "2026-11-12T00:00:00Z", sections: ["runs", "steps", "figure"] as const };

describe("integrity gate", () => {
  it("refuses to build a report from a study whose integrity is not verified", () => {
    expect(() => buildStudyReport(convergence, { ...options, integrity: "not_verified" })).toThrow(ReportRefusedError);
    expect(() => buildStudyReport(convergence, { ...options, integrity: undefined })).toThrow(ReportRefusedError);
  });
});

describe("convergence content", () => {
  it("reports each series with its recorded status, unchanged: NOT_CONVERGED stays NOT_CONVERGED", () => {
    const report = buildStudyReport(convergence, { ...options, figureSeriesId: "mp-0.05" });
    const series = report.input.tables.find((t) => t.name === "series")!;
    const mp = series.rows.find((r) => r.series_id === "mp-0.05")!;
    expect(mp.status).toBe("NOT_CONVERGED");
    expect(mp.smearing_ev).toBe(0.05);
    expect(mp.cutoff_ev).toBe(600);
    expect(mp.sign_changes).toBe(2);
    expect(series.rows.find((r) => r.series_id === "gamma-0.05")!.status).toBe("INSUFFICIENT_DATA");
  });

  it("states that no convergence is declared, using the document's status and no conclusion of its own", () => {
    const report = buildStudyReport(convergence, options);
    const state = report.input.notices!.find((n) => n.title === "Estado científico")!;
    expect(state.lines.join(" ")).toContain("NOT_CONVERGED");
    expect(state.lines.join(" ")).toContain("no declara convergencia");
  });

  it("keeps each run's values with its own series, never mixing series", () => {
    const report = buildStudyReport(convergence, options);
    const runs = report.input.tables.find((t) => t.name === "runs")!;
    const runB = runs.rows.find((r) => r.run_id === "run-B")!;
    expect(runB.series_id).toBe("mp-0.05");
    expect(runB.n).toBe(16);
    expect(runB.energy_ev).toBe(-116);
    expect(runs.rows.find((r) => r.run_id === "run-C")!.series_id).toBe("gamma-0.05");
  });

  it("writes a missing field as not available, never as zero", () => {
    const report = buildStudyReport(convergence, options);
    const runB = report.input.tables.find((t) => t.name === "runs")!.rows.find((r) => r.run_id === "run-B")!;
    expect(runB.wall_seconds).toBe(NOT_AVAILABLE);
    expect(runB.max_rss_kb).toBe(1016);
  });

  it("does not invent the engine, its version or the structure when the document does not record them", () => {
    const report = buildStudyReport(convergence, options);
    expect(report.input.parameters.engine).toBe(NOT_AVAILABLE);
    expect(report.input.parameters.engine_version).toBe(NOT_AVAILABLE);
    expect(report.input.parameters.structure).toBe(NOT_AVAILABLE);
    expect(report.input.parameters.generator).toBe("synthetic-generator");
  });

  it("keeps the units of every numeric field", () => {
    const report = buildStudyReport(convergence, options);
    expect(report.input.units.energy_per_atom_ev).toBe("eV/atom");
    expect(report.input.units.delta_mev_per_atom).toBe("meV/atom");
    expect(report.input.units.max_rss_kb).toBe("kB");
  });
});

describe("unresolved references and supplements", () => {
  it("lists the unresolved reference with its cited identifier and does not attribute it to a run", () => {
    const report = buildStudyReport(convergence, options);
    const notice = report.input.notices!.find((n) => n.title === "Referencias sin resolver")!;
    const text = notice.lines.join("\n");
    expect(text).toContain("orphan.json");
    expect(text).toContain("run-ghost");
    expect(text).toContain("No se atribuyen a ninguna otra ejecución");
    expect(text).toContain("no se identifican como E3-A ni E3-B");
    expect(text).toContain("No se concluye que los archivos sean corruptos");
    expect(report.brokenReferenceCount).toBe(1);
  });

  it("states the supplement as a supplement, with its recorded note", () => {
    const report = buildStudyReport(convergence, options);
    const notice = report.input.notices!.find((n) => n.title === "Evidencia suplementaria")!;
    expect(notice.lines.join("\n")).toContain("supplement.json");
    expect(notice.lines.join("\n")).toContain("added after the original manifest");
    expect(report.supplementCount).toBe(1);
  });

  it("declares the coverage counts the document records, and only those", () => {
    const report = buildStudyReport(convergence, options);
    const coverage = report.input.notices!.find((n) => n.title === "Manifiesto de cobertura declarada")!.lines.join(" ");
    expect(coverage).toContain("Suplemento externo añadido después: 1 artefacto(s).");
    expect(coverage).toContain("Cubierto por el manifiesto original: 2 artefacto(s).");
    expect(coverage).not.toContain("Sin comprobar");
  });

  it("says plainly that the SHA-256 values were not recomputed in this report", () => {
    const report = buildStudyReport(convergence, options);
    const integrity = report.input.notices!.find((n) => n.title === "Integridad")!.lines.join(" ");
    expect(integrity).toContain("no se recalcularon en este informe");
    expect(integrity).toContain("No demuestra exactitud científica ni reproducción independiente");
  });
});

describe("figure only from recorded data", () => {
  it("plots the recorded points of a series with at least two points, with their own n and energy per atom", () => {
    const report = buildStudyReport(convergence, { ...options, figureSeriesId: "mp-0.05" });
    expect(report.figure.available).toBe(true);
    const figure = report.input.series[0]!;
    expect(figure.points).toEqual([{ x: 12, y: -3.62 }, { x: 16, y: -3.66 }]);
    expect(figure.xLabel).toBe("n (points per axis)");
    expect(figure.yLabel).toBe("energy per atom (eV/atom)");
  });

  it("produces no figure when the series has fewer than two points, and says why", () => {
    const report = buildStudyReport(convergence, { ...options, figureSeriesId: "gamma-0.05" });
    expect(report.figure.available).toBe(false);
    expect(report.figure.reason).toContain("fewer than two recorded points");
    expect(report.input.series).toHaveLength(0);
  });

  it("produces no figure when no series was selected", () => {
    const report = buildStudyReport(convergence, { ...options, figureSeriesId: null });
    expect(report.figure.available).toBe(false);
    expect(report.input.series).toHaveLength(0);
  });
});

describe("campaigns and synthetic EOS", () => {
  it("reports campaign calculations with their own run identifiers", () => {
    const report = buildStudyReport(campaign, options);
    const calcs = report.input.tables.find((t) => t.name === "calculations")!;
    expect(calcs.rows[0]!.run_id).toBe("camp-1");
    expect(calcs.rows[0]!.energy_extrapolated_ev).toBe(-10.5);
  });

  it("labels the EOS demonstration as synthetic and never as a DFT result", () => {
    const report = buildStudyReport(eos, options);
    const synthetic = report.input.notices!.find((n) => n.title === "Datos sintéticos")!;
    expect(synthetic.lines[0]).toBe(SYNTHETIC_BANNER);
    expect(report.classification.find((c) => c.item.startsWith("Estudio"))!.classification).toBe("Dato sintético");
    expect(report.input.tables.find((t) => t.name === "eos-fits")!.rows[0]!.b0_gpa).toBe(77);
    expect(report.figure.available).toBe(false);
  });
});

describe("exported files carry the content, not only the names", () => {
  it("writes Markdown with the NOT_CONVERGED status and the unresolved-reference warning", () => {
    const report = buildStudyReport(convergence, { ...options, figureSeriesId: "mp-0.05" });
    const files = buildReportFiles(report.input);
    const markdown = new TextDecoder().decode(files.find((f) => f.name === "report.md")!.data);
    expect(markdown).toContain("NOT_CONVERGED");
    expect(markdown).toContain("## Referencias sin resolver");
    expect(markdown).toContain("run-ghost");
    expect(markdown).toContain("Informe científico: SYNTHETIC convergence fixture");
  });

  it("writes JSON with the schema, units and notices", () => {
    const report = buildStudyReport(convergence, options);
    const files = buildReportFiles(report.input);
    const json = JSON.parse(new TextDecoder().decode(files.find((f) => f.name === "report.json")!.data)) as Record<string, unknown>;
    expect(json.schema).toBe("averyn.scientific-report/1");
    expect((json.units as Record<string, string>).energy_per_atom_ev).toBe("eV/atom");
    expect((json.notices as Array<{ title: string }>).some((n) => n.title === "Referencias sin resolver")).toBe(true);
  });

  it("writes the CSV of the series table with its real rows", () => {
    const report = buildStudyReport(convergence, options);
    const files = buildReportFiles(report.input);
    const csv = new TextDecoder().decode(files.find((f) => f.name === "series.csv")!.data).trim().split("\n");
    expect(csv[0]).toContain("series_id,family,smearing_ev");
    expect(csv).toHaveLength(3);
  });

  it("writes an SVG file only when the figure was produced from recorded data", () => {
    const withFigure = buildReportFiles(buildStudyReport(convergence, { ...options, figureSeriesId: "mp-0.05" }).input);
    expect(withFigure.some((f) => f.name.endsWith(".svg"))).toBe(true);
    const withoutFigure = buildReportFiles(buildStudyReport(convergence, { ...options, figureSeriesId: null }).input);
    expect(withoutFigure.some((f) => f.name.endsWith(".svg"))).toBe(false);
  });
});
