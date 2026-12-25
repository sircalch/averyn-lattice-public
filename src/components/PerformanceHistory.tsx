import { useCallback, useEffect, useState } from "react";
import { isDesktopHost } from "../core/desktopHost";
import { assessEligibility, type EligibilityResult, type PerformanceRecord, type PlanQuery } from "../core/performanceRecords";
import { discardPerformanceImport, importPerformanceSource, listPerformanceImports, loadPerformanceImport, type PerformanceImportSummary, type StoredPerformanceImport } from "../core/performanceStore";
import type { StoreListing } from "../core/storeListing";
import { errorMessage } from "../core/errorMessage";

type Language = "es" | "en";

const COPY = {
  es: {
    title: "Historial computacional",
    notice: "Mediciones de coste computacional. No son resultados físicos ni estudios de convergencia o EOS.",
    notDesktop: "El historial solo está disponible en la aplicación de escritorio.",
    empty: "No hay historial importado. Importa un archivo histórico compatible para comparar tiempos.",
    importButton: "Importar archivo histórico",
    importing: "Importando…",
    imported: "Archivo importado y guardado en el historial de la aplicación.",
    alreadyImported: "Este archivo ya estaba importado (mismos bytes, mismo SHA-256). No se duplicó.",
    cancelled: "Importación cancelada. No se escribió nada.",
    error: "Error",
    source: "Origen",
    fileName: "Archivo",
    sha256: "SHA-256 de los bytes leídos (calculado por la aplicación)",
    bytes: "Bytes",
    schema: "Esquema de origen",
    records: "Registros válidos",
    refused: "Entradas rechazadas",
    evaluation: "Tiempo por evaluación",
    runTotal: "Tiempo total del run",
    atoms: "Átomos",
    cutoff: "Cutoff",
    kmesh: "Malla k",
    smearing: "Smearing",
    seconds: "Tiempo (s)",
    hardware: "Hardware",
    hardwareUndocumented: "no documentado",
    missing: "Campos ausentes",
    none: "ninguno",
    discard: "Descartar import",
    discardConfirm: "¿Descartar esta importación del historial? Se eliminará de la aplicación; el archivo original no se modifica.",
    discarded: "Importación descartada.",
    eligibility: "Elegibilidad para el plan actual",
    eligibilityNote: "Registros de tiempo comparables con el primer cálculo del plan. Ninguna estimación se muestra sin evidencia suficiente.",
    noPlanParams: "Falta el cutoff o el material del plan: no se evalúa el historial.",
    eligibleCount: "Registros comparables",
    excludedCount: "Registros excluidos",
    independentRuns: "Ejecuciones independientes comparables",
    reasons: "Motivos de exclusión",
    states: {
      "ESTIMATE AVAILABLE": "ESTIMATE AVAILABLE",
      "INSUFFICIENT DATA FOR RELIABLE ESTIMATE": "INSUFFICIENT DATA FOR RELIABLE ESTIMATE",
      "INCOMPATIBLE HISTORICAL DATA": "INCOMPATIBLE HISTORICAL DATA",
      "HISTORICAL DATA NOT VERIFIED": "HISTORICAL DATA NOT VERIFIED",
      "INDEPENDENCE NOT ESTABLISHED": "INDEPENDENCE NOT ESTABLISHED",
    },
  },
  en: {
    title: "Computational history",
    notice: "Computational cost measurements. They are not physical results nor convergence or EOS studies.",
    notDesktop: "The history is only available in the desktop application.",
    empty: "No history imported. Import a compatible historical file to compare timings.",
    importButton: "Import historical file",
    importing: "Importing…",
    imported: "File imported and saved in the application history.",
    alreadyImported: "This file was already imported (same bytes, same SHA-256). It was not duplicated.",
    cancelled: "Import cancelled. Nothing was written.",
    error: "Error",
    source: "Source",
    fileName: "File",
    sha256: "SHA-256 of the bytes read (computed by the application)",
    bytes: "Bytes",
    schema: "Source schema",
    records: "Valid records",
    refused: "Refused entries",
    evaluation: "Per-evaluation time",
    runTotal: "Run total time",
    atoms: "Atoms",
    cutoff: "Cutoff",
    kmesh: "k mesh",
    smearing: "Smearing",
    seconds: "Time (s)",
    hardware: "Hardware",
    hardwareUndocumented: "not documented",
    missing: "Missing fields",
    none: "none",
    discard: "Discard import",
    discardConfirm: "Discard this import from the history? It is removed from the application; the original file is not modified.",
    discarded: "Import discarded.",
    eligibility: "Eligibility for the current plan",
    eligibilityNote: "Timing records comparable with the plan's first calculation. No estimate is shown without sufficient evidence.",
    noPlanParams: "The plan lacks a cutoff or a material: the history is not evaluated.",
    eligibleCount: "Comparable records",
    excludedCount: "Excluded records",
    independentRuns: "Comparable independent runs",
    reasons: "Exclusion reasons",
    states: {
      "ESTIMATE AVAILABLE": "ESTIMATE AVAILABLE",
      "INSUFFICIENT DATA FOR RELIABLE ESTIMATE": "INSUFFICIENT DATA FOR RELIABLE ESTIMATE",
      "INCOMPATIBLE HISTORICAL DATA": "INCOMPATIBLE HISTORICAL DATA",
      "HISTORICAL DATA NOT VERIFIED": "HISTORICAL DATA NOT VERIFIED",
      "INDEPENDENCE NOT ESTABLISHED": "INDEPENDENCE NOT ESTABLISHED",
    },
  },
} as const;

function formatSeconds(value: number): string {
  return Number.isFinite(value) ? String(Number(value.toPrecision(6))) : "—";
}

/**
 * Loads the stored imports and returns the records of those that can be read, keeping each import's own identifier. An import that
 * cannot be read is counted and skipped; it does not stop the others, and it is never turned into records.
 */
async function loadAllRecords(summaries: readonly PerformanceImportSummary[]): Promise<{ records: PerformanceRecord[]; unreadable: number }> {
  const settled = await Promise.allSettled(summaries.map((item) => loadPerformanceImport(item.id)));
  const documents = settled.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
  return {
    records: documents.flatMap((document) => [...document.records]),
    unreadable: settled.filter((result) => result.status === "rejected").length,
  };
}

export function PerformanceHistory({ language, mode, planQuery }: { language: Language; mode: "history" | "eligibility"; planQuery?: PlanQuery | null }) {
  const t = COPY[language];
  const desktop = isDesktopHost();
  const [listing, setListing] = useState<StoreListing<PerformanceImportSummary> | null>(null);
  const summaries = listing?.records ?? [];
  const [selected, setSelected] = useState<StoredPerformanceImport | null>(null);
  const [status, setStatus] = useState<{ kind: "idle" | "loading" | "busy" | "ok" | "error"; message?: string }>({ kind: desktop ? "loading" : "idle" });
  const [eligibility, setEligibility] = useState<EligibilityResult | null>(null);
  const [unreadable, setUnreadable] = useState(0);

  const refresh = useCallback(async () => {
    try {
      const list = await listPerformanceImports();
      setListing(list);
      setStatus((current) => (current.kind === "error" ? current : { kind: "idle" }));
      return list.records;
    } catch (error) {
      setStatus({ kind: "error", message: errorMessage(error, t.error )});
      return [];
    }
  }, [t.error]);

  useEffect(() => {
    if (!desktop) return;
    void refresh();
  }, [desktop, refresh]);

  // The plan is passed as a new object on every render, so the effect depends on a stable text key of its fields instead.
  const planKey = planQuery ? JSON.stringify(planQuery) : "";
  useEffect(() => {
    if (mode !== "eligibility" || !desktop) return;
    if (!planKey) {
      setEligibility(null);
      return;
    }
    const query = JSON.parse(planKey) as PlanQuery;
    let cancelled = false;
    (async () => {
      try {
        const list = await listPerformanceImports();
        const loaded = await loadAllRecords(list.records);
        if (!cancelled) {
          setEligibility(assessEligibility(query, loaded.records, { sourcesVerified: true }));
          setUnreadable(loaded.unreadable);
        }
      } catch (error) {
        if (!cancelled) setStatus({ kind: "error", message: errorMessage(error, t.error )});
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [desktop, mode, planKey, t.error]);

  const runImport = useCallback(async () => {
    setStatus({ kind: "busy", message: t.importing });
    try {
      const outcome = await importPerformanceSource();
      if (outcome.status === "cancelled") return setStatus({ kind: "ok", message: t.cancelled });
      await refresh();
      if (outcome.status === "already_imported") return setStatus({ kind: "ok", message: t.alreadyImported });
      setStatus({ kind: "ok", message: t.imported });
    } catch (error) {
      setStatus({ kind: "error", message: errorMessage(error, t.error )});
    }
  }, [refresh, t]);

  const open = useCallback(async (id: string) => {
    try {
      setSelected(await loadPerformanceImport(id));
    } catch (error) {
      setStatus({ kind: "error", message: errorMessage(error, t.error )});
    }
  }, [t.error]);

  const discard = useCallback(async (id: string) => {
    if (!window.confirm(t.discardConfirm)) return;
    try {
      await discardPerformanceImport(id);
      setSelected((current) => (current?.id === id ? null : current));
      await refresh();
      setStatus({ kind: "ok", message: t.discarded });
    } catch (error) {
      setStatus({ kind: "error", message: errorMessage(error, t.error )});
    }
  }, [refresh, t]);

  if (!desktop) return <div className="workbench-detail"><p className="workbench-muted">{t.notDesktop}</p></div>;

  if (mode === "eligibility") {
    return (
      <div className="workbench-detail" aria-label={t.eligibility}>
        <h4>{t.eligibility}</h4>
        <p className="workbench-muted">{t.eligibilityNote}</p>
        {!planQuery && <p className="workbench-empty">{t.noPlanParams}</p>}
        {planQuery && eligibility && (
          <>
            <p className="workbench-status" data-testid="eligibility-state"><strong>{t.states[eligibility.state]}</strong></p>
            {eligibility.messages.map((message) => <p key={message} className="workbench-muted">{message}</p>)}
            <p>{t.eligibleCount}: {eligibility.eligible.length} · {t.excludedCount}: {eligibility.excluded.length} · {t.independentRuns}: {eligibility.independentGroups}</p>
            {eligibility.excluded.length > 0 && (
              <>
                <h5>{t.reasons}</h5>
                <ul>{eligibility.excluded.map((entry) => <li key={entry.id}>{entry.id}: {entry.reasons.join("; ")}</li>)}</ul>
              </>
            )}
            {eligibility.estimate?.status === "estimate" && (
              <p role="status">{formatSeconds(eligibility.estimate.centralSeconds)} s (rango {formatSeconds(eligibility.estimate.lowSeconds)}–{formatSeconds(eligibility.estimate.highSeconds)} s)</p>
            )}
          </>
        )}
      </div>
    );
  }

  return (
    <section aria-labelledby="perf-history">
      <h2 id="perf-history">{t.title}</h2>
      <p className="workbench-muted">{t.notice}</p>
      <div className="workbench-row">
        <button className="button button-primary" type="button" onClick={() => void runImport()} disabled={status.kind === "busy"}>{t.importButton}</button>
      </div>
      {status.kind === "busy" && <p role="status">{status.message}</p>}
      {status.kind === "ok" && status.message && <p role="status">{status.message}</p>}
      {status.kind === "error" && <p role="alert" className="workbench-error">{t.error}: {status.message}</p>}
      {unreadable > 0 && (
        <p role="alert" className="workbench-warning">
          {language === "es"
            ? `${unreadable} importación(es) no pudo(ieron) leerse; la elegibilidad se calcula con las demás. Ningún dato de ellas se usa.`
            : `${unreadable} import(s) could not be read; eligibility is computed from the others. No data from them is used.`}
        </p>
      )}
      {summaries.length === 0 ? <p className="workbench-empty">{t.empty}</p> : (
        <table className="workbench-table">
          <thead><tr><th>{t.fileName}</th><th>{t.records}</th><th>{t.refused}</th><th>{t.sha256}</th><th /></tr></thead>
          <tbody>
            {summaries.map((item) => (
              <tr key={item.id}>
                <td><button type="button" className="link-button" onClick={() => void open(item.id)}>{item.file_name}</button></td>
                <td>{item.records}</td>
                <td>{item.refused}</td>
                <td><code>{item.file_sha256}</code></td>
                <td><button type="button" className="button button-secondary" onClick={() => void discard(item.id)}>{t.discard}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {selected && (
        <div className="workbench-detail" aria-label={t.source}>
          <h4>{t.source}</h4>
          <dl>
            <dt>{t.fileName}</dt><dd>{selected.source.file_name}</dd>
            <dt>{t.sha256}</dt><dd><code>{selected.source.file_sha256}</code></dd>
            <dt>{t.bytes}</dt><dd>{selected.source.bytes}</dd>
            <dt>{t.schema}</dt><dd>{selected.source.source_schema}</dd>
          </dl>
          <h4>{t.records}</h4>
          <table className="workbench-table">
            <thead><tr><th>ID</th><th>Tipo</th><th>{t.seconds}</th><th>{t.atoms}</th><th>{t.cutoff}</th><th>{t.kmesh}</th><th>{t.smearing}</th><th>{t.hardware}</th><th>{t.missing}</th></tr></thead>
            <tbody>
              {selected.records.map((record) => (
                <tr key={record.id}>
                  <td>{record.id}</td>
                  <td>{record.kind === "evaluation_wall_clock" ? t.evaluation : t.runTotal}</td>
                  <td>{formatSeconds(record.timing.seconds)}</td>
                  <td>{record.atom_count}</td>
                  <td>{record.cutoff.value} {record.cutoff.unit}</td>
                  <td>{record.kmesh ? record.kmesh.join("×") : "—"}</td>
                  <td>{record.smearing ? `${record.smearing.value} ${record.smearing.unit}` : "—"}</td>
                  <td>{record.hardware.platform ?? "—"} · {t.hardwareUndocumented}</td>
                  <td>{record.missing.length > 0 ? record.missing.join(", ") : t.none}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {selected.refused.length > 0 && (
            <>
              <h4>{t.refused}</h4>
              <ul>{selected.refused.map((entry) => <li key={entry.location}>{entry.location}: {entry.reason}</li>)}</ul>
            </>
          )}
        </div>
      )}
    </section>
  );
}
