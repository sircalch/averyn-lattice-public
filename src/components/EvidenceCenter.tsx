import { useEffect, useMemo, useState } from "react";
import { loadGpawArtifact, loadGpawStudy, INTEGRITY_TEXT, type StudyDocument, type StudyIndexEntry, type StudyList, type ArtifactRecord } from "../core/gpawStudies";
import { sha256Hex } from "../core/studyExport";
import { classifyArtifact, type CryptographicOutcome } from "../core/artifactVerification";
import {
  artifactsFor,
  campaignsOf,
  coverageOf,
  mayShowScientificDetail,
  runDetail,
  runIdsOf,
  selectAt,
  seriesOf,
  type CoverageCategory,
  type EvidenceSelection,
} from "../core/evidenceNavigation";
import { errorMessage } from "../core/errorMessage";

type Language = "es" | "en";

const COPY = {
  es: {
    title: "Centro de evidencia",
    pick: "Selecciona un estudio, una campaña, una serie y una ejecución para ver su procedencia.",
    desktopOnly: "El detalle científico requiere la aplicación de escritorio.",
    study: "Estudio",
    campaign: "Campaña",
    series: "Serie",
    runs: "Ejecuciones de la serie",
    noRuns: "Esta serie no tiene ejecuciones en el documento.",
    close: "Cerrar ejecución",
    loading: "Cargando el estudio…",
    loadError: "No se pudo leer el estudio",
    unverified: "Integridad no verificada: solo se muestran metadatos mínimos. No se presentan resultados científicos.",
    minimal: "Metadatos del estudio",
    detail: "Detalle de la ejecución",
    notAvailable: "No disponible",
    yes: "Sí",
    no: "No",
    fields: {
      runId: "Run ID",
      origin: "Origen de la medición",
      integrity: "Integridad registrada en la ejecución",
      reproduction: "Reproducción de",
      energy: "Energía",
      energyPerAtom: "Energía por átomo",
      energyFree: "Energía libre",
      fermi: "Nivel de Fermi",
      irreducible: "Puntos k irreducibles",
      scf: "SCF convergido",
      iterations: "Iteraciones SCF",
      wall: "Tiempo observado",
      rss: "Memoria máxima (RSS)",
      mesh: "Malla (puntos por eje)",
      family: "Política de malla",
      smearing: "Smearing",
      cutoff: "Cutoff",
      symmetry: "Política de simetría",
      seriesStatus: "Estado de la serie",
      calcState: "Estado del cálculo",
      reused: "Reutilizado de",
    },
    artifacts: "Artefactos asociados",
    diagnostics: "Diagnósticos electrónicos",
    studyLevel: "Artefactos del estudio (sin ejecución asociada)",
    brokenTitle: "Referencias rotas",
    verifyBytes: "Verificar bytes",
    byteCheck: "Comprobación de bytes",
    brokenNote: "Estos artefactos citan una ejecución que el documento no contiene. No se atribuyen a ninguna ejecución.",
    brokenRun: "Ejecución citada",
    none: "Ninguno registrado.",
    artifactCols: { name: "Archivo", kind: "Tipo", coverage: "Cobertura", note: "Nota", sha: "SHA-256 registrado (no comprobado aquí)", bytes: "Bytes" },
    coverage: {
      original_manifest: "Cubierto por el manifiesto original",
      external_supplement: "Suplemento externo añadido después",
      unverified: "Sin comprobar",
      not_recorded: "Cobertura no registrada",
    } satisfies Record<CoverageCategory, string>,
    legend: "Integridad y reproducibilidad son distintas. Un hash correcto no demuestra exactitud científica ni reproducción independiente. Reproducción independiente: no demostrada en este documento salvo que se indique explícitamente.",
    integrityRecorded: "Integridad del estudio (índice del backend)",
    units: { eV: "eV", evAtom: "eV/átomo", s: "s", kb: "kB" },
  },
  en: {
    title: "Evidence Center",
    pick: "Select a study, a campaign, a series and a run to inspect their provenance.",
    desktopOnly: "The scientific detail requires the desktop application.",
    study: "Study",
    campaign: "Campaign",
    series: "Series",
    runs: "Runs in the series",
    noRuns: "This series has no runs in the document.",
    close: "Close run",
    loading: "Loading the study…",
    loadError: "The study could not be read",
    unverified: "Integrity not verified: only minimal metadata is shown. No scientific results are presented.",
    minimal: "Study metadata",
    detail: "Run detail",
    notAvailable: "Not available",
    yes: "Yes",
    no: "No",
    fields: {
      runId: "Run ID",
      origin: "Measurement origin",
      integrity: "Integrity recorded for the run",
      reproduction: "Reproduction of",
      energy: "Energy",
      energyPerAtom: "Energy per atom",
      energyFree: "Free energy",
      fermi: "Fermi level",
      irreducible: "Irreducible k points",
      scf: "SCF converged",
      iterations: "SCF iterations",
      wall: "Observed time",
      rss: "Peak memory (RSS)",
      mesh: "Mesh (points per axis)",
      family: "Mesh policy",
      smearing: "Smearing",
      cutoff: "Cutoff",
      symmetry: "Symmetry policy",
      seriesStatus: "Series status",
      calcState: "Calculation state",
      reused: "Reused from",
    },
    artifacts: "Associated artefacts",
    diagnostics: "Electronic diagnostics",
    studyLevel: "Study artefacts (no associated run)",
    brokenTitle: "Broken references",
    verifyBytes: "Verify bytes",
    byteCheck: "Byte check",
    brokenNote: "These artefacts cite a run that the document does not contain. They are not attributed to any run.",
    brokenRun: "Cited run",
    none: "None recorded.",
    artifactCols: { name: "File", kind: "Type", coverage: "Coverage", note: "Note", sha: "Recorded SHA-256 (not re-checked here)", bytes: "Bytes" },
    coverage: {
      original_manifest: "Covered by the original manifest",
      external_supplement: "External supplement added later",
      unverified: "Not verified",
      not_recorded: "Coverage not recorded",
    } satisfies Record<CoverageCategory, string>,
    legend: "Integrity and reproducibility are different. A correct hash does not prove scientific accuracy or independent reproduction. Independent reproduction is not demonstrated in this document unless stated explicitly.",
    integrityRecorded: "Study integrity (backend index)",
    units: { eV: "eV", evAtom: "eV/atom", s: "s", kb: "kB" },
  },
} as const;

/** The same labels the study view uses for a series status; an unknown value is shown as it was recorded. */
const SERIES_STATUS_LABEL: Record<string, string> = {
  converged_under_criteria: "CONVERGED_UNDER_CRITERIA",
  not_converged: "NOT_CONVERGED",
  insufficient_data: "INSUFFICIENT_DATA",
};

function fmt(value: number | null, unit: string): string | null {
  return value === null ? null : `${Number(value.toPrecision(8))} ${unit}`;
}

export function EvidenceCenter({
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
  // Byte-check outcomes, keyed by study and artefact name. Each one is the result of a real backend read, never a guess.
  // Declared before any early return: every hook must run on every render.
  const [outcomes, setOutcomes] = useState<Record<string, CryptographicOutcome>>({});
  const [doc, setDoc] = useState<StudyDocument | null>(null);
  const [docStatus, setDocStatus] = useState<{ kind: "idle" | "loading" | "ready" | "error"; message?: string }>({ kind: "idle" });

  const entry: StudyIndexEntry | undefined = useMemo(
    () => studies?.studies.find((item) => item.id === selection.studyId),
    [studies, selection.studyId],
  );

  // The document is read only for a study whose integrity the backend reports as verified, and only on desktop. A stale read
  // never replaces a newer selection. An unverified study is never read here.
  const detailAllowed = mayShowScientificDetail(entry?.integrity);
  useEffect(() => {
    if (!desktop || !selection.studyId || !detailAllowed) {
      setDoc(null);
      setDocStatus({ kind: "idle" });
      return;
    }
    let cancelled = false;
    setDocStatus({ kind: "loading" });
    loadGpawStudy(selection.studyId)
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
  }, [desktop, selection.studyId, detailAllowed]);

  if (!studies || !studies.available) return <p className="workbench-muted">{t.pick}</p>;

  const studyOptions = studies.studies;
  const verified = mayShowScientificDetail(entry?.integrity);
  const campaigns = doc ? campaignsOf(doc) : [];
  const series = doc ? seriesOf(doc, selection.campaignId) : [];
  const activeSeries = series.find((item) => item.id === selection.seriesId);
  const detail = doc ? runDetail(doc, selection.seriesId, selection.runId) : null;
  const { forRun, studyLevel, brokenReferences } = doc ? artifactsFor(doc, selection.runId) : { forRun: [], studyLevel: [], brokenReferences: [] };
  const runArtifacts = forRun.filter((item) => item.kind !== "diagnostic");
  const runDiagnostics = forRun.filter((item) => item.kind === "diagnostic");

  const field = (label: string, value: string | null) => (
    <>
      <dt>{label}</dt>
      <dd>{value ?? t.notAvailable}</dd>
    </>
  );
  const bool = (value: boolean | null) => (value === null ? null : value ? t.yes : t.no);

  const knownRuns = doc ? runIdsOf(doc) : new Set<string>();

  // The backend reads and checks the bytes (gpaw_load_artifact). The frontend then recomputes the SHA-256 of the returned
  // bytes and compares it with the hash recorded in the document, not with any hash the backend returned.
  const verifyArtifact = async (item: ArtifactRecord) => {
    if (!selection.studyId) return;
    const key = `${selection.studyId}:${item.name}`;
    try {
      const loaded = await loadGpawArtifact(selection.studyId, item.name);
      const recheck = await sha256Hex(loaded.data);
      const outcome: CryptographicOutcome = recheck === item.sha256
        ? { kind: "verified", sha256: recheck, bytes: loaded.data.length }
        : { kind: "failed", backendMessage: "changed after export: the bytes read do not match the recorded hash." };
      setOutcomes((current) => ({ ...current, [key]: outcome }));
    } catch (error) {
      setOutcomes((current) => ({ ...current, [key]: { kind: "failed", backendMessage: errorMessage(error, String(error)) } }));
    }
  };

  const verifyCell = (item: ArtifactRecord) => {
    const key = `${selection.studyId}:${item.name}`;
    const outcome: CryptographicOutcome = outcomes[key] ?? { kind: "not-run" };
    const runResolvable = !item.run_id || knownRuns.has(item.run_id);
    const { primary, runReference } = classifyArtifact({ outcome, coverage: coverageOf(item), studyVerified: verified, runResolvable });
    return (
      <>
        <strong>{primary.label}</strong>
        {runReference && <div className="workbench-warning">{runReference}</div>}
        <div className="workbench-muted">{primary.reason}</div>
        {primary.sha256 && <div><code>{primary.sha256}</code></div>}
        {desktop && verified && <button className="button button-secondary" type="button" onClick={() => void verifyArtifact(item)}>{t.verifyBytes}</button>}
      </>
    );
  };

  const artifactRows = (rows: ArtifactRecord[]) =>
    rows.length === 0 ? <p className="workbench-empty">{t.none}</p> : (
      <table className="workbench-table">
        <thead><tr><th>{t.artifactCols.name}</th><th>{t.artifactCols.kind}</th><th>{t.artifactCols.coverage}</th><th>{t.artifactCols.note}</th><th>{t.artifactCols.sha}</th><th>{t.artifactCols.bytes}</th><th>{t.byteCheck}</th></tr></thead>
        <tbody>
          {rows.map((item) => (
            <tr key={`${item.name}-${item.sha256}`}>
              <td>{item.name}</td>
              <td>{item.kind}</td>
              <td>{t.coverage[coverageOf(item)]}</td>
              <td>{item.coverage_note ?? "—"}</td>
              <td><code>{item.sha256}</code></td>
              <td>{item.bytes}</td>
              <td>{verifyCell(item)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );

  return (
    <section aria-labelledby="evidence-center-title" className="evidence-center">
      <h3 id="evidence-center-title">{t.title}</h3>
      <div className="workbench-form">
        <label>{t.study}
          <select value={selection.studyId ?? ""} onChange={(event) => onSelection(selectAt(selection, "study", event.target.value || null))}>
            <option value="">—</option>
            {studyOptions.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
          </select>
        </label>
        {verified && doc && (
          <>
            <label>{t.campaign}
              <select value={selection.campaignId ?? ""} onChange={(event) => onSelection(selectAt(selection, "campaign", event.target.value || null))}>
                <option value="">—</option>
                {campaigns.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
              </select>
            </label>
            <label>{t.series}
              <select value={selection.seriesId ?? ""} disabled={!selection.campaignId} onChange={(event) => onSelection(selectAt(selection, "series", event.target.value || null))}>
                <option value="">—</option>
                {series.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
              </select>
            </label>
          </>
        )}
      </div>

      {!desktop && <p className="workbench-muted">{t.desktopOnly}</p>}
      {docStatus.kind === "loading" && <p role="status">{t.loading}</p>}
      {docStatus.kind === "error" && <p role="alert" className="workbench-error">{t.loadError}: {docStatus.message}</p>}

      {entry && (
        <div className="workbench-detail">
          <p><strong>{entry.title}</strong> · {INTEGRITY_TEXT[entry.integrity][language]}</p>
          {!verified && <p role="status" className="workbench-warning">{t.unverified}</p>}
          {!verified && <p className="workbench-muted">{t.minimal}: {entry.kind} · {entry.id}</p>}
        </div>
      )}

      {verified && doc && activeSeries && (
        <div className="workbench-detail">
          <h4>{t.runs}</h4>
          {activeSeries.runIds.length === 0 ? <p className="workbench-empty">{t.noRuns}</p> : (
            <div role="group" aria-label={t.runs} className="workbench-row">
              {activeSeries.runIds.map((runId) => (
                <button
                  key={runId}
                  type="button"
                  className={runId === selection.runId ? "button button-primary" : "button button-secondary"}
                  aria-pressed={runId === selection.runId}
                  onClick={() => onSelection(selectAt(selection, "run", runId))}
                >
                  {runId}
                </button>
              ))}
            </div>
          )}

          {detail && (
            <>
              <h4>{t.detail}</h4>
              <dl>
                {field(t.fields.runId, detail.runId)}
                {field(t.fields.origin, detail.origin)}
                {field(t.fields.integrity, detail.integrityRecorded)}
                {field(t.fields.reproduction, detail.reproductionOf)}
                {field(t.fields.energy, fmt(detail.energyEv, t.units.eV))}
                {field(t.fields.energyPerAtom, fmt(detail.energyPerAtomEv, t.units.evAtom))}
                {field(t.fields.energyFree, fmt(detail.energyFreeEv, t.units.eV))}
                {field(t.fields.fermi, fmt(detail.fermiEv, t.units.eV))}
                {field(t.fields.irreducible, detail.irreducible === null ? null : String(detail.irreducible))}
                {field(t.fields.scf, bool(detail.scfConverged))}
                {field(t.fields.iterations, detail.iterations === null ? null : String(detail.iterations))}
                {field(t.fields.wall, fmt(detail.wallSeconds, t.units.s))}
                {field(t.fields.rss, fmt(detail.maxRssKb, t.units.kb))}
                {field(t.fields.mesh, detail.mesh === null ? null : String(detail.mesh))}
                {field(t.fields.family, detail.family)}
                {field(t.fields.smearing, fmt(detail.smearingEv, t.units.eV))}
                {field(t.fields.cutoff, fmt(detail.cutoffEv, t.units.eV))}
                {field(t.fields.symmetry, detail.symmetryPolicy)}
                {field(t.fields.seriesStatus, detail.seriesStatus === null ? null : (SERIES_STATUS_LABEL[detail.seriesStatus] ?? detail.seriesStatus))}
                {field(t.fields.calcState, detail.calculationState)}
                {field(t.fields.reused, detail.reusedFrom)}
              </dl>
              <h4>{t.artifacts}</h4>
              {artifactRows(runArtifacts)}
              <h4>{t.diagnostics}</h4>
              {artifactRows(runDiagnostics)}
              <div className="workbench-row">
                <button className="button button-secondary" type="button" onClick={() => onSelection(selectAt(selection, "run", null))}>{t.close}</button>
              </div>
            </>
          )}

          {studyLevel.length > 0 && (
            <>
              <h4>{t.studyLevel}</h4>
              {artifactRows(studyLevel)}
            </>
          )}
          <p className="workbench-muted">{t.legend}</p>
        </div>
      )}
      {verified && doc && brokenReferences.length > 0 && (
        <div className="workbench-detail">
          <h4>{t.brokenTitle}</h4>
          <p role="status" className="workbench-warning">{t.brokenNote}</p>
          <table className="workbench-table">
            <thead><tr><th>{t.brokenRun}</th><th>{t.artifactCols.name}</th><th>{t.artifactCols.coverage}</th><th>{t.byteCheck}</th></tr></thead>
            <tbody>
              {brokenReferences.map((item) => (
                <tr key={`${item.name}-${item.sha256}`}>
                  <td><code>{item.run_id}</code></td>
                  <td>{item.name}</td>
                  <td>{t.coverage[coverageOf(item)]}</td>
                  <td>{verifyCell(item)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!selection.studyId && <p className="workbench-empty">{t.pick}</p>}
    </section>
  );
}
