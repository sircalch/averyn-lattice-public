import { useEffect, useMemo, useRef, useState } from "react";
import { localizeEngineError } from "../core/engineMessages";
import {
  GPAW_DEFAULT_KPOINT_POLICY,
  GPAW_DEFAULT_PRESET_VALUES,
  GPAW_KPOINT_POLICIES,
  GPAW_MAX_TIMEOUT_S,
  GPAW_PRESET_LIMITS,
  cancelGpawRun,
  describeKpointMesh,
  detectGpaw,
  classifyEvidence,
  evidenceClassLabel,
  originFromRecord,
  type RunOrigin,
  gpawRunStatus,
  isTerminalGpawState,
  listGpawRuns,
  loadGpawRun,
  preflightStructure,
  startGpawStatic,
  summarizeRun,
  validatePreset,
  type GpawDetection,
  type GpawKpointPolicy,
  type GpawRunStatus,
  type PresetField,
} from "../core/gpawBridge";
import { isDesktopHost } from "../core/engineBridge";
import type { StructureData } from "../core/structure";
import { GpawConvergenceView } from "./GpawConvergenceView";
import { ScientificStudiesView } from "./ScientificStudiesView";
import { EngineSettingsPanel } from "./EngineSettingsPanel";
import { errorMessage } from "../core/errorMessage";

type Language = "es" | "en";
type Props = { language: Language; structure?: StructureData; onLoadExample?: () => void };

const TEXT = {
  es: {
    title: "GPAW · cálculo estático de energía (experimental)",
    loadExample: "Cargar Si diamante (ejemplo)",
    lead: "Motor DFT experimental. Energía total de una estructura periódica con PBE. Sin validación científica independiente.",
    desktopOnly: "Requiere la aplicación de escritorio. En el navegador no se puede ejecutar GPAW.",
    detect: "Comprobar disponibilidad",
    detectPending: "Sin comprobar todavía.",
    detected: "Disponible: GPAW importa, su configuración PAW está presente y puede lanzarse el cálculo. No es una validación del método.",
    notReady: "No disponible para cálculos",
    versions: "Versiones",
    missingPaw: "Datos PAW ausentes",
    structure: "Estructura del Builder",
    noStructure: "Seleccione una estructura en el Builder.",
    preset: "Parámetros",
    timeout: "Límite de tiempo (s)",
    preflight: "Preflight",
    run: "Iniciar cálculo",
    runDisabled: "Requisitos pendientes: revise la disponibilidad y el preflight.",
    cancel: "Cancelar",
    cancelDone: "Cancelación confirmada: no quedan procesos de esta ejecución.",
    cancelFailed: "La limpieza no pudo confirmarse. Revise los procesos antes de continuar.",
    state: "Estado",
    results: "Resultado",
    energies: "Energías (eV)",
    free: "Energía libre (E − TS, incluye smearing)",
    extrapolated: "Energía extrapolada a T = 0",
    smearing: "Contribución del smearing (diferencia)",
    fermi: "Nivel de Fermi",
    electrons: "Electrones de valencia",
    iterations: "Iteraciones SCF",
    scf: "Convergencia SCF",
    numerical: "Convergencia respecto a cutoff y puntos k: no evaluada en esta ejecución; véase la comparación de convergencia.",
    validation: "Validación científica independiente: no realizada",
    setups: "Datos PAW",
    logs: "Registro del cálculo",
    recent: "Ejecuciones recientes",
    none: "Ninguna todavía.",
    load: "Cargar",
    error: "Error",
    wall: "Tiempo de ejecución (s)",
    perAtom: "Energía extrapolada por átomo",
    kpointTitle: "Malla de puntos k",
    kpointPolicy: "Tipo de malla",
    kpointGamma: "Γ-centrada (por defecto)",
    kpointMp: "Monkhorst–Pack",
    evidence: "Evidencia",
    evidenceNote: "El estado del cálculo y la evidencia son independientes: «completado» no equivale a «finalizado».",
    kpointRow: "Malla de puntos k",
    kpointIrreducible: "Puntos irreducibles calculados",
    kpointContainsGamma: "La malla incluye Γ",
    cutoffRow: "Corte de onda plana (eV)",
    maxMemory: "Memoria máxima (RSS, MiB)",
    yes: "sí",
    no: "no",
    logMatches: "El registro final coincide con el registrado en el resultado",
    logDiffers: "El registro final difiere del registrado en el resultado (ver la evidencia)",
  },
  en: {
    title: "GPAW · static energy calculation (experimental)",
    loadExample: "Load diamond Si example",
    lead: "Experimental DFT engine. Total energy of a periodic structure with PBE. No independent scientific validation.",
    desktopOnly: "Requires the desktop application. GPAW cannot run in the browser.",
    detect: "Check availability",
    detectPending: "Not checked yet.",
    detected: "Available: GPAW imports, its PAW setups are present and the calculation can be launched. This is not a validation of the method.",
    notReady: "Not available for calculations",
    versions: "Versions",
    missingPaw: "Missing PAW data",
    structure: "Builder structure",
    noStructure: "Select a structure in the Builder.",
    preset: "Parameters",
    timeout: "Time limit (s)",
    preflight: "Preflight",
    run: "Start calculation",
    runDisabled: "Requirements pending: check availability and the preflight.",
    cancel: "Cancel",
    cancelDone: "Cancellation confirmed: no processes of this run remain.",
    cancelFailed: "Cleanup could not be confirmed. Check the processes before continuing.",
    state: "State",
    results: "Result",
    energies: "Energies (eV)",
    free: "Free energy (E − TS, includes smearing)",
    extrapolated: "Energy extrapolated to T = 0",
    smearing: "Smearing contribution (difference)",
    fermi: "Fermi level",
    electrons: "Valence electrons",
    iterations: "SCF iterations",
    scf: "SCF convergence",
    numerical: "Convergence with respect to cutoff and k-points: not evaluated for this run; see the convergence comparison.",
    validation: "Independent scientific validation: not performed",
    setups: "PAW data",
    logs: "Calculation record",
    recent: "Recent runs",
    none: "None yet.",
    load: "Load",
    error: "Error",
    wall: "Run time (s)",
    perAtom: "Extrapolated energy per atom",
    kpointTitle: "k-point mesh",
    kpointPolicy: "Mesh type",
    kpointGamma: "Γ-centred (default)",
    kpointMp: "Monkhorst–Pack",
    evidence: "Evidence",
    evidenceNote: "The calculation state and the evidence are independent: “completed” does not mean “finalized”.",
    kpointRow: "k-point mesh",
    kpointIrreducible: "Irreducible points computed",
    kpointContainsGamma: "The mesh includes Γ",
    cutoffRow: "Plane-wave cutoff (eV)",
    maxMemory: "Peak memory (RSS, MiB)",
    yes: "yes",
    no: "no",
    logMatches: "The final record matches the one stored in the result",
    logDiffers: "The final record differs from the one stored in the result (see the evidence)",
  },
} as const;

const FIELD_LABELS: Record<PresetField, { es: string; en: string }> = {
  ecut_ev: { es: "Cutoff de onda plana (eV)", en: "Plane-wave cutoff (eV)" },
  kpts_per_axis: { es: "Malla k por eje", en: "k-grid per axis" },
  smearing_ev: { es: "Smearing Fermi-Dirac (eV)", en: "Fermi-Dirac smearing (eV)" },
  scf_energy_tolerance_ev: { es: "Criterio SCF (eV por electrón de valencia)", en: "SCF criterion (eV per valence electron)" },
  max_scf_iterations: { es: "Iteraciones SCF máximas", en: "Maximum SCF iterations" },
};

const TERMINAL_MESSAGE: Record<string, { es: string; en: string }> = {
  completed: { es: "Completado. El SCF convergió.", en: "Completed. The SCF converged." },
  not_converged: { es: "No convergido: el SCF no alcanzó el criterio dentro del límite.", en: "Not converged: the SCF did not reach the criterion within its limit." },
  error: { es: "Fallido: revise el registro del cálculo.", en: "Failed: check the calculation record." },
  timeout: { es: "Tiempo agotado: el proceso fue terminado.", en: "Time limit reached: the process was terminated." },
  cancelled: { es: "Cancelado por el usuario.", en: "Cancelled by the user." },
};

/** Tauri rejects with a plain string; Error objects come from the browser. Show the backend's own message. */
function messageOf(error: unknown, fallback: string): string {
  if (typeof error === "string" && error.trim().length > 0) return error;
  return errorMessage(error, fallback);
}

/** A missing value is shown as «no disponible», never as a guessed number. */
function formatNumber(value: number | null | undefined, digits: number, unavailable = "—"): string {
  return value === null || value === undefined || !Number.isFinite(value) ? unavailable : value.toFixed(digits);
}

export function GpawStaticPanel({ language, structure, onLoadExample }: Props) {
  const t = TEXT[language];
  const desktop = isDesktopHost();
  const [detection, setDetection] = useState<GpawDetection | null>(null);
  const [detectError, setDetectError] = useState<string | null>(null);
  const [values, setValues] = useState<Record<PresetField, number>>({ ...GPAW_DEFAULT_PRESET_VALUES });
  const [origin, setOrigin] = useState<RunOrigin | null>(null);
  const [kpointPolicy, setKpointPolicy] = useState<GpawKpointPolicy>(GPAW_DEFAULT_KPOINT_POLICY);
  const [timeoutS, setTimeoutS] = useState(60);
  const [runId, setRunId] = useState<string | null>(null);
  const [status, setStatus] = useState<GpawRunStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [cancelClean, setCancelClean] = useState<boolean | null>(null);
  const [history, setHistory] = useState<Array<Record<string, unknown>>>([]);
  const pollRef = useRef<number | null>(null);

  const preflight = useMemo(() => preflightStructure(structure), [structure]);
  const presetCheck = useMemo(() => validatePreset(values, kpointPolicy), [values, kpointPolicy]);
  const meshDescription = describeKpointMesh(kpointPolicy, values.kpts_per_axis, language);
  const engineReady = detection?.status === "detected" || detection?.status === "available";
  // A run is active from the moment it is accepted until it reaches a terminal state, even before its first status.
  const active = !!runId && (!status || !isTerminalGpawState(status.state));
  const canStart = desktop && engineReady && !!preflight.input && !!presetCheck.preset && !busy && !active;

  useEffect(() => {
    if (!desktop) return;
    listGpawRuns().then((records) => setHistory(records)).catch(() => setHistory([]));
  }, [desktop]);

  const errorLabel = t.error;

  useEffect(() => {
    if (!runId || !desktop) return undefined;
    let cancelled = false;
    const poll = async () => {
      try {
        const response = await gpawRunStatus(runId);
        if (cancelled) return;
        setStatus(response);
        if (isTerminalGpawState(response.state) && pollRef.current !== null) {
          window.clearInterval(pollRef.current);
          pollRef.current = null;
        }
      } catch (error) {
        if (!cancelled) setMessage(messageOf(error, errorLabel));
      }
    };
    void poll();
    pollRef.current = window.setInterval(() => void poll(), 2000);
    return () => {
      cancelled = true;
      if (pollRef.current !== null) window.clearInterval(pollRef.current);
      pollRef.current = null;
    };
  }, [runId, desktop, errorLabel]);

  const checkDetection = async () => {
    setDetectError(null);
    setBusy(true);
    try {
      const response = await detectGpaw();
      setDetection(response.detection);
    } catch (error) {
      setDetection(null);
      setDetectError(messageOf(error, t.error));
    } finally {
      setBusy(false);
    }
  };

  const start = async () => {
    if (!preflight.input || !presetCheck.preset) return;
    setBusy(true);
    setMessage(null);
    setCancelClean(null);
    try {
      const accepted = await startGpawStatic(preflight.input, presetCheck.preset, timeoutS);
      const id = String((accepted as { run_id?: unknown }).run_id ?? "");
      setRunId(id);
      setStatus(null);
      setOrigin(null);
      setHistory(await listGpawRuns().catch(() => []));
    } catch (error) {
      setMessage(messageOf(error, t.error));
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (!runId) return;
    setBusy(true);
    try {
      const response = await cancelGpawRun(runId);
      setCancelClean(response.clean === true);
    } catch (error) {
      setCancelClean(false);
      setMessage(messageOf(error, t.error));
    } finally {
      setBusy(false);
    }
  };

  const openRecord = async (id: string) => {
    setMessage(null);
    setCancelClean(null);
    try {
      const record = await loadGpawRun(id);
      setOrigin(originFromRecord(record));
      setRunId(String(record.run_id ?? id));
    } catch (error) {
      setMessage(messageOf(error, t.error));
    }
  };

  const result = status?.result ?? null;
  const summary = status ? summarizeRun(status, origin) : null;
  const cleanupClean = status?.cleanup?.clean === true;
  const policyLabel = summary?.kpointPolicy === "monkhorst-pack" ? t.kpointMp : t.kpointGamma;
  const na = language === "es" ? "no disponible" : "not available";
  const meshSize = summary?.kpointsPerAxis ?? null;

  return (
    <section className="engine-gpaw" aria-labelledby="gpaw-title">
      <h3 id="gpaw-title">{t.title}</h3>
      <p className="engine-caveat">{t.lead}</p>
      <div className="engine-pilot-controls">
        {!structure && onLoadExample && <button className="button button-secondary" type="button" onClick={onLoadExample}>{t.loadExample}</button>}
      </div>
      {!desktop && <p className="inline-notice amber" role="note">{t.desktopOnly}</p>}

      <h4>{t.detect}</h4>
      <button className="button button-secondary" type="button" onClick={checkDetection} disabled={!desktop || busy}>
        {t.detect}
      </button>
      {!detection && !detectError && <p className="muted-line">{t.detectPending}</p>}
      {detectError && <p className="engine-error" role="alert">{localizeEngineError(detectError, language)}</p>}
      {detection && (
        <div className="engine-gpaw-detection" aria-live="polite">
          <p><strong>{engineReady ? t.detected : `${t.notReady}: ${detection.message}`}</strong></p>
          <p className="muted-line">{t.versions}: GPAW {detection.gpaw_version ?? "—"} · ASE {detection.ase_version ?? "—"} · Python {detection.python_version ?? "—"}</p>
          {detection.missing_paw.length > 0 && <p className="engine-error">{t.missingPaw}: {detection.missing_paw.join(", ")}</p>}
        </div>
      )}

      <h4>{t.structure}</h4>
      {!structure
        ? <p className="muted-line">{t.noStructure}</p>
        : <p className="muted-line">{structure.name} · {structure.sites.length} {language === "es" ? "átomos" : "atoms"}</p>}

      <h4>{t.preset}</h4>
      <div className="engine-gpaw-fields">
        {(Object.keys(GPAW_PRESET_LIMITS) as PresetField[]).map((field) => {
          const limit = GPAW_PRESET_LIMITS[field];
          const error = presetCheck.errors[field];
          const id = `gpaw-${field}`;
          return (
            <div key={field} className="engine-gpaw-field">
              <label htmlFor={id}>{FIELD_LABELS[field][language]}</label>
              <input
                id={id}
                type="number"
                inputMode="decimal"
                step="any"
                min={limit.min}
                max={limit.max}
                value={Number.isFinite(values[field]) ? values[field] : ""}
                aria-invalid={error ? true : undefined}
                aria-describedby={`${id}-help`}
                onChange={(event) => setValues({ ...values, [field]: event.currentTarget.valueAsNumber })}
                disabled={!desktop || busy || active}
              />
              <small id={`${id}-help`}>{error ?? `${limit.min} – ${limit.max} ${limit.unit}`}</small>
            </div>
          );
        })}
        <div className="engine-gpaw-field">
          <label htmlFor="gpaw-kpoint-policy">{t.kpointPolicy}</label>
          <select id="gpaw-kpoint-policy" value={kpointPolicy} aria-describedby="gpaw-kpoint-policy-help"
            onChange={(event) => setKpointPolicy(event.currentTarget.value as GpawKpointPolicy)} disabled={!desktop || busy || active}>
            {GPAW_KPOINT_POLICIES.map((policy) => (
              <option key={policy} value={policy}>{policy === "gamma" ? t.kpointGamma : t.kpointMp}</option>
            ))}
          </select>
          <small id="gpaw-kpoint-policy-help" data-testid="gpaw-kpoint-meaning">
            {meshDescription.title}. {meshDescription.meaning} {meshDescription.fullMesh}
          </small>
        </div>
        <div className="engine-gpaw-field">
          <label htmlFor="gpaw-timeout">{t.timeout}</label>
          <input id="gpaw-timeout" type="number" min={1} max={GPAW_MAX_TIMEOUT_S} value={timeoutS}
            onChange={(event) => setTimeoutS(event.currentTarget.valueAsNumber)} disabled={!desktop || busy || active} />
          <small data-testid="gpaw-timeout-applied" aria-live="polite">{language === "es" ? "Se enviará" : "Will send"}: {Number.isFinite(timeoutS) ? timeoutS : "—"} s · 1 – {GPAW_MAX_TIMEOUT_S} s</small>
        </div>
      </div>

      <h4>{t.preflight}</h4>
      <ul className="engine-preflight" aria-label={t.preflight}>
        {preflight.checks.map((check) => (
          <li key={check.id}><strong>{check.ok ? "✓" : "✗"}</strong> {check.message}</li>
        ))}
        {!presetCheck.preset && <li><strong>✗</strong> {Object.values(presetCheck.errors).filter(Boolean).join(" ")}</li>}
      </ul>

      <div className="engine-pilot-controls">
        <button className="button button-primary" type="button" onClick={start} disabled={!canStart}>{t.run}</button>
        <button className="button button-secondary" type="button" onClick={cancel} disabled={!active || busy}>{t.cancel}</button>
      </div>
      {!canStart && !active && <p className="muted-line">{t.runDisabled}</p>}
      {message && <p className="engine-error" role="alert">{localizeEngineError(message, language)}</p>}

      {status && (
        <>
          <h4>{t.state}</h4>
          <p role="status" aria-live="polite">
            <strong>{status.state}</strong>
            {TERMINAL_MESSAGE[status.state]?.[language] ? ` · ${TERMINAL_MESSAGE[status.state]?.[language]}` : ""}
            {status.reconciled ? ` · ${language === "es" ? "conciliado tras perder el lanzador" : "reconciled after the launcher was lost"}` : ""}
          </p>
          {cancelClean === true && <p role="status">{t.cancelDone}</p>}
          {cancelClean === false && <p className="engine-error" role="alert">{t.cancelFailed}</p>}
          {isTerminalGpawState(status.state) && (
            <p className="muted-line">
              {language === "es" ? "Limpieza" : "Cleanup"}: {cleanupClean ? "✓" : "✗"} · {language === "es" ? "procesos vivos" : "live processes"}: {status.live_processes}
            </p>
          )}
          {isTerminalGpawState(status.state) && summary && (
            <p className="muted-line" data-testid="gpaw-evidence">
              <strong>{t.evidence}:</strong> {evidenceClassLabel(classifyEvidence(summary), language)}. {t.evidenceNote}
            </p>
          )}
        </>
      )}

      {result && (
        <>
          <h4>{t.results}</h4>
          <table className="engine-gpaw-results" aria-label={t.energies}>
            <caption>{t.energies}</caption>
            <tbody>
              <tr><th scope="row">{t.extrapolated}</th><td className="value-cell" data-testid="gpaw-result-extrapolated">{formatNumber(result.energy_extrapolated_t0_ev, 6, na)} eV</td></tr>
              <tr><th scope="row">{t.perAtom}</th><td className="value-cell" data-testid="gpaw-result-per-atom">{formatNumber(summary?.energyPerAtomEv ?? null, 6, na)} eV/{language === "es" ? "átomo" : "atom"}{summary?.atoms ? ` (${summary.atoms} ${language === "es" ? "átomos" : "atoms"})` : ""}</td></tr>
              <tr><th scope="row">{t.free}</th><td className="value-cell">{formatNumber(result.energy_free_ev, 6, na)} eV</td></tr>
              <tr><th scope="row">{t.smearing}</th><td className="value-cell">{formatNumber(result.smearing_contribution_ev, 6, na)} eV</td></tr>
              <tr><th scope="row">{t.fermi}</th><td className="value-cell">{formatNumber(result.fermi_level_ev, 4, na)} eV</td></tr>
              <tr><th scope="row">{t.electrons}</th><td className="value-cell">{formatNumber(result.valence_electrons, 1, na)}</td></tr>
              <tr><th scope="row">{t.iterations}</th><td className="value-cell">{result.iterations ?? na}</td></tr>
              <tr><th scope="row">{t.scf}</th><td>{result.scf_converged === true ? (language === "es" ? "Convergido" : "Converged") : (language === "es" ? "No convergido" : "Not converged")}</td></tr>
              <tr><th scope="row">{t.cutoffRow}</th><td className="value-cell" data-testid="gpaw-result-cutoff">{formatNumber(summary?.ecutEv ?? null, 0, na)} eV</td></tr>
              <tr><th scope="row">{t.kpointRow}</th><td data-testid="gpaw-result-kpoints">{summary?.kpointPolicy ? policyLabel : na} · {meshSize === null ? na : `${meshSize}×${meshSize}×${meshSize}`}</td></tr>
              <tr><th scope="row">{t.kpointIrreducible}</th><td>{result.irreducible_points ?? na} / {result.full_mesh_points ?? na}</td></tr>
              <tr><th scope="row">{t.kpointContainsGamma}</th><td>{result.contains_gamma === true ? t.yes : result.contains_gamma === false ? t.no : na}</td></tr>
              <tr><th scope="row">{t.wall}</th><td className="value-cell" data-testid="gpaw-result-runtime">{formatNumber(result.wall_seconds, 2, na)} s</td></tr>
              <tr><th scope="row">{t.maxMemory}</th><td className="value-cell" data-testid="gpaw-result-memory">{formatNumber(summary?.maxMemoryMb ?? null, 1, na)}{summary?.maxMemoryMb === null || summary?.maxMemoryMb === undefined ? "" : " MiB"}</td></tr>
            </tbody>
          </table>
          <p className="engine-caveat">{t.numerical}</p>
          <p className="engine-caveat">{t.validation}</p>
          <p className="muted-line">GPAW {result.engine?.version} · ASE {result.ase_version} · Python {result.python}</p>
          {result.setups?.length > 0 && (
            <>
              <h4>{t.setups}</h4>
              <ul className="engine-preflight">
                {result.setups.map((setup) => (
                  <li key={setup.element}>{setup.element}: {setup.file.split("/").pop()} · SHA-256 {setup.sha256.slice(0, 16)}…</li>
                ))}
              </ul>
            </>
          )}
          <h4>{t.logs}</h4>
          <p className="muted-line">{status?.run_dir}{result.log_sha256 ? ` · gpaw.txt SHA-256 ${result.log_sha256.slice(0, 16)}…` : ""}</p>
          {summary?.logMatches === true && <p className="muted-line">{t.logMatches}</p>}
          {summary?.logMatches === false && <p className="engine-error">{t.logDiffers}</p>}
        </>
      )}

      <h4>{t.recent}</h4>
      {history.length === 0
        ? <p className="muted-line">{t.none}</p>
        : (
          <ul className="engine-preflight">
            {history.slice(0, 20).map((record) => (
              <li key={String(record.run_id)}>
                <button className="button button-secondary" type="button" onClick={() => openRecord(String(record.run_id))} disabled={busy}>
                  {t.load}: {String(record.run_id)} · {String(record.state ?? "—")}
                </button>
              </li>
            ))}
          </ul>
        )}
      <EngineSettingsPanel language={language} desktop={desktop} />
      <GpawConvergenceView language={language} desktop={desktop} />
      <ScientificStudiesView language={language} desktop={desktop} />
    </section>
  );
}
