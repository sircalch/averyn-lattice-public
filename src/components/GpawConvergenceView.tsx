import { useState } from "react";
import { localizeEngineError } from "../core/engineMessages";
import {
  classifyEvidence,
  evidenceClassLabel,
  formatMevPerAtom,
  originFromRecord,
  type RunOrigin,
  convergenceVerdict,
  gpawRunStatus,
  listGpawRuns,
  summarizeRun,
  type ConvergencePoint,
  type GpawRunSummary,
} from "../core/gpawBridge";
import { groupConvergenceSeries, nonComparableRuns, type ConvergenceGroup, type ConvergenceSeries } from "../core/gpawConvergence";
import { plotSegments } from "../core/convergenceCore";
import { errorMessage } from "../core/errorMessage";

type Language = "es" | "en";
type Props = { language: Language; desktop: boolean };

// Each stored run is read with its own status call, one at a time. The view reads at most this many completed runs.
// The local index holds at most 200 records (MAX_INDEXED_RUNS in src-tauri/src/gpaw.rs). Each run is read with one status
// call, one at a time, so older series are never cut off by a smaller fixed window.
const CONVERGENCE_MAX_RUNS = 200;
const CONVERGENCE_TOLERANCE_LIMITS = { min: 0.01, max: 10 } as const;

const TEXT = {
  es: {
    title: "Convergencia · ejecuciones compatibles",
    lead: "Compara ejecuciones guardadas que solo difieren en la malla k o en el corte. Las diferencias se expresan en meV por átomo y solo describen el rango estudiado.",
    load: "Leer ejecuciones guardadas",
    loading: "Leyendo ejecuciones",
    none: "No hay ejecuciones completadas que se puedan comparar.",
    unreadable: "ejecuciones no se pudieron leer y se omiten",
    notComparable: "Ejecuciones no verificablemente comparables",
    missingData: "faltan",
    tolerance: "Tolerancia (meV por átomo)",
    toleranceError: "Introduzca un valor entre 0.01 y 10 meV por átomo.",
    kSeries: "Malla k, con corte fijo",
    cutoffSeries: "Corte, con malla k fija",
    criterion: "Criterio numérico",
    claimed: "Cumplido: los dos últimos pasos están dentro de la tolerancia y todos los puntos tienen SCF convergido. Vale solo dentro del rango estudiado.",
    notClaimed: "No demostrado: los dos últimos pasos no cumplen la tolerancia, o faltan puntos.",
    scfNote: "Algún punto no tiene SCF convergido: no sirve como evidencia numérica.",
    scfOnly: "La convergencia SCF de cada punto no es convergencia numérica respecto a k ni al corte.",
    columns: ["Valor", "E extrapolada T=0, eV", "eV/átomo", "Δ meV/átomo", "SCF", "Evidencia", "Ejecución"],
    policy: "Política",
    engine: "GPAW",
    atoms: "átomos",
    yes: "sí",
    no: "no",
    figure: "Energía por átomo frente al parámetro variado",
    steps: "Pasos",
  },
  en: {
    title: "Convergence · compatible runs",
    lead: "Compares stored runs that differ only in the k mesh or the cutoff. Differences are in meV per atom and describe only the range studied.",
    load: "Read stored runs",
    loading: "Reading runs",
    none: "No completed runs that can be compared.",
    unreadable: "runs could not be read and are skipped",
    notComparable: "Runs not verifiably comparable",
    missingData: "missing",
    tolerance: "Tolerance (meV per atom)",
    toleranceError: "Enter a value between 0.01 and 10 meV per atom.",
    kSeries: "k mesh, cutoff fixed",
    cutoffSeries: "Cutoff, k mesh fixed",
    criterion: "Numerical criterion",
    claimed: "Met: the last two steps are within the tolerance and every point has a converged SCF. Valid only within the range studied.",
    notClaimed: "Not demonstrated: the last two steps do not meet the tolerance, or points are missing.",
    scfNote: "Some point has an unconverged SCF: it is not numerical evidence.",
    scfOnly: "A converged SCF at each point is not numerical convergence with respect to k or the cutoff.",
    columns: ["Value", "E extrapolated T=0, eV", "eV/atom", "Δ meV/atom", "SCF", "Evidence", "Run"],
    policy: "Policy",
    engine: "GPAW",
    atoms: "atoms",
    yes: "yes",
    no: "no",
    figure: "Energy per atom against the varied parameter",
    steps: "Steps",
  },
} as const;

const POLICY_TITLE: Record<string, { es: string; en: string }> = {
  gamma: { es: "Γ-centrada", en: "Γ-centred" },
  "monkhorst-pack": { es: "Monkhorst–Pack", en: "Monkhorst–Pack" },
};

function messageOf(error: unknown, fallback: string): string {
  if (typeof error === "string" && error.trim().length > 0) return error;
  return errorMessage(error, fallback);
}

function fixedLabel(series: ConvergenceSeries, language: Language): string {
  if (series.fixedParameter === "ecutEv") return `${series.fixedValue} eV`;
  const size = series.fixedValue;
  return language === "es" ? `malla ${size}×${size}×${size}` : `${size}×${size}×${size} mesh`;
}

function valueLabel(series: ConvergenceSeries, value: number): string {
  if (series.variable === "ecutEv") return `${value} eV`;
  return `${value}×${value}×${value}`;
}

function SeriesBlock({ language, title, series, tolerance }: { language: Language; title: string; series: ConvergenceSeries; tolerance: number }) {
  const t = TEXT[language];
  const verdict = convergenceVerdict(series.points as ConvergencePoint[], series.variable, tolerance);
  const sorted = [...series.points].sort((a, b) => (a[series.variable] as number) - (b[series.variable] as number));
  const deltaByTo = new Map<number, number>(verdict.steps.map((step) => [step.to, step.deltaMevPerAtom] as [number, number]));
  const energies = sorted.map((point) => point.energyPerAtomEv as number);
  const xs = sorted.map((point) => point[series.variable] as number);
  const yMin = Math.min(...energies);
  const yMax = Math.max(...energies);
  const xMin = Math.min(...xs);
  const xMax = Math.max(...xs);
  const width = 500;
  const height = 200;
  const pad = { left: 70, right: 16, top: 14, bottom: 30 };
  const ySpan = yMax - yMin || 1e-6;
  const xSpan = xMax - xMin || 1;
  const xScale = (x: number) => pad.left + ((x - xMin) / xSpan) * (width - pad.left - pad.right);
  const yScale = (y: number) => pad.top + (1 - (y - yMin) / ySpan) * (height - pad.top - pad.bottom);
  // Segments come from the shared core: solid between consecutive values, dashed across an absent intermediate value.
  const energyAt = new Map<number, number>(sorted.map((point) => [point[series.variable] as number, point.energyPerAtomEv as number]));
  const segments = plotSegments(
    sorted.map((point) => ({ x: point[series.variable] as number, energyExtrapolatedEv: point.energyPerAtomEv as number, atoms: 1, scfConverged: null, runId: point.runId })),
    series.variable === "kpointsPerAxis",
  );
  const label = `${title} · ${fixedLabel(series, language)}`;
  return (
    <figure className="engine-relaxation-plot" data-testid="gpaw-convergence-series">
      <figcaption>{label}</figcaption>
      <svg viewBox={`0 0 ${width} ${height}`} width="100%" role="img" aria-label={`${label}; ${t.figure}`}>
        <line x1={pad.left} x2={pad.left} y1={pad.top} y2={height - pad.bottom} stroke="#8aa1a6" />
        <line x1={pad.left} x2={width - pad.right} y1={height - pad.bottom} y2={height - pad.bottom} stroke="#8aa1a6" />
        <text x={pad.left - 6} y={pad.top + 8} fontSize="12" textAnchor="end">{yMax.toFixed(5)}</text>
        <text x={pad.left - 6} y={height - pad.bottom} fontSize="12" textAnchor="end">{yMin.toFixed(5)}</text>
        {segments.solid.map(([a, b]) => (
          <line key={`s-${a}-${b}`} x1={xScale(a)} x2={xScale(b)} y1={yScale(energyAt.get(a) ?? 0)} y2={yScale(energyAt.get(b) ?? 0)} stroke="#2f6f9f" strokeWidth="1.5" />
        ))}
        {segments.dashed.map(([a, b]) => (
          <line key={`d-${a}-${b}`} x1={xScale(a)} x2={xScale(b)} y1={yScale(energyAt.get(a) ?? 0)} y2={yScale(energyAt.get(b) ?? 0)} stroke="#2f6f9f" strokeWidth="1.2" strokeDasharray="4 3" />
        ))}
        {sorted.map((point) => {
          const cx = xScale(point[series.variable] as number);
          const cy = yScale(point.energyPerAtomEv as number);
          return (
            <circle key={point.runId} cx={cx} cy={cy} r="4"
              fill={point.scfConverged === true ? "#2f6f9f" : "none"} stroke="#2f6f9f">
              <title>{`${valueLabel(series, point[series.variable] as number)}: ${(point.energyPerAtomEv as number).toFixed(9)} eV/atom`}</title>
            </circle>
          );
        })}
        {xs.map((x) => (
          <text key={x} x={xScale(x)} y={height - 10} fontSize="12" textAnchor="middle">{valueLabel(series, x)}</text>
        ))}
      </svg>
      <table className="engine-gpaw-results" aria-label={label}>
        <thead>
          <tr>{t.columns.map((column) => <th key={column} scope="col">{column}</th>)}</tr>
        </thead>
        <tbody>
          {sorted.map((point) => {
            const value = point[series.variable] as number;
            const delta = deltaByTo.get(value);
            return (
              <tr key={point.runId}>
                <td>{valueLabel(series, value)}</td>
                <td className="value-cell">{(point.energyExtrapolatedEv as number).toFixed(9)}</td>
                <td className="value-cell">{(point.energyPerAtomEv as number).toFixed(9)}</td>
                <td className="value-cell">{delta === undefined ? "—" : formatMevPerAtom(delta)}</td>
                <td>{point.scfConverged === true ? t.yes : t.no}</td>
                <td>{evidenceClassLabel(classifyEvidence(point), language)}</td>
                <td><code>{point.runId}</code></td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="engine-caveat" data-testid="gpaw-convergence-verdict">
        <strong>{t.criterion}: </strong>
        {verdict.claimed ? t.claimed : t.notClaimed}
        {!verdict.allScfConverged && <> {t.scfNote}</>}
      </p>
      <p className="muted-line">{t.scfOnly}</p>
    </figure>
  );
}

export function GpawConvergenceView({ language, desktop }: Props) {
  const t = TEXT[language];
  const [groups, setGroups] = useState<ConvergenceGroup[] | null>(null);
  const [notComparable, setNotComparable] = useState<Array<{ runId: string; missing: string[] }>>([]);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [unreadable, setUnreadable] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [toleranceText, setToleranceText] = useState("1");

  const tolerance = Number(toleranceText);
  const toleranceValid = toleranceText.trim() !== ""
    && Number.isFinite(tolerance)
    && tolerance >= CONVERGENCE_TOLERANCE_LIMITS.min
    && tolerance <= CONVERGENCE_TOLERANCE_LIMITS.max;

  const load = async () => {
    setError(null);
    setGroups(null);
    setLoading(true);
    try {
      const records = await listGpawRuns();
      // Provenance comes from the local index record. Records without it are read with no origin, never guessed.
      const origins = new Map<string, RunOrigin>(records.map((record) => [String(record.run_id), originFromRecord(record)]));
      const ids = records
        .filter((record) => record.state === "completed")
        .slice(0, CONVERGENCE_MAX_RUNS)
        .map((record) => String(record.run_id));
      const summaries: GpawRunSummary[] = [];
      let failures = 0;
      for (let index = 0; index < ids.length; index += 1) {
        setProgress({ done: index, total: ids.length });
        const id = ids[index];
        if (id === undefined) continue;
        try {
          summaries.push(summarizeRun(await gpawRunStatus(id), origins.get(id) ?? null));
        } catch {
          failures += 1;
        }
      }
      setProgress(null);
      setUnreadable(failures);
      setGroups(groupConvergenceSeries(summaries));
      setNotComparable(nonComparableRuns(summaries));
    } catch (caught) {
      setProgress(null);
      setError(messageOf(caught, t.none));
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="engine-gpaw-convergence" aria-labelledby="gpaw-convergence-title">
      <h4 id="gpaw-convergence-title">{t.title}</h4>
      <p className="engine-caveat">{t.lead}</p>
      <div className="engine-gpaw-field">
        <label htmlFor="gpaw-convergence-tolerance">{t.tolerance}</label>
        <input id="gpaw-convergence-tolerance" type="number" step="any" min={CONVERGENCE_TOLERANCE_LIMITS.min}
          max={CONVERGENCE_TOLERANCE_LIMITS.max} value={toleranceText} aria-invalid={toleranceValid ? undefined : true}
          onChange={(event) => setToleranceText(event.currentTarget.value)} />
        {!toleranceValid && <small role="alert">{t.toleranceError}</small>}
      </div>
      <button className="button button-secondary" type="button" onClick={load} disabled={!desktop || loading}>{t.load}</button>
      {progress && <p className="muted-line" aria-live="polite">{t.loading}: {progress.done} / {progress.total}</p>}
      {error && <p className="engine-error" role="alert">{localizeEngineError(error, language)}</p>}
      {groups !== null && unreadable > 0 && <p className="muted-line">{unreadable} {t.unreadable}</p>}
      {groups !== null && groups.length === 0 && <p className="muted-line">{t.none}</p>}
      {groups !== null && notComparable.length > 0 && (
        <div className="engine-convergence-group" data-testid="gpaw-not-comparable">
          <h5>{t.notComparable}: {notComparable.length}</h5>
          <ul className="engine-preflight">
            {notComparable.map((item) => (
              <li key={item.runId}><code>{item.runId}</code> · {t.missingData}: {item.missing.join(", ")}</li>
            ))}
          </ul>
        </div>
      )}
      {groups !== null && toleranceValid && groups.map((group) => {
        const policy = group.policy ? POLICY_TITLE[group.policy]?.[language] ?? group.policy : "—";
        return (
          <div key={group.key} className="engine-convergence-group">
            <h5>{t.policy}: {policy} · {t.engine} {group.engineVersion ?? "—"} · {group.atoms ?? "—"} {t.atoms}</h5>
            {group.kSeries && <SeriesBlock language={language} title={t.kSeries} series={group.kSeries} tolerance={tolerance} />}
            {group.cutoffSeries && <SeriesBlock language={language} title={t.cutoffSeries} series={group.cutoffSeries} tolerance={tolerance} />}
          </div>
        );
      })}
    </section>
  );
}
