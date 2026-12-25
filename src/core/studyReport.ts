// Adapter from a scientific study (contract averyn.gpaw-study/1) to the report model in scientificReport.ts. Pure functions: the
// study document and its backend integrity status are passed in; nothing is read from disk here.
//
// Rules:
//   - A study whose integrity the backend does not report as verified produces no report: ReportRefusedError.
//   - Every value comes from the document. A field the document does not contain is reported as "No disponible"
//     (not available), never filled in.
//   - No conclusion is written. A series status is copied as recorded (NOT_CONVERGED stays NOT_CONVERGED). A figure is made
//     only from recorded points of one series with at least two points.
//   - References that the document cites but cannot resolve are listed with their identifiers, never attributed to another
//     run, and never identified as a named supplement (E3-A or E3-B) unless the document says so.

import type { ConvergenceStudy, CampaignStudy, EosStudy, StudyDocument, StudyIntegrity, LabelOrigin } from "./gpawStudies";
import { artifactsFor, coverageOf, type CoverageCategory } from "./evidenceNavigation";
import { mayShowScientificDetail } from "./evidenceNavigation";
import type { ReportInput, ReportSeries } from "./scientificReport";

export class ReportRefusedError extends Error {}

export const NOT_AVAILABLE = "No disponible";
export const SYNTHETIC_BANNER = "SYNTHETIC DEMONSTRATION — NOT DFT RESULTS";

export type ReportSectionId = "runs" | "steps" | "figure";

export interface StudyReportOptions {
  readonly integrity: StudyIntegrity | undefined;
  readonly generatedUtc: string;
  readonly sections: readonly ReportSectionId[];
  /** Series used for the optional figure. Must be a series of this study with at least two recorded points. */
  readonly figureSeriesId?: string | null;
}

export interface ClassifiedItem {
  readonly item: string;
  readonly classification: "Resultado propio" | "Dato sintético" | "Referencia externa" | "Evidencia suplementaria" | "Información no verificada" | "No disponible";
}

export interface StudyReport {
  readonly input: ReportInput;
  readonly classification: readonly ClassifiedItem[];
  readonly figure: { readonly available: boolean; readonly reason: string | null; readonly seriesId: string | null };
  readonly brokenReferenceCount: number;
  readonly supplementCount: number;
}

const COVERAGE_LABEL: Record<CoverageCategory, string> = {
  original_manifest: "Cubierto por el manifiesto original",
  external_supplement: "Suplemento externo añadido después",
  unverified: "Sin comprobar",
  not_recorded: "Cobertura no registrada",
};

const SERIES_STATUS_LABEL: Record<string, string> = {
  converged_under_criteria: "CONVERGED_UNDER_CRITERIA",
  not_converged: "NOT_CONVERGED",
  insufficient_data: "INSUFFICIENT_DATA",
};

const ORIGIN_LABEL: Record<LabelOrigin, string> = {
  dft: "Resultado DFT registrado en el estudio",
  reproduced: "Reproducido (registrado en el estudio)",
  reused: "Reutilizado (coincidencia exacta registrada)",
  synthetic: "Dato sintético",
  published: "Referencia publicada (externa)",
  imported: "Importado (procedencia registrada en el estudio)",
};

const orNA = (value: unknown): string => (value === null || value === undefined ? NOT_AVAILABLE : String(value));

function numberOrNA(value: number | null | undefined): number | string {
  return typeof value === "number" && Number.isFinite(value) ? value : NOT_AVAILABLE;
}

function classificationOf(doc: StudyDocument): ClassifiedItem[] {
  const origin = doc.label_origin;
  const items: ClassifiedItem[] = [
    { item: `Estudio ${doc.id}`, classification: origin === "synthetic" ? "Dato sintético" : origin === "published" ? "Referencia externa" : "Resultado propio" },
  ];
  return items;
}

/** The provenance notice lines. Only facts from the document and the backend index; no interpretation. */
function provenanceNotices(doc: StudyDocument, integrity: StudyIntegrity | undefined): Array<{ title: string; lines: string[] }> {
  const notices: Array<{ title: string; lines: string[] }> = [];
  const artefacts = doc.kind === "eos-synthetic" ? { forRun: [], studyLevel: [], brokenReferences: [] } : artifactsFor(doc, null);
  const all = doc.kind === "eos-synthetic" ? [] : [...(doc.artifacts ?? []), ...(doc.diagnostics ?? [])];
  const counts = new Map<CoverageCategory, number>();
  for (const artefact of all) counts.set(coverageOf(artefact), (counts.get(coverageOf(artefact)) ?? 0) + 1);

  notices.push({
    title: "Integridad",
    lines: [
      `Integridad del estudio (índice del backend): ${integrity ?? NOT_AVAILABLE}.`,
      "Comprobación realizada para este informe: el documento del estudio se leyó desde el almacén de la aplicación; los SHA-256 de los artefactos se muestran tal como están registrados en el documento y no se recalcularon en este informe.",
      "La integridad criptográfica indica que los bytes coinciden con lo registrado. No demuestra exactitud científica ni reproducción independiente.",
    ],
  });

  notices.push({
    title: "Manifiesto de cobertura declarada",
    lines: all.length === 0
      ? ["El documento no registra artefactos."]
      : (["original_manifest", "external_supplement", "unverified", "not_recorded"] as CoverageCategory[])
          .filter((c) => counts.has(c))
          .map((c) => `${COVERAGE_LABEL[c]}: ${counts.get(c)} artefacto(s).`),
  });

  const supplements = all.filter((a) => coverageOf(a) === "external_supplement");
  if (supplements.length > 0) {
    notices.push({
      title: "Evidencia suplementaria",
      lines: supplements.map((a) => `${a.name} (ejecución citada: ${a.run_id ?? "ninguna"}). ${a.coverage_note ?? "Sin nota de cobertura en el documento."}`),
    });
  }

  if (artefacts.brokenReferences.length > 0) {
    notices.push({
      title: "Referencias sin resolver",
      lines: [
        "Estos artefactos citan una ejecución que no aparece en el documento examinado. No se atribuyen a ninguna otra ejecución, no se identifican como E3-A ni E3-B y el documento no se modifica.",
        "No se concluye que los archivos sean corruptos por este motivo: la ausencia de una referencia en el documento actual no prueba un fallo de integridad.",
        ...artefacts.brokenReferences.map((a) => `Artefacto ${a.name} cita la ejecución ${a.run_id ?? "—"}; cobertura: ${COVERAGE_LABEL[coverageOf(a)]}.`),
      ],
    });
  }
  return notices;
}

export function buildStudyReport(doc: StudyDocument, options: StudyReportOptions): StudyReport {
  if (!mayShowScientificDetail(options.integrity)) {
    throw new ReportRefusedError("The study integrity is not verified by the backend. No scientific report is produced from it.");
  }
  const sections = new Set(options.sections);
  const parameters: Record<string, string | number | boolean | null> = {
    study_id: doc.id,
    study_kind: doc.kind,
    label_origin: ORIGIN_LABEL[doc.label_origin],
    generator: orNA(doc.provenance?.generator),
    engine: NOT_AVAILABLE,
    engine_version: NOT_AVAILABLE,
    structure: NOT_AVAILABLE,
    functional: NOT_AVAILABLE,
  };
  const tables: ReportInput["tables"][number][] = [];
  const series: ReportSeries[] = [];
  let figureAvailable = false;
  let figureReason: string | null = null;
  let figureSeriesId: string | null = null;

  if (doc.kind === "convergence") {
    const convergence = doc as ConvergenceStudy;
    parameters.material = orNA(convergence.material);
    parameters.comparability = orNA(convergence.comparability);
    parameters.series_count = convergence.series.length;
    tables.push({
      name: "series",
      columns: ["series_id", "family", "smearing_ev", "cutoff_ev", "status", "sign_changes", "max_abs_step_mev_per_atom", "criterion_step_mev_per_atom", "criterion_window", "criterion_min_points"],
      rows: convergence.series.map((s) => ({
        series_id: s.series_id,
        family: s.family,
        smearing_ev: s.smearing_ev,
        cutoff_ev: s.cutoff_ev,
        status: SERIES_STATUS_LABEL[s.status] ?? s.status,
        sign_changes: s.sign_changes,
        max_abs_step_mev_per_atom: numberOrNA(s.max_abs_step_mev_per_atom),
        criterion_step_mev_per_atom: s.criterion?.step_mev_per_atom ?? NOT_AVAILABLE,
        criterion_window: s.criterion?.window ?? NOT_AVAILABLE,
        criterion_min_points: s.criterion?.min_points ?? NOT_AVAILABLE,
      })),
    });
    if (sections.has("runs")) {
      const rows = convergence.series.flatMap((s) =>
        s.points.map((p) => ({
          series_id: s.series_id,
          run_id: p.run_id,
          n: p.n,
          energy_ev: p.energy_ev,
          energy_per_atom_ev: p.energy_per_atom_ev,
          irreducible: numberOrNA(p.irreducible),
          scf_converged: p.scf_converged === null ? NOT_AVAILABLE : p.scf_converged,
          iterations: numberOrNA(p.iterations),
          wall_seconds: numberOrNA(p.wall_seconds),
          max_rss_kb: numberOrNA(p.max_rss_kb),
          origin: ORIGIN_LABEL[p.origin] ?? p.origin,
          integrity_recorded: p.integrity_recorded ?? NOT_AVAILABLE,
        })),
      );
      if (rows.length > 0) tables.push({ name: "runs", columns: Object.keys(rows[0]!), rows });
    }
    if (sections.has("steps")) {
      const rows = convergence.series.flatMap((s) => s.steps.map((st) => ({ series_id: s.series_id, from_n: st.from_n, to_n: st.to_n, delta_mev_per_atom: st.delta_mev_per_atom, adjacent: st.adjacent })));
      if (rows.length > 0) tables.push({ name: "steps", columns: ["series_id", "from_n", "to_n", "delta_mev_per_atom", "adjacent"], rows });
    }
    const target = convergence.series.find((s) => s.series_id === options.figureSeriesId) ?? null;
    if (sections.has("figure")) {
      if (!target) {
        figureReason = "No series was selected for the figure.";
      } else if (target.points.length < 2) {
        figureReason = "The selected series has fewer than two recorded points; a line cannot be drawn without inventing data.";
      } else {
        figureAvailable = true;
        figureSeriesId = target.series_id;
        series.push({
          name: `${target.series_id} energy per atom vs n`,
          xLabel: "n (points per axis)",
          yLabel: "energy per atom (eV/atom)",
          points: target.points.map((p) => ({ x: p.n, y: p.energy_per_atom_ev })),
        });
      }
    }
  } else if (doc.kind === "campaign") {
    const campaign = doc as CampaignStudy;
    parameters.material = orNA(campaign.material);
    parameters.independent_variable = orNA(campaign.independent_variable);
    parameters.campaign_state = orNA(campaign.state);
    tables.push({
      name: "calculations",
      columns: ["index", "family", "n", "state", "run_id", "energy_extrapolated_ev", "scf_converged", "irreducible", "wall_seconds", "max_rss_kb", "integrity"],
      rows: campaign.calculations.map((c) => ({
        index: c.index,
        family: c.family,
        n: c.n,
        state: c.state,
        run_id: c.run_id ?? NOT_AVAILABLE,
        energy_extrapolated_ev: numberOrNA(c.energy_extrapolated_ev),
        scf_converged: c.scf_converged === null ? NOT_AVAILABLE : c.scf_converged,
        irreducible: numberOrNA(c.irreducible),
        wall_seconds: numberOrNA(c.wall_seconds),
        max_rss_kb: numberOrNA(c.max_rss_kb),
        integrity: c.integrity,
      })),
    });
    if (sections.has("figure")) figureReason = "A campaign study has no energy series for a figure in this adapter.";
  } else {
    const eos = doc as EosStudy;
    parameters.warning = eos.warning;
    tables.push({
      name: "eos-fits",
      columns: ["model", "v0_ang3_per_atom", "e0_ev_per_atom", "a0_ang", "b0_gpa", "b1", "rms_mev_per_atom", "max_abs_mev_per_atom"],
      rows: eos.fits.map((f) => ({
        model: f.model,
        v0_ang3_per_atom: f.v0_ang3_per_atom,
        e0_ev_per_atom: f.e0_ev_per_atom,
        a0_ang: f.a0_ang,
        b0_gpa: f.b0_gpa,
        b1: f.b1,
        rms_mev_per_atom: f.rms_mev_per_atom,
        max_abs_mev_per_atom: f.max_abs_mev_per_atom,
      })),
    });
    figureReason = "The EOS demonstration is reported as a table only; no figure is produced from it in this adapter.";
  }

  const units: Record<string, string> = { energy_ev: "eV", energy_per_atom_ev: "eV/atom", energy_extrapolated_ev: "eV", smearing_ev: "eV", cutoff_ev: "eV", delta_mev_per_atom: "meV/atom", wall_seconds: "s", max_rss_kb: "kB", a0_ang: "Å", v0_ang3_per_atom: "Å³/atom", b0_gpa: "GPa", rms_mev_per_atom: "meV/atom" };
  const notices = provenanceNotices(doc, options.integrity);
  if (doc.kind === "eos-synthetic") {
    notices.unshift({ title: "Datos sintéticos", lines: [SYNTHETIC_BANNER, "No es una EOS DFT del aluminio ni una validación física."] });
  }
  if (doc.kind === "convergence") {
    const notConverged = (doc as ConvergenceStudy).series.filter((s) => s.status === "not_converged");
    notices.push({
      title: "Estado científico",
      lines: [
        ...notConverged.map((s) => `Serie ${s.series_id}: NOT_CONVERGED según los criterios registrados en el estudio. El informe no declara convergencia para esta serie.`),
        "Ninguna propiedad se declara convergida salvo que el estudio lo demuestre bajo sus criterios registrados.",
      ],
    });
  }
  notices.push({
    title: "Limitaciones",
    lines: [
      "El informe resume el contenido de un único estudio verificado. No compara con otros estudios ni incorpora referencias que el documento no cite.",
      `Motor y versión: ${NOT_AVAILABLE} en el documento; no se han inferido.`,
      `Estructura: ${NOT_AVAILABLE} en el documento; no se ha inferido.`,
    ],
  });

  return {
    input: {
      title: `Informe científico: ${doc.title}`,
      studyId: doc.id,
      generatedUtc: options.generatedUtc,
      parameters,
      units,
      tables: tables.filter((t) => t.rows.length > 0),
      series,
      provenance: [{ source: doc.id, study_kind: doc.kind, generator: orNA(doc.provenance?.generator), exported_utc: orNA(doc.provenance?.exported_utc) }],
      notices,
    },
    classification: [...classificationOf(doc), ...(doc.kind === "eos-synthetic" ? [] : [{ item: "Artefactos suplementarios", classification: "Evidencia suplementaria" as const }])],
    figure: { available: figureAvailable, reason: figureReason, seriesId: figureSeriesId },
    brokenReferenceCount: doc.kind === "eos-synthetic" ? 0 : artifactsFor(doc, null).brokenReferences.length,
    supplementCount: doc.kind === "eos-synthetic" ? 0 : [...(doc.artifacts ?? []), ...(doc.diagnostics ?? [])].filter((a) => coverageOf(a) === "external_supplement").length,
  };
}
