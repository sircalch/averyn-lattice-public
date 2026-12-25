import { useEffect, useMemo, useState } from "react";
import { loadGpawStudy, INTEGRITY_TEXT, type StudyDocument, type StudyIndexEntry, type StudyList } from "../core/gpawStudies";
import { mayShowScientificDetail, selectAt, type EvidenceSelection } from "../core/evidenceNavigation";
import { buildStudyReport, ReportRefusedError, type ReportSectionId } from "../core/studyReport";
import { buildReportFiles } from "../core/scientificReport";
import { buildManifest, exportPackage, sha256Hex, utf8, type ExportFile, type ExportManifestEntry } from "../core/studyExport";
import { errorMessage } from "../core/errorMessage";

type Language = "es" | "en";

const COPY = {
  es: {
    title: "Informe científico",
    pickStudy: "Selecciona un estudio verificado del índice. Si ya seleccionaste uno en Evidence, se usa ese.",
    noVerified: "No hay estudios verificados en el índice. No se puede generar un informe.",
    desktopOnly: "La generación de informes requiere la aplicación de escritorio.",
    study: "Estudio",
    sections: "Secciones opcionales",
    runs: "Ejecuciones (tabla)",
    steps: "Pasos entre mallas (tabla)",
    figure: "Figura SVG de una serie",
    figureSeries: "Serie para la figura",
    none: "—",
    preview: "Vista previa",
    files: "Archivos que se exportarán",
    classification: "Clasificación de la información",
    notices: "Advertencias y procedencia",
    figureStatus: "Figura",
    figureNo: "No se genera figura",
    exportPackage: "Exportar paquete (Markdown, JSON, CSV, SVG y manifiesto)",
    exportMarkdown: "Exportar Markdown",
    exportJson: "Exportar JSON",
    exportCsv: "Exportar CSV",
    exportSvg: "Exportar SVG",
    exporting: "Exportando…",
    exported: "Exportado. Bytes y SHA-256 de cada archivo en el paquete:",
    cancelled: "Exportación cancelada. No se escribió ningún archivo.",
    error: "Error",
    refused: "No se genera informe",
    loading: "Cargando el estudio…",
    loadError: "No se pudo leer el estudio",
    integrity: "Integridad del estudio (índice del backend)",
    note: "El paquete es un derivado del estudio. Su SHA-256 demuestra que los bytes exportados son estos; no constituye una reproducción independiente de los cálculos.",
    classes: {
      "Resultado propio": "Resultado propio",
      "Dato sintético": "Dato sintético",
      "Referencia externa": "Referencia externa",
      "Evidencia suplementaria": "Evidencia suplementaria",
      "Información no verificada": "Información no verificada",
      "No disponible": "No disponible",
    },
  },
  en: {
    title: "Scientific report",
    pickStudy: "Select a verified study from the index. If you already selected one in Evidence, that one is used.",
    noVerified: "No verified study is in the index. A report cannot be generated.",
    desktopOnly: "Report generation requires the desktop application.",
    study: "Study",
    sections: "Optional sections",
    runs: "Runs (table)",
    steps: "Steps between meshes (table)",
    figure: "SVG figure of one series",
    figureSeries: "Series for the figure",
    none: "—",
    preview: "Preview",
    files: "Files to export",
    classification: "Classification of the information",
    notices: "Warnings and provenance",
    figureStatus: "Figure",
    figureNo: "No figure is produced",
    exportPackage: "Export package (Markdown, JSON, CSV, SVG and manifest)",
    exportMarkdown: "Export Markdown",
    exportJson: "Export JSON",
    exportCsv: "Export CSV",
    exportSvg: "Export SVG",
    exporting: "Exporting…",
    exported: "Exported. Bytes and SHA-256 of each file in the package:",
    cancelled: "Export cancelled. No file was written.",
    error: "Error",
    refused: "No report is produced",
    loading: "Loading the study…",
    loadError: "The study could not be read",
    integrity: "Study integrity (backend index)",
    note: "The package is derived from the study. Its SHA-256 proves these are the exported bytes; it is not an independent reproduction of the calculations.",
    classes: {
      "Resultado propio": "Own result",
      "Dato sintético": "Synthetic data",
      "Referencia externa": "External reference",
      "Evidencia suplementaria": "Supplementary evidence",
      "Información no verificada": "Unverified information",
      "No disponible": "Not available",
    },
  },
} as const;

type Format = "markdown" | "json" | "csv" | "svg";
const FORMAT_MATCH: Record<Format, (name: string) => boolean> = {
  markdown: (n) => n.endsWith(".md"),
  json: (n) => n === "report.json",
  csv: (n) => n.endsWith(".csv"),
  svg: (n) => n.endsWith(".svg"),
};

export function ReportBuilder({
  language,
  desktop,
  studies,
  selection,
  onSelection,
}: {
  language: Language;
  desktop: boolean;
  studies: StudyList | undefined;
  selection: EvidenceSelection;
  onSelection: (next: EvidenceSelection) => void;
}) {
  const t = COPY[language];
  const [doc, setDoc] = useState<StudyDocument | null>(null);
  const [docStatus, setDocStatus] = useState<{ kind: "idle" | "loading" | "ready" | "error"; message?: string }>({ kind: "idle" });
  const [sections, setSections] = useState<Record<"runs" | "steps" | "figure", boolean>>({ runs: true, steps: true, figure: true });
  const [figureSeriesId, setFigureSeriesId] = useState<string | null>(null);
  const [exportState, setExportState] = useState<{ kind: "idle" | "busy" | "done" | "cancelled" | "error"; message?: string; files?: ExportManifestEntry[] }>({ kind: "idle" });

  const verified: StudyIndexEntry[] = useMemo(
    () => (studies && studies.available ? studies.studies.filter((item) => mayShowScientificDetail(item.integrity)) : []),
    [studies],
  );
  // The study is the one selected in Evidence when it is verified; otherwise the first verified study is offered, never silently.
  const entry = verified.find((item) => item.id === selection.studyId) ?? null;

  useEffect(() => {
    if (!desktop || !entry) {
      setDoc(null);
      setDocStatus({ kind: "idle" });
      return;
    }
    let cancelled = false;
    setDocStatus({ kind: "loading" });
    loadGpawStudy(entry.id)
      .then((loaded) => {
        if (cancelled) return;
        setDoc(loaded);
        setDocStatus({ kind: "ready" });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setDoc(null);
        setDocStatus({ kind: "error", message: errorMessage(error, String(error)) });
      });
    return () => {
      cancelled = true;
    };
  }, [desktop, entry?.id]);

  // A figure series from another study, or one that no longer exists, is dropped: nothing is carried over by mistake.
  const figureCandidates = useMemo(() => (doc && doc.kind === "convergence" ? doc.series.filter((s) => s.points.length >= 2) : []), [doc]);
  const effectiveFigureSeries = figureCandidates.some((s) => s.series_id === figureSeriesId) ? figureSeriesId : figureCandidates[0]?.series_id ?? null;

  const built = useMemo(() => {
    if (!doc || !entry) return null;
    try {
      const report = buildStudyReport(doc, {
        integrity: entry.integrity,
        // The real generation time, not a placeholder: the report states when it was produced.
        generatedUtc: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
        sections: (Object.keys(sections) as Array<"runs" | "steps" | "figure">).filter((k) => sections[k]) as ReportSectionId[],
        figureSeriesId: sections.figure ? effectiveFigureSeries : null,
      });
      return { report, files: buildReportFiles(report.input) as ExportFile[], error: null as string | null };
    } catch (error) {
      const message = error instanceof ReportRefusedError ? t.refused : errorMessage(error, t.error);
      return { report: null, files: [] as ExportFile[], error: message };
    }
  }, [doc, entry, sections, effectiveFigureSeries, t.refused, t.error]);

  const runExport = async (subset: ExportFile[], label: string) => {
    if (!built?.report || subset.length === 0) return;
    setExportState({ kind: "busy", message: t.exporting });
    try {
      const entries: ExportManifestEntry[] = [];
      for (const file of subset) {
        entries.push({ name: file.name, type: file.type, schema: file.schema ?? null, bytes: file.data.length, sha256: await sha256Hex(file.data) });
      }
      const manifest = buildManifest({
        studyId: built.report.input.studyId,
        title: built.report.input.title,
        exportedUtc: new Date().toISOString(),
        files: entries,
        parameters: built.report.input.parameters,
        units: built.report.input.units,
        provenance: built.report.input.provenance as Array<Record<string, unknown>>,
        validation: { study_integrity: entry?.integrity ?? "not_checked", export_scope: label, notice: "Derived package; not an independent reproduction." },
      });
      const payload = [...subset, { name: "manifest.json", data: utf8(manifest), type: "application/json", schema: "averyn.export-manifest/1" }];
      const result = await exportPackage(payload);
      if (result.status === "cancelled") setExportState({ kind: "cancelled", message: t.cancelled });
      else setExportState({ kind: "done", message: t.exported, files: result.files });
    } catch (error) {
      setExportState({ kind: "error", message: errorMessage(error, t.error )});
    }
  };

  if (!studies || !studies.available) return <p className="workbench-muted">{t.desktopOnly}</p>;
  if (verified.length === 0) return <p className="workbench-empty">{t.noVerified}</p>;

  const previewText = built?.files.find((f) => f.name === "report.md");
  const classification = built?.report?.classification ?? [];
  const notices = built?.report?.input.notices ?? [];

  return (
    <section aria-labelledby="report-builder-title" className="report-builder">
      <h3 id="report-builder-title">{t.title}</h3>
      <div className="workbench-form">
        <label>{t.study}
          <select
            value={entry?.id ?? ""}
            onChange={(event) => onSelection(selectAt(selection, "study", event.target.value || null))}
          >
            <option value="">{t.none}</option>
            {verified.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
          </select>
        </label>
        <fieldset>
          <legend>{t.sections}</legend>
          {(["runs", "steps", "figure"] as const).map((key) => (
            <label key={key}>
              <input type="checkbox" checked={sections[key]} onChange={(event) => setSections({ ...sections, [key]: event.target.checked })} />
              {t[key]}
            </label>
          ))}
        </fieldset>
        {sections.figure && figureCandidates.length > 0 && (
          <label>{t.figureSeries}
            <select value={effectiveFigureSeries ?? ""} onChange={(event) => setFigureSeriesId(event.target.value)}>
              {figureCandidates.map((s) => <option key={s.series_id} value={s.series_id}>{s.series_id}</option>)}
            </select>
          </label>
        )}
      </div>

      {!entry && <p className="workbench-muted">{t.pickStudy}</p>}
      {entry && <p className="workbench-muted">{t.integrity}: {INTEGRITY_TEXT[entry.integrity][language]}</p>}
      {docStatus.kind === "loading" && <p role="status">{t.loading}</p>}
      {docStatus.kind === "error" && <p role="alert" className="workbench-error">{t.loadError}: {docStatus.message}</p>}
      {built?.error && <p role="alert" className="workbench-error">{built.error}</p>}

      {built?.report && (
        <div className="workbench-detail">
          <h4>{t.preview}</h4>
          <p><strong>{built.report.input.title}</strong> · {built.report.input.studyId}</p>
          <p>{t.figureStatus}: {built.report.figure.available ? `SVG · ${built.report.figure.seriesId}` : `${t.figureNo}${built.report.figure.reason ? ` — ${built.report.figure.reason}` : ""}`}</p>

          <h4>{t.classification}</h4>
          <ul>{classification.map((c) => <li key={c.item}>{c.item}: {t.classes[c.classification]}</li>)}</ul>

          <h4>{t.files}</h4>
          <ul>{built.files.map((f) => <li key={f.name}><code>{f.name}</code> · {f.data.length} B</li>)}</ul>

          <h4>{t.notices}</h4>
          {notices.map((notice) => (
            <div key={notice.title}>
              <strong>{notice.title}</strong>
              <ul>{notice.lines.map((line) => <li key={line}>{line}</li>)}</ul>
            </div>
          ))}
          <p className="workbench-muted">{t.note}</p>

          {previewText && <pre className="report-preview" aria-label={`${t.preview} Markdown`}>{new TextDecoder().decode(previewText.data)}</pre>}

          <div className="workbench-row">
            <button className="button button-primary" type="button" disabled={exportState.kind === "busy"} onClick={() => void runExport(built.files, "package")}>{t.exportPackage}</button>
            {(["markdown", "json", "csv", "svg"] as Format[]).map((format) => {
              const subset = built.files.filter((f) => FORMAT_MATCH[format](f.name));
              if (subset.length === 0) return null;
              const label = { markdown: t.exportMarkdown, json: t.exportJson, csv: t.exportCsv, svg: t.exportSvg }[format];
              return <button key={format} className="button button-secondary" type="button" disabled={exportState.kind === "busy"} onClick={() => void runExport(subset, format)}>{label}</button>;
            })}
          </div>
          {exportState.kind !== "idle" && (
            <p role="status" className={exportState.kind === "error" ? "workbench-error" : undefined}>
              {exportState.message}
              {exportState.kind === "done" && exportState.files && (
                <ul>{exportState.files.map((f) => <li key={f.name}><code>{f.name}</code> · {f.bytes} B · <code>{f.sha256}</code></li>)}</ul>
              )}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
