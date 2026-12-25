import { useEffect, useMemo, useState } from "react";
import { localizeEngineError } from "../core/engineMessages";
import {
  ORIGIN_TEXT,
  INTEGRITY_TEXT,
  listGpawStudies,
  loadGpawStudy,
  missingSizes,
  stepsAgree,
  type CampaignStudy,
  type ConvergenceStudy,
  type ConvergenceSeriesRecord,
  type EosStudy,
  type StudyDocument,
  type StudyIndexEntry,
  type StudyList,
} from "../core/gpawStudies";
import { formatMevPerAtom } from "../core/formatEnergy";
import { importGpawStudy, isStudyId, loadGpawArtifact, type LoadedArtifact, type ArtifactRecord } from "../core/gpawStudies";
import { DiagnosticViewer, FigureViewer, ReportViewer, RunDetail } from "./ScientificArtifacts";
import { buildManifest, csvOf, exportPackage, sha256Hex, utf8, type ExportFile, type ExportManifestEntry } from "../core/studyExport";
import { EOS_MODELS, runEosFit, type EosFitResult, type EosModel } from "../core/eosFit";

type Language = "es" | "en";
type Props = { language: Language; desktop: boolean; kinds?: ReadonlyArray<StudyIndexEntry["kind"]> };

const SYNTHETIC_BANNER = "SYNTHETIC DEMONSTRATION — NOT DFT RESULTS";

const TEXT = {
  es: {
    title: "Estudios científicos",
    lead: "Campañas, series de convergencia y ecuaciones de estado exportadas desde los datos de evidencia. Cada valor muestra su origen y el estado de integridad del archivo.",
    load: "Leer estudios",
    importStudy: "Importar estudio…",
    imported: (id: string) => `Estudio importado: ${id}. Su archivo se ha copiado y verificado.`,
    alreadyImported: (id: string) => `El estudio ${id} ya estaba importado con el mismo contenido. No se ha duplicado.`,
    importCancelled: "Importación cancelada. No se ha cambiado nada.",
    empty: "Todavía no hay estudios exportados en esta instalación.",
    unavailable: "No hay carpeta de estudios. Ejecute la exportación desde la herramienta de validación.",
    select: "Estudio",
    state: "Estado",
    budget: "Presupuesto de cálculos nuevos",
    usedOf: (used: number, max: number) => `${used} de ${max} usados`,
    calculations: "Cálculos",
    constants: "Parámetros constantes",
    provenance: "Procedencia",
    exportCsv: "Exportar CSV",
    exportJson: "Exportar JSON",
    exportSvg: "Exportar SVG",
    family: "Política",
    n: "N",
    energy: "E extrapolada T=0, eV",
    fermi: "E_F, eV",
    irreducible: "Puntos irreducibles",
    scf: "SCF",
    origin: "Origen",
    integrity: "Integridad",
    runId: "Ejecución",
    notShown: "No se muestra: el archivo no coincide con su hash registrado.",
    notConverged: "NOT_CONVERGED",
    converged: "CONVERGED_UNDER_CRITERIA",
    insufficient: "DATOS INSUFICIENTES",
    criterion: "Criterio",
    criterionText: (step: number, window: number) => `Dos pasos consecutivos dentro de ${step} meV/átomo (ventana ${window}). Objetivo provisional, no garantía de exactitud.`,
    signChanges: "Cambios de signo",
    maxStep: "Mayor paso, meV/átomo",
    missing: "Tamaños de malla ausentes entre el mínimo y el máximo (no se interpolan)",
    stepsOk: "Pasos recalculados desde las energías: coinciden",
    stepsBad: "Los pasos del archivo no coinciden con las energías: serie no fiable",
    outliers: "Valores atípicos (conservados y marcados)",
    seriesTitle: "Series",
    smearing: "Suavizado",
    cutoff: "Corte",
    symmetry: "Simetría",
    gammaMinusMp: "Diferencia Γ-6 − Γ-8",
    eosTitle: "Ecuación de estado",
    eosHeading: "Ecuaciones de estado",
    eosLead: "Ecuaciones de estado exportadas desde los datos de evidencia. Cada ajuste se calcula de nuevo con el motor; ningún ajuste guardado se presenta como resultado. Cada valor muestra su origen y el estado de integridad del archivo.",
    recalculating: "Recalculando el ajuste con el motor Python/ASE…",
    recalculated: "Ajuste calculado ahora por el motor (no es un resultado guardado)",
    engineLabel: "motor",
    b1NotDefensible: "no identificable de forma defendible",
    comparison: "Comparación de modelos (calculados en la misma operación)",
    notDesktop: "El ajuste EOS solo se calcula en la aplicación de escritorio, con el motor Python/ASE configurado. No se muestra ningún ajuste guardado.",
    model: "Modelo de ajuste",
    v0: "V₀, Å³/átomo",
    e0: "E₀, eV/átomo",
    a0: "a₀, Å",
    b0: "B₀, GPa",
    b1: "B₁ (adimensional)",
    rms: "Residuo RMS, meV/átomo",
    maxAbs: "Residuo máximo, meV/átomo",
    inside: "Mínimo dentro del intervalo",
    verdict: "Veredicto",
    truth: "Valores de partida conocidos (datos sintéticos)",
    reference: "Referencia publicada (no es resultado de Lattice)",
    referenceNote: "Valores de DeltaCodesDFT WIEN2k (PBE, todo-electrones). No se han usado para ajustar ni para calcular discrepancias.",
    volume: "Volumen, Å³/átomo",
    energyEv: "Energía, eV/átomo",
    residualHeader: "Residuos (meV/átomo)",
    plotLabel: "Energía frente al parámetro variado",
    notCalc: "No se ha calculado con GPAW",
    extrapolation: "Advertencia: el mínimo cae fuera del intervalo de volúmenes; no se usa como resultado.",
  },
  en: {
    title: "Scientific studies",
    lead: "Campaigns, convergence series and equations of state exported from the evidence data. Every value shows its origin and the integrity status of its file.",
    load: "Read studies",
    importStudy: "Import study…",
    imported: (id: string) => `Study imported: ${id}. Its file was copied and verified.`,
    alreadyImported: (id: string) => `Study ${id} was already imported with the same content. Nothing was duplicated.`,
    importCancelled: "Import cancelled. Nothing was changed.",
    empty: "No study has been exported to this installation yet.",
    unavailable: "There is no study folder. Run the export from the validation tool.",
    select: "Study",
    state: "State",
    budget: "New calculation budget",
    usedOf: (used: number, max: number) => `${used} of ${max} used`,
    calculations: "Calculations",
    constants: "Constant parameters",
    provenance: "Provenance",
    exportCsv: "Export CSV",
    exportJson: "Export JSON",
    exportSvg: "Export SVG",
    family: "Policy",
    n: "N",
    energy: "E extrapolated T=0, eV",
    fermi: "E_F, eV",
    irreducible: "Irreducible points",
    scf: "SCF",
    origin: "Origin",
    integrity: "Integrity",
    runId: "Run",
    notShown: "Not shown: the file does not match its recorded hash.",
    notConverged: "NOT_CONVERGED",
    converged: "CONVERGED_UNDER_CRITERIA",
    insufficient: "INSUFFICIENT DATA",
    criterion: "Criterion",
    criterionText: (step: number, window: number) => `Two consecutive steps within ${step} meV/atom (window ${window}). Working target, not an accuracy guarantee.`,
    signChanges: "Sign changes",
    maxStep: "Largest step, meV/atom",
    missing: "Mesh sizes absent between the minimum and maximum (not interpolated)",
    stepsOk: "Steps recomputed from the energies: they agree",
    stepsBad: "The file's steps do not match the energies: series not trusted",
    outliers: "Outliers (kept and flagged)",
    seriesTitle: "Series",
    smearing: "Smearing",
    cutoff: "Cutoff",
    symmetry: "Symmetry",
    gammaMinusMp: "Difference Γ-6 − Γ-8",
    eosTitle: "Equation of state",
    eosHeading: "Equations of state",
    eosLead: "Equations of state exported from the evidence data. Each fit is calculated again by the engine; no stored fit is shown as a result. Every value shows its origin and the integrity status of its file.",
    recalculating: "Recalculating the fit with the Python/ASE engine…",
    recalculated: "Fit calculated now by the engine (not a stored result)",
    engineLabel: "engine",
    b1NotDefensible: "not identifiable in a defensible way",
    comparison: "Model comparison (calculated in the same operation)",
    notDesktop: "The EOS fit is only calculated in the desktop application, with the Python/ASE engine configured. No stored fit is shown.",
    model: "Fit model",
    v0: "V₀, Å³/atom",
    e0: "E₀, eV/atom",
    a0: "a₀, Å",
    b0: "B₀, GPa",
    b1: "B₁ (dimensionless)",
    rms: "RMS residual, meV/atom",
    maxAbs: "Maximum residual, meV/atom",
    inside: "Minimum inside the interval",
    verdict: "Verdict",
    truth: "Known starting values (synthetic data)",
    reference: "Published reference (not a Lattice result)",
    referenceNote: "DeltaCodesDFT WIEN2k values (PBE, all-electron). Not used to fit or to compute discrepancies.",
    volume: "Volume, Å³/atom",
    energyEv: "Energy, eV/atom",
    residualHeader: "Residuals (meV/atom)",
    plotLabel: "Energy against the varied parameter",
    notCalc: "Not calculated with GPAW",
    extrapolation: "Warning: the minimum lies outside the volume interval; it is not used as a result.",
  },
} as const;

const FAMILY_TEXT: Record<string, { es: string; en: string }> = {
  gamma: { es: "Γ-centrada", en: "Γ-centred" },
  "monkhorst-pack": { es: "Monkhorst–Pack", en: "Monkhorst–Pack" },
};

const STATUS_TEXT = (t: { converged: string; notConverged: string; insufficient: string }) => ({
  converged_under_criteria: t.converged,
  not_converged: t.notConverged,
  insufficient_data: t.insufficient,
});

function downloadText(name: string, content: string, type: string) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function toCsv(rows: Array<Record<string, unknown>>): string {
  if (rows.length === 0) return "";
  const headers = Object.keys(rows[0] ?? {});
  return [headers.join(","), ...rows.map((row) => headers.map((h) => csvCell(row[h])).join(","))].join("\n") + "\n";
}

function OriginBadge({ origin, language }: { origin: StudyIndexEntry["label_origin"]; language: Language }) {
  return <span className={`study-origin study-origin-${origin}`}>{ORIGIN_TEXT[origin][language]}</span>;
}

function IntegrityBadge({ status, language }: { status: StudyIndexEntry["integrity"]; language: Language }) {
  return <span className={`study-integrity study-integrity-${status}`}>{INTEGRITY_TEXT[status][language]}</span>;
}

function CampaignDetail({ study, language }: { study: CampaignStudy; language: Language }) {
  const t = TEXT[language];
  const rows = study.calculations.map((calc) => ({
    [t.family]: FAMILY_TEXT[calc.family]?.[language] ?? calc.family,
    [t.n]: calc.n,
    [t.energy]: calc.energy_extrapolated_ev,
    [t.fermi]: calc.fermi_ev,
    [t.irreducible]: calc.irreducible,
    [t.scf]: calc.scf_converged,
    [t.origin]: ORIGIN_TEXT[calc.origin][language],
    [t.integrity]: INTEGRITY_TEXT[calc.integrity][language],
    [t.runId]: calc.run_id ?? "",
  }));
  return (
    <div className="study-detail" data-testid="study-campaign">
      <p><strong>{t.state}: </strong><code>{study.state}</code> · {study.state_reason}</p>
      <p><strong>{t.budget}: </strong>{t.usedOf(study.budget.new_runs_used, study.budget.max_new_runs)}. {study.budget.note}</p>
      <h5>{t.constants}</h5>
      <table className="engine-gpaw-results" aria-label={t.constants}>
        <tbody>
          {Object.entries(study.constants).map(([key, value]) => (
            <tr key={key}><th scope="row">{key}</th><td>{String(value)}</td></tr>
          ))}
        </tbody>
      </table>
      <h5>{t.calculations}</h5>
      <div className="engine-gpaw-results-wrap">
        <table className="engine-gpaw-results" aria-label={t.calculations}>
          <thead><tr>{Object.keys(rows[0] ?? {}).map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={index}>
                {Object.entries(row).map(([key, value]) => (
                  <td key={key} className={typeof value === "number" ? "value-cell" : undefined}>
                    {typeof value === "number" ? (key === t.energy || key === t.fermi ? value.toFixed(9) : String(value)) : String(value ?? "—")}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h5>{t.provenance}</h5>
      <ul className="engine-preflight">
        {study.provenance.sources.map((source) => (
          <li key={source.file}><code>{source.file}</code> · SHA-256 <code>{source.sha256.slice(0, 16)}…</code> · {source.bytes} B</li>
        ))}
      </ul>
      <button className="button button-secondary" type="button"
        onClick={() => downloadText(`${study.id}.csv`, toCsv(rows), "text/csv")}>{t.exportCsv}</button>
      <button className="button button-secondary" type="button"
        onClick={() => downloadText(`${study.id}.json`, JSON.stringify(study, null, 2), "application/json")}>{t.exportJson}</button>
    </div>
  );
}

function SeriesPlot({ series, language, svgId }: { series: ConvergenceSeriesRecord; language: Language; svgId: string }) {
  const t = TEXT[language];
  const width = 520;
  const height = 220;
  const pad = { left: 80, right: 16, top: 14, bottom: 34 };
  const points = [...series.points].sort((a, b) => a.n - b.n);
  if (points.length === 0) return null;
  const energies = points.map((p) => p.energy_per_atom_ev);
  const yMin = Math.min(...energies);
  const yMax = Math.max(...energies);
  const ySpan = yMax - yMin || 1e-6;
  const xMin = points[0]?.n ?? 0;
  const xMax = points[points.length - 1]?.n ?? 1;
  const xSpan = xMax - xMin || 1;
  const x = (n: number) => pad.left + ((n - xMin) / xSpan) * (width - pad.left - pad.right);
  const y = (e: number) => pad.top + (1 - (e - yMin) / ySpan) * (height - pad.top - pad.bottom);
  // Consecutive mesh sizes are joined with a solid line. Where intermediate sizes are missing the line is dashed and the
  // missing sizes are listed in the view: they are never presented as a uniform series.
  const solid: string[] = [];
  const dashed: string[] = [];
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    if (!a || !b) continue;
    const segment = `M${x(a.n)},${y(a.energy_per_atom_ev)} L${x(b.n)},${y(b.energy_per_atom_ev)}`;
    if (b.n - a.n === 1) solid.push(segment);
    else dashed.push(segment);
  }
  const label = `${FAMILY_TEXT[series.family]?.[language] ?? series.family} · ${series.smearing_ev} eV`;
  return (
    <svg id={svgId} viewBox={`0 0 ${width} ${height}`} width="100%" role="img" aria-label={`${label}; ${t.plotLabel}`}>
      <line x1={pad.left} x2={pad.left} y1={pad.top} y2={height - pad.bottom} stroke="#8aa1a6" />
      <line x1={pad.left} x2={width - pad.right} y1={height - pad.bottom} y2={height - pad.bottom} stroke="#8aa1a6" />
      <text x={pad.left - 6} y={pad.top + 8} fontSize="10" textAnchor="end">{yMax.toFixed(6)}</text>
      <text x={pad.left - 6} y={height - pad.bottom} fontSize="10" textAnchor="end">{yMin.toFixed(6)}</text>
      <text x={width / 2} y={height - 4} fontSize="10" textAnchor="middle">N (N×N×N) · eV/atom</text>
      {solid.map((d, i) => <path key={`s${i}`} d={d} fill="none" stroke="#2f6f9f" strokeWidth="1.5" />)}
      {dashed.map((d, i) => <path key={`d${i}`} d={d} fill="none" stroke="#2f6f9f" strokeWidth="1.2" strokeDasharray="4 3" />)}
      {points.map((p) => (
        <circle key={p.n} cx={x(p.n)} cy={y(p.energy_per_atom_ev)} r="4" fill={p.origin === "reproduced" ? "#fff" : "#2f6f9f"} stroke="#2f6f9f">
          <title>{`N=${p.n}: ${p.energy_per_atom_ev.toFixed(9)} eV/atom`}</title>
        </circle>
      ))}
      {points.map((p) => <text key={`t${p.n}`} x={x(p.n)} y={height - 18} fontSize="9" textAnchor="middle">{p.n}</text>)}
    </svg>
  );
}

function ConvergenceDetail({ study, language }: { study: ConvergenceStudy; language: Language }) {
  const [openRun, setOpenRun] = useState<string | null>(null);
  const [pendingFamily] = useState(() => readSelection().family);
  const t = TEXT[language];
  const [family, setFamilyState] = useState<"gamma" | "monkhorst-pack">(pendingFamily);
  const setFamily = (next: "gamma" | "monkhorst-pack") => {
    setFamilyState(next);
    writeSelection(readSelection().studyId, next);
  };
  const series = study.series.filter((s) => s.family === family);
  const gap = study.gamma_6_minus_8 ?? {};
  const openedPoint = openRun === null ? null : study.series.flatMap((item) => item.points.map((point) => ({ item, point })))
    .find((entry) => entry.point.run_id === openRun) ?? null;
  const diagnosticFor = (runId: string) => (study.diagnostics ?? []).some((record) => record.run_id === runId);
  const [exportMessage, setExportMessage] = useState<string | null>(null);
  const exportStudy = async () => {
    setExportMessage(null);
    try {
      const files: ExportFile[] = [];
      for (const item of study.series) {
        const rows = item.points.map((point) => ({
          n: point.n, energy_ev: point.energy_ev, energy_per_atom_ev: point.energy_per_atom_ev, energy_free_ev: point.energy_free_ev,
          fermi_ev: point.fermi_ev, irreducible: point.irreducible, scf_converged: point.scf_converged, run_id: point.run_id,
          origin: point.origin, reproduction_of: point.reproduction_of,
        }));
        const stem = item.series_id.replace(/[|.]/g, "-");
        files.push({ name: `${stem}.csv`, data: utf8(csvOf(Object.keys(rows[0] ?? { n: 0 }), rows)), type: "text/csv", schema: null });
        const svg = document.getElementById(`plot-${item.series_id.replace(/[^a-z0-9]/gi, "-")}`);
        if (svg) {
          const text = new XMLSerializer().serializeToString(svg);
          files.push({ name: `${stem}.svg`, data: utf8(text.includes("xmlns=") ? text : text.replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"')), type: "image/svg+xml", schema: null });
        }
      }
      for (const record of study.artifacts ?? []) {
        if (record.kind === "report") {
          const loaded = await loadGpawArtifact(study.id, record.name);
          files.push({ name: record.name, data: loaded.data, type: loaded.mime, schema: null });
        }
      }
      files.push({ name: "study.json", data: utf8(JSON.stringify(study, null, 2)), type: "application/json", schema: "averyn.gpaw-study/1" });
      const entries: ExportManifestEntry[] = [];
      for (const file of files) entries.push({ name: file.name, type: file.type, schema: file.schema ?? null, bytes: file.data.length, sha256: await sha256Hex(file.data) });
      const manifest = buildManifest({
        studyId: study.id, title: study.title, exportedUtc: new Date().toISOString(), files: entries,
        parameters: { ...Object.fromEntries(study.series.flatMap((s) => [[`smearing_ev`, s.smearing_ev], [`cutoff_ev`, s.cutoff_ev]])) },
        units: { energy_per_atom: "eV/atom", step: "meV/atom", fermi: "eV", mesh: "points per axis" },
        provenance: study.provenance.sources.map((source) => ({ ...source })),
        validation: Object.fromEntries(study.series.map((item) => [item.series_id, item.status])),
      });
      files.push({ name: "manifest.json", data: utf8(manifest), type: "application/json", schema: "averyn.export-manifest/1" });
      const result = await exportPackage(files);
      setExportMessage(result.status === "saved" ? (language === "es" ? `Paquete guardado con ${result.files.length} archivos y manifiesto SHA-256.` : `Package saved with ${result.files.length} files and a SHA-256 manifest.`) : (language === "es" ? "Exportación cancelada." : "Export cancelled."));
    } catch (caught) {
      setExportMessage(caught instanceof Error ? caught.message : String(caught));
    }
  };
  return (
    <div className="study-detail" data-testid="study-convergence">
      <button className="button button-secondary" type="button" onClick={exportStudy}>{language === "es" ? "Exportar paquete del estudio" : "Export study package"}</button>
      {exportMessage && <p className="muted-line" role="status">{exportMessage}</p>}
      {openedPoint && (
        <div>
          <p className="study-breadcrumb"><span>{study.title}</span> › <span>{FAMILY_TEXT[openedPoint.item.family]?.[language]} · {openedPoint.item.smearing_ev} eV</span> › <strong>N={openedPoint.point.n}</strong></p>
          <button className="button button-secondary" type="button" onClick={() => setOpenRun(null)}>{language === "es" ? "Volver a la serie" : "Back to the series"}</button>
          <RunDetail language={language} run={{
            run_id: openedPoint.point.run_id,
            origin: ORIGIN_TEXT[openedPoint.point.origin][language],
            reproduction_of: openedPoint.point.reproduction_of,
            family: FAMILY_TEXT[openedPoint.item.family]?.[language],
            N: openedPoint.point.n,
            irreducible_points: openedPoint.point.irreducible,
            smearing_ev: openedPoint.item.smearing_ev,
            cutoff_ev: openedPoint.item.cutoff_ev,
            symmetry_policy: openedPoint.item.symmetry_policy,
            energy_extrapolated_t0_ev: openedPoint.point.energy_ev,
            energy_free_ev: openedPoint.point.energy_free_ev,
            fermi_level_ev: openedPoint.point.fermi_ev,
            scf_converged: openedPoint.point.scf_converged,
            scf_iterations: openedPoint.point.iterations,
            wall_seconds: openedPoint.point.wall_seconds,
            max_rss_kb: openedPoint.point.max_rss_kb,
            integrity_recorded: openedPoint.point.integrity_recorded,
            electronic_diagnostic: diagnosticFor(openedPoint.point.run_id) ? (language === "es" ? "disponible" : "available") : (language === "es" ? "no guardado" : "not recorded"),
          }} />
        </div>
      )}
      <div className="engine-gpaw-field">
        <label htmlFor="study-family">{t.family}</label>
        <select id="study-family" value={family} onChange={(e) => setFamily(e.currentTarget.value as "gamma" | "monkhorst-pack")}>
          <option value="gamma">{FAMILY_TEXT.gamma?.[language]}</option>
          <option value="monkhorst-pack">{FAMILY_TEXT["monkhorst-pack"]?.[language]}</option>
        </select>
      </div>
      {Object.keys(gap).length > 0 && (
        <p className="muted-line">{t.gammaMinusMp}: {Object.entries(gap).map(([key, value]) => `${key.split("|")[1]} ${value.text} meV/atom`).join(" · ")}</p>
      )}
      {series.map((item) => {
        const agree = stepsAgree(item);
        const absent = missingSizes(item.points);
        const label = `${FAMILY_TEXT[item.family]?.[language]} · ${item.smearing_ev} eV · ${item.cutoff_ev} eV · ${item.symmetry_policy}`;
        const rows = [...item.points].sort((a, b) => a.n - b.n);
        return (
          <section key={item.series_id} className="engine-convergence-group" aria-label={label} data-series-id={item.series_id}>
            <h5>{t.seriesTitle}: {label}</h5>
            <p><strong>{t.criterion}: </strong>{t.criterionText(item.criterion.step_mev_per_atom, item.criterion.window)}</p>
            <p className="study-status" data-testid="series-status">
              <strong>{STATUS_TEXT(t)[item.status]}</strong> · {item.reasons.join("; ")}
            </p>
            <p>{t.signChanges}: {item.sign_changes} · {t.maxStep}: {item.max_abs_step_mev_per_atom === null ? "—" : item.max_abs_step_mev_per_atom.toFixed(3)}</p>
            {absent.length > 0 && <p className="muted-line">{t.missing}: {absent.join(", ")}</p>}
            <p className={agree ? "muted-line" : "engine-error"}>{agree ? t.stepsOk : t.stepsBad}</p>
            {item.outliers_kept_and_flagged.length > 0 && <p className="muted-line">{t.outliers}: {item.outliers_kept_and_flagged.join(", ")}</p>}
            <SeriesPlot series={item} language={language} svgId={`plot-${item.series_id.replace(/[^a-z0-9]/gi, "-")}`} />
            <div className="engine-gpaw-results-wrap">
              <table className="engine-gpaw-results" aria-label={label}>
                <thead>
                  <tr>
                    <th scope="col">{t.n}</th>
                    <th scope="col">{t.energy}</th>
                    <th scope="col">{t.fermi}</th>
                    <th scope="col">{t.irreducible}</th>
                    <th scope="col">{t.scf}</th>
                    <th scope="col">{t.origin}</th>
                    <th scope="col">{t.runId}</th>
                    <th scope="col">{language === "es" ? "Detalle" : "Detail"}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((p) => (
                    <tr key={p.run_id}>
                      <td>{p.n}</td>
                      <td className="value-cell">{p.energy_ev.toFixed(9)}</td>
                      <td className="value-cell">{p.fermi_ev === null ? "—" : p.fermi_ev.toFixed(6)}</td>
                      <td>{p.irreducible ?? "—"}</td>
                      <td>{p.scf_converged === true ? "yes" : p.scf_converged === false ? "no" : "—"}</td>
                      <td>{ORIGIN_TEXT[p.origin][language]}</td>
                      <td><code>{p.run_id}</code></td>
                      <td><button className="button button-secondary" type="button" onClick={() => setOpenRun(p.run_id)}>{language === "es" ? "Abrir" : "Open"}</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <button className="button button-secondary" type="button"
              onClick={() => downloadText(`${study.id}-${item.series_id.replace(/[|.]/g, "-")}.csv`,
                toCsv(rows.map((p) => ({ n: p.n, energy_ev: p.energy_ev, energy_per_atom_ev: p.energy_per_atom_ev, run_id: p.run_id, origin: p.origin }))), "text/csv")}>
              {t.exportCsv}
            </button>
            <button className="button button-secondary" type="button" onClick={() => {
              const svg = document.getElementById(`plot-${item.series_id.replace(/[^a-z0-9]/gi, "-")}`);
              if (!svg) return;
              const text = new XMLSerializer().serializeToString(svg);
              downloadText(`${study.id}-${item.series_id.replace(/[|.]/g, "-")}.svg`, text.includes("xmlns=") ? text : text.replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"'), "image/svg+xml");
            }}>{language === "es" ? "Exportar SVG" : "Export SVG"}</button>
          </section>
        );
      })}
    </div>
  );
}

function EosFitPlot({ result, observedVolumes, observedEnergies, language }: { result: EosFitResult; observedVolumes: number[]; observedEnergies: number[]; language: Language }) {
  const t = TEXT[language];
  const width = 520;
  const height = 240;
  const pad = { left: 80, right: 16, top: 14, bottom: 34 };
  const curveV = result.fit.curve.volume_ang3_per_atom;
  const curveE = result.fit.curve.energy_ev_per_atom;
  const allE = [...curveE, ...observedEnergies];
  const yMin = Math.min(...allE);
  const yMax = Math.max(...allE);
  const ySpan = yMax - yMin || 1e-6;
  const xMin = Math.min(...curveV, ...observedVolumes);
  const xMax = Math.max(...curveV, ...observedVolumes);
  const xSpan = xMax - xMin || 1;
  const x = (v: number) => pad.left + ((v - xMin) / xSpan) * (width - pad.left - pad.right);
  const y = (e: number) => pad.top + (1 - (e - yMin) / ySpan) * (height - pad.top - pad.bottom);
  const curvePoints = curveV.map((v, i) => `${x(v).toFixed(2)},${y(curveE[i] ?? 0).toFixed(2)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${width} ${height}`} width="100%" role="img" aria-label={`${t.eosTitle} · ${result.model} · ${t.plotLabel}`}>
      <line x1={pad.left} x2={pad.left} y1={pad.top} y2={height - pad.bottom} stroke="#8aa1a6" />
      <line x1={pad.left} x2={width - pad.right} y1={height - pad.bottom} y2={height - pad.bottom} stroke="#8aa1a6" />
      <text x={pad.left - 6} y={pad.top + 8} fontSize="10" textAnchor="end">{yMax.toFixed(6)}</text>
      <text x={pad.left - 6} y={height - pad.bottom} fontSize="10" textAnchor="end">{yMin.toFixed(6)}</text>
      <text x={width / 2} y={height - 4} fontSize="10" textAnchor="middle">{t.volume} · {t.energyEv}</text>
      <polyline points={curvePoints} fill="none" stroke="#2f6f9f" strokeWidth="1.5" />
      {observedVolumes.map((v, i) => (
        <circle key={v} cx={x(v)} cy={y(observedEnergies[i] ?? 0)} r="4" fill="#b5482a">
          <title>{`V=${v.toFixed(5)} Å³/atom · E=${(observedEnergies[i] ?? 0).toFixed(9)} eV/atom`}</title>
        </circle>
      ))}
    </svg>
  );
}

function EosDetail({ study, language, desktop }: { study: EosStudy; language: Language; desktop: boolean }) {
  const t = TEXT[language];
  const [model, setModel] = useState<EosModel>("birchmurnaghan");
  const [result, setResult] = useState<EosFitResult | null>(null);
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  // Every model change calls the engine again. Nothing from an earlier fit is shown as the new one.
  useEffect(() => {
    if (!desktop) {
      setResult(null);
      setRunning(false);
      setMessage(t.notDesktop);
      return;
    }
    let cancelled = false;
    setRunning(true);
    setMessage(null);
    runEosFit({
      model,
      volumesAng3PerAtom: study.volumes_ang3_per_atom,
      energiesEvPerAtom: study.energies_ev_per_atom,
      dataOrigin: "synthetic",
    })
      .then((next) => {
        if (!cancelled) {
          setResult(next);
          setRunning(false);
        }
      })
      .catch((caught) => {
        if (!cancelled) {
          setResult(null);
          setRunning(false);
          setMessage(caught instanceof Error ? caught.message : String(caught));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [model, study, desktop, t.notDesktop]);

  const reference = study.reference_published;
  const fit = result?.fit ?? null;
  return (
    <div className="study-detail" data-testid="study-eos">
      <p role="note" className="study-synthetic-banner"><strong>{SYNTHETIC_BANNER}</strong></p>
      <p className="muted-line">{study.warning}</p>
      <div className="engine-gpaw-field">
        <label htmlFor="study-eos-model">{t.model}</label>
        <select id="study-eos-model" value={model} onChange={(e) => setModel(e.currentTarget.value as EosModel)}>
          {EOS_MODELS.map((item) => <option key={item} value={item}>{item}</option>)}
        </select>
      </div>
      {running && <p className="muted-line" aria-live="polite">{t.recalculating}</p>}
      {message && <p className="engine-error" role="alert">{localizeEngineError(message, language)}</p>}
      {result && fit && (
        <>
          <p className="muted-line">{t.recalculated} · {t.engineLabel} ASE {result.software.ase_version}</p>
          {result.warnings.map((warning) => (
            <p key={warning} className={warning.startsWith("SYNTHETIC") ? "study-synthetic-banner" : "engine-error"} role={warning.startsWith("SYNTHETIC") ? undefined : "alert"}>
              {warning}
            </p>
          ))}
          <table className="engine-gpaw-results" aria-label={t.eosTitle}>
            <tbody>
              <tr><th scope="row">{t.v0}</th><td className="value-cell">{fit.v0_ang3_per_atom.toFixed(6)}</td></tr>
              <tr><th scope="row">{t.e0}</th><td className="value-cell">{fit.e0_ev_per_atom.toFixed(9)}</td></tr>
              <tr><th scope="row">{t.a0}</th><td className="value-cell">{fit.a0_ang.toFixed(6)}</td></tr>
              <tr><th scope="row">{t.b0}</th><td className="value-cell">{fit.b0_gpa.toFixed(3)}</td></tr>
              <tr>
                <th scope="row">{t.b1}</th>
                <td className="value-cell">{fit.b1_defensible ? fit.b1.toFixed(4) : t.b1NotDefensible}</td>
              </tr>
              <tr><th scope="row">{t.rms}</th><td className="value-cell">{fit.rms_mev_per_atom.toExponential(3)}</td></tr>
              <tr><th scope="row">{t.maxAbs}</th><td className="value-cell">{fit.max_abs_mev_per_atom.toExponential(3)}</td></tr>
              <tr><th scope="row">{t.inside}</th><td>{fit.inside_interval ? "yes" : "no"}</td></tr>
            </tbody>
          </table>
          <EosFitPlot result={result} observedVolumes={study.volumes_ang3_per_atom} observedEnergies={study.energies_ev_per_atom} language={language} />
          <p><strong>{t.verdict}: </strong>{result.verdict} · {result.reasons.join("; ")}</p>
          <h5>{t.comparison}</h5>
          <table className="engine-gpaw-results" aria-label={t.comparison}>
            <thead>
              <tr><th scope="col">{t.model}</th><th scope="col">{t.v0}</th><th scope="col">{t.b0}</th><th scope="col">{t.rms}</th></tr>
            </thead>
            <tbody>
              {result.comparison.map((row) => (
                <tr key={row.model}>
                  <td>{row.model}</td>
                  <td className="value-cell">{row.v0_ang3_per_atom.toFixed(6)}</td>
                  <td className="value-cell">{row.b0_gpa.toFixed(3)}</td>
                  <td className="value-cell">{row.rms_mev_per_atom.toExponential(3)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <h5>{t.residualHeader}</h5>
          <table className="engine-gpaw-results" aria-label={t.residualHeader}>
            <thead><tr><th scope="col">{t.volume}</th><th scope="col">{t.energyEv}</th><th scope="col">{t.residualHeader}</th></tr></thead>
            <tbody>
              {study.volumes_ang3_per_atom.map((v, i) => (
                <tr key={v}>
                  <td className="value-cell">{v.toFixed(5)}</td>
                  <td className="value-cell">{(study.energies_ev_per_atom[i] ?? 0).toFixed(9)}</td>
                  <td className="value-cell">{formatMevPerAtom(fit.residuals_mev[i])}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      <h5>{t.truth}</h5>
      <p className="muted-line">V₀ {study.truth.v0_ang3_per_atom} · B₀ {study.truth.b0_gpa.toFixed(3)} GPa · B₁ {study.truth.b1}</p>
      <h5>{t.reference}</h5>
      <p className="muted-line">V₀ {reference.v0_ang3_per_atom} · B₀ {reference.b0_gpa} GPa · B₁ {reference.b1} — {reference.source}</p>
      <p className="muted-line">{t.referenceNote}</p>
      <button className="button button-secondary" type="button" disabled={!result}
        onClick={() => {
          if (!result) return;
          downloadText(`${study.id}-${model}-residuals.csv`, toCsv(study.volumes_ang3_per_atom.map((v, i) => ({
            volume_ang3_per_atom: v, energy_ev_per_atom: study.energies_ev_per_atom[i], residual_mev: result.fit.residuals_mev[i],
            model, label: SYNTHETIC_BANNER,
          }))), "text/csv");
        }}>{t.exportCsv}</button>
      <button className="button button-secondary" type="button" disabled={!result}
        onClick={() => {
          if (!result) return;
          downloadText(`${study.id}-${model}-fit.json`, JSON.stringify(result, null, 2), "application/json");
        }}>{t.exportJson}</button>
    </div>
  );
}

const SELECTION_KEY = "averyn.studies.selection";

/** The last studied selection, kept in this viewer's storage so a restart returns to it. Storage may be unavailable: then none. */
function readSelection(): { studyId: string | null; family: "gamma" | "monkhorst-pack" } {
  try {
    const raw = window.localStorage.getItem(SELECTION_KEY);
    if (!raw) return { studyId: null, family: "gamma" };
    const parsed = JSON.parse(raw) as { studyId?: unknown; family?: unknown };
    return {
      studyId: typeof parsed.studyId === "string" && isStudyId(parsed.studyId) ? parsed.studyId : null,
      family: parsed.family === "monkhorst-pack" ? "monkhorst-pack" : "gamma",
    };
  } catch {
    return { studyId: null, family: "gamma" };
  }
}

function writeSelection(studyId: string | null, family: "gamma" | "monkhorst-pack") {
  try {
    window.localStorage.setItem(SELECTION_KEY, JSON.stringify({ studyId, family }));
  } catch {
    // Storage can be blocked or full. The selection then simply is not remembered; nothing else depends on it.
  }
}

/** Figures, reports and electronic diagnostics a study lists. Each one is loaded only when the user opens it. */
function ArtifactsPanel({ studyId, records, language }: { studyId: string; records: ArtifactRecord[]; language: Language }) {
  const [opened, setOpened] = useState<LoadedArtifact | null>(null);
  const [error, setError] = useState<string | null>(null);
  const figures = records.filter((r) => r.kind === "figure");
  const reports = records.filter((r) => r.kind === "report");
  const diagnostics = records.filter((r) => r.kind === "diagnostic");
  const open = async (name: string) => {
    setError(null);
    try {
      setOpened(await loadGpawArtifact(studyId, name));
    } catch (caught) {
      setOpened(null);
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  };
  if (records.length === 0) return null;
  const labels = language === "es"
    ? { figures: "Figuras", reports: "Informes", diagnostics: "Diagnósticos electrónicos", open: "Abrir", close: "Cerrar" }
    : { figures: "Figures", reports: "Reports", diagnostics: "Electronic diagnostics", open: "Open", close: "Close" };
  const group = (title: string, items: ArtifactRecord[]) => items.length === 0 ? null : (
    <>
      <h5>{title}</h5>
      <ul className="engine-preflight">
        {items.map((item) => (
          <li key={item.name}>
            <button className="button button-secondary" type="button" onClick={() => open(item.name)}>{labels.open}</button>{" "}
            {item.title} · <code>{item.name}</code>
          </li>
        ))}
      </ul>
    </>
  );
  return (
    <section className="study-artifacts" aria-label="artifacts" data-testid="study-artifacts">
      {group(labels.figures, figures)}
      {group(labels.reports, reports)}
      {group(labels.diagnostics, diagnostics)}
      {error && <p className="engine-error" role="alert">{localizeEngineError(error, language)}</p>}
      {opened && (
        <div>
          <button className="button button-secondary" type="button" onClick={() => setOpened(null)}>{labels.close}</button>
          {opened.kind === "figure" && <FigureViewer artifact={opened} language={language} />}
          {opened.kind === "report" && <ReportViewer artifact={opened} language={language} />}
          {opened.kind === "diagnostic" && <DiagnosticViewer artifact={opened} language={language} />}
        </div>
      )}
    </section>
  );
}

export function ScientificStudiesView({ language, desktop, kinds }: Props) {
  const t = TEXT[language];
  const isEosSection = kinds?.length === 1 && kinds[0] === "eos-synthetic";
  const [list, setList] = useState<StudyList | null>(null);
  const [selected, setSelectedState] = useState<string | null>(() => readSelection().studyId);
  const setSelected = (id: string | null) => {
    setSelectedState(id);
    writeSelection(id, readSelection().family);
  };
  const [studyDoc, setStudyDoc] = useState<StudyDocument | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    // Clearing the error here matters: a re-read must not keep a message from an earlier failed load on screen.
    try {
      const next = await listGpawStudies();
      setList(next);
      const shown = next.studies.filter((s) => !kinds || kinds.includes(s.kind));
      setSelected(selected && shown.some((s) => s.id === selected) ? selected : shown[0]?.id ?? null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setLoading(false);
    }
  };

  // The document is reloaded whenever the selection or the list changes, so a re-read after a refused file is shown fresh.
  useEffect(() => {
    if (!selected) {
      setStudyDoc(null);
      return;
    }
    let cancelled = false;
    loadGpawStudy(selected)
      .then((doc) => { if (!cancelled) { setStudyDoc(doc); setError(null); } })
      .catch((caught) => { if (!cancelled) { setStudyDoc(null); setError(caught instanceof Error ? caught.message : String(caught)); } });
    return () => { cancelled = true; };
  }, [selected, list]);

  const entry = useMemo(() => list?.studies.find((s) => s.id === selected) ?? null, [list, selected]);
  const visibleStudies = useMemo(() => (list ? list.studies.filter((s) => !kinds || kinds.includes(s.kind)) : []), [list, kinds]);

  return (
    <section className="engine-gpaw-convergence study-workspace" aria-labelledby="scientific-studies-title" data-testid="scientific-studies">
      <h4 id="scientific-studies-title">{isEosSection ? t.eosHeading : t.title}</h4>
      <p className="engine-caveat">{isEosSection ? t.eosLead : t.lead}</p>
      <button className="button button-secondary" type="button" onClick={load} disabled={!desktop || loading}>{t.load}</button>
      <button className="button button-secondary" type="button" disabled={!desktop || loading}
        onClick={async () => {
          setError(null);
          try {
            const result = await importGpawStudy();
            setNotice(result.status === "imported" ? t.imported(result.id ?? "")
              : result.status === "already_imported" ? t.alreadyImported(result.id ?? "") : t.importCancelled);
            if (result.status !== "cancelled") await load();
          } catch (caught) {
            setNotice(null);
            setError(caught instanceof Error ? caught.message : String(caught));
          }
        }}>{t.importStudy}</button>
      {notice && <p className="muted-line" role="status">{notice}</p>}
      {error && <p className="engine-error" role="alert">{localizeEngineError(error, language)}</p>}
      {list !== null && !list.available && <p className="muted-line">{t.unavailable}</p>}
      {list !== null && list.available && visibleStudies.length === 0 && <p className="muted-line">{t.empty}</p>}
      {list !== null && visibleStudies.length > 0 && (
        <>
          <div className="engine-gpaw-field">
            <label htmlFor="study-select">{t.select}</label>
            <select id="study-select" value={selected ?? ""} onChange={(e) => setSelected(e.currentTarget.value)}>
              {visibleStudies.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
            </select>
          </div>
          {entry && (
            <p>
              <OriginBadge origin={entry.label_origin} language={language} />{" "}
              <IntegrityBadge status={entry.integrity} language={language} />
            </p>
          )}
          {entry && entry.integrity !== "verified" && <p className="engine-error" role="alert">{t.notShown}</p>}
          {studyDoc && entry?.integrity === "verified" && studyDoc.kind === "campaign" && <CampaignDetail study={studyDoc} language={language} />}
          {studyDoc && entry?.integrity === "verified" && studyDoc.kind === "convergence" && <ConvergenceDetail study={studyDoc} language={language} />}
          {studyDoc && entry?.integrity === "verified" && studyDoc.kind === "eos-synthetic" && <EosDetail study={studyDoc} language={language} desktop={desktop} />}
          {studyDoc && entry?.integrity === "verified" && (studyDoc.kind === "convergence" || studyDoc.kind === "campaign") && (
            <ArtifactsPanel studyId={studyDoc.id} records={[...(studyDoc.artifacts ?? []), ...(studyDoc.diagnostics ?? [])]} language={language} />
          )}
        </>
      )}
    </section>
  );
}
