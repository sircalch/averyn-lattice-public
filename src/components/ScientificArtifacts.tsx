import { useState } from "react";
import { COVERAGE_TEXT, parseElectronicDiagnostic, diagnosticSummary, AL_VALENCE_ELECTRONS, DISCRETE_WARNING_ES, DISCRETE_WARNING_EN, type ElectronicDiagnostic } from "../core/electronicDiagnostic";
import { INTEGRITY_TEXT, exportGpawArtifact, textOf, type LoadedArtifact, type ArtifactRecord } from "../core/gpawStudies";
import { errorMessage } from "../core/errorMessage";

/** Saves the verified artifact through the native dialog and reports the outcome in words, with the hash prefix. */
async function exportArtifact(artifact: LoadedArtifact, language: Language): Promise<string> {
  try {
    const outcome = await exportGpawArtifact(artifact.study, artifact.name);
    if (outcome.status === "cancelled") return language === "es" ? "Exportación cancelada. No se escribió ningún archivo." : "Export cancelled. No file was written.";
    return language === "es"
      ? `Archivo guardado: ${outcome.bytes} B · SHA-256 ${outcome.sha256.slice(0, 16)}…`
      : `File saved: ${outcome.bytes} B · SHA-256 ${outcome.sha256.slice(0, 16)}…`;
  } catch (error) {
    return errorMessage(error, String(error));
  }
}

type Language = "es" | "en";

const TEXT = {
  es: {
    integrity: "Integridad verificada: los bytes coinciden con el SHA-256 registrado al exportar.",
    study: "Estudio",
    bytes: "Tamaño",
    run: "Ejecución",
    coverage: "Cobertura",
    copy: "Copiar",
    copied: "Copiado",
    exportFile: "Exportar archivo",
    openDiagnostic: "Abrir diagnóstico",
    fermi: "Nivel de Fermi, eV",
    counted: "Electrones contabilizados",
    valence: "Electrones de valencia (Al, PAW)",
    match: "Coinciden",
    mismatch: "No coinciden: revisar",
    kPoints: "Puntos k irreducibles",
    weight: "Peso",
    electrons: "Electrones",
    share: "Fracción del total",
    nearFermi: "Estados a menos de 0,5 eV de E_F",
    partial: "Estados parcialmente ocupados (0,01 < f < 0,99)",
    band: "Banda",
    eigen: "Autovalor, eV",
    delta: "Δ E_F, eV",
    occ: "Ocupación f",
    noDiagnostic: "Este run no tiene diagnóstico electrónico guardado. No se genera ninguno.",
    unit: "Unidades: eV (energías y niveles), electrones (contabilidad), pesos adimensionales.",
    run_: "Run",
  },
  en: {
    integrity: "Integrity verified: the bytes match the SHA-256 recorded at export.",
    study: "Study",
    bytes: "Size",
    run: "Run",
    coverage: "Coverage",
    copy: "Copy",
    copied: "Copied",
    exportFile: "Export file",
    openDiagnostic: "Open diagnostic",
    fermi: "Fermi level, eV",
    counted: "Electrons counted",
    valence: "Valence electrons (Al, PAW)",
    match: "Match",
    mismatch: "Mismatch: review",
    kPoints: "Irreducible k points",
    weight: "Weight",
    electrons: "Electrons",
    share: "Share of total",
    nearFermi: "States within 0.5 eV of E_F",
    partial: "Partially occupied states (0.01 < f < 0.99)",
    band: "Band",
    eigen: "Eigenvalue, eV",
    delta: "Δ E_F, eV",
    occ: "Occupation f",
    noDiagnostic: "This run has no electronic diagnostic recorded. None is generated.",
    unit: "Units: eV (energies and levels), electrons (counts), dimensionless weights.",
    run_: "Run",
  },
} as const;

/** Base64 of a byte array, built in chunks so a large figure never overflows the call stack. */
export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Saves the exact bytes of an artifact through the browser. The bytes are the verified ones; no path is involved. */
export function saveBytes(name: string, bytes: Uint8Array, mime: string) {
  const blob = new Blob([bytes.slice().buffer], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

function Provenance({ artifact, language }: { artifact: ArtifactRecord; language: Language }) {
  const t = TEXT[language];
  return (
    <dl className="study-provenance">
      <dt>{t.study}</dt><dd><code>{artifact.study}</code></dd>
      {artifact.run_id ? (<><dt>{t.run}</dt><dd><code>{artifact.run_id}</code></dd></>) : null}
      <dt>{t.bytes}</dt><dd>{artifact.bytes} B · SHA-256 <code>{artifact.sha256.slice(0, 16)}…</code></dd>
      {artifact.coverage ? (<><dt>{t.coverage}</dt><dd>{COVERAGE_TEXT[artifact.coverage][language]}</dd></>) : null}
    </dl>
  );
}

/** A PNG or an SVG shown as an image. An SVG inside <img> cannot run scripts; the Rust side also refused active content. */
function ExportButton({ artifact, language, label }: { artifact: LoadedArtifact; language: Language; label: string }) {
  const [report, setReport] = useState<string | null>(null);
  return (
    <>
      <button
        className="button button-secondary"
        type="button"
        onClick={async () => setReport(await exportArtifact(artifact, language))}
      >
        {label}
      </button>
      {report && <p role="status" className="muted-line">{report}</p>}
    </>
  );
}

export function FigureViewer({ artifact, language }: { artifact: LoadedArtifact; language: Language }) {
  const t = TEXT[language];
  const src = `data:${artifact.mime};base64,${toBase64(artifact.data)}`;
  return (
    <figure className="study-figure" data-testid="study-figure" data-artifact={artifact.name}>
      <figcaption>{artifact.title}</figcaption>
      <img src={src} alt={artifact.title} style={{ maxWidth: "100%", height: "auto", background: "#fff" }} />
      <p className="muted-line">{t.unit}</p>
      <p className="study-integrity study-integrity-verified">{t.integrity}</p>
      <Provenance artifact={artifact} language={language} />
      <ExportButton artifact={artifact} language={language} label={t.exportFile} />
    </figure>
  );
}

/** A Markdown or text report, shown as plain text. HTML inside it is shown as text and never rendered. */
export function ReportViewer({ artifact, language }: { artifact: LoadedArtifact; language: Language }) {
  const t = TEXT[language];
  const [copied, setCopied] = useState(false);
  const text = textOf(artifact);
  return (
    <section className="study-report" data-testid="study-report" data-artifact={artifact.name}>
      <h5>{artifact.title}</h5>
      <Provenance artifact={artifact} language={language} />
      <div className="study-report-actions">
        <button className="button button-secondary" type="button" onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
          } catch {
            setCopied(false);
          }
        }}>{copied ? t.copied : t.copy}</button>
        <ExportButton artifact={artifact} language={language} label={t.exportFile} />
      </div>
      <pre className="study-report-text" tabIndex={0}>{text}</pre>
    </section>
  );
}

/** One electronic diagnostic, linked to its run and to the coverage the manifest gives it. */
export function DiagnosticViewer({ artifact, language }: { artifact: LoadedArtifact; language: Language }) {
  const t = TEXT[language];
  let diagnostic: ElectronicDiagnostic;
  try {
    diagnostic = parseElectronicDiagnostic(JSON.parse(textOf(artifact)));
  } catch (error) {
    return <p className="engine-error" role="alert">{errorMessage(error, String(error))}</p>;
  }
  const summary = diagnosticSummary(diagnostic, { valenceElectrons: AL_VALENCE_ELECTRONS, windowEv: 0.5 });
  const warning = language === "es" ? DISCRETE_WARNING_ES : DISCRETE_WARNING_EN;
  return (
    <section className="study-diagnostic" data-testid="study-diagnostic" data-run={artifact.run_id ?? ""}>
      <h5>{artifact.title}</h5>
      <Provenance artifact={artifact} language={language} />
      <p className="muted-line">{t.unit}</p>
      <p className="study-status"><strong>{warning}</strong></p>
      <table className="engine-gpaw-results" aria-label={t.fermi}>
        <tbody>
          <tr><th scope="row">{t.fermi}</th><td className="value-cell">{summary.fermiEv.toFixed(6)}</td></tr>
          <tr><th scope="row">{t.counted}</th><td className="value-cell">{summary.electronsCounted.toFixed(6)}</td></tr>
          <tr><th scope="row">{t.valence}</th><td className="value-cell">{summary.valenceElectrons ?? "—"}</td></tr>
          <tr><th scope="row">{summary.electronsMatch ? t.match : t.mismatch}</th><td>{summary.maxElectronDeviation.toExponential(2)}</td></tr>
        </tbody>
      </table>
      <h5>{t.kPoints}</h5>
      <table className="engine-gpaw-results" aria-label={t.kPoints}>
        <thead><tr><th scope="col">k</th><th scope="col">kx, ky, kz</th><th scope="col">{t.weight}</th><th scope="col">{t.electrons}</th><th scope="col">{t.share}</th></tr></thead>
        <tbody>
          {summary.kPoints.map((k) => (
            <tr key={k.index}>
              <td>{k.index}</td>
              <td><code>{k.coordinates.map((c) => c.toFixed(4)).join(", ")}</code></td>
              <td className="value-cell">{k.weight.toFixed(6)}</td>
              <td className="value-cell">{k.electrons.toFixed(6)}</td>
              <td className="value-cell">{(k.share * 100).toFixed(2)} %</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h5>{t.nearFermi}</h5>
      <table className="engine-gpaw-results" aria-label={t.nearFermi}>
        <thead><tr><th scope="col">k</th><th scope="col">{t.band}</th><th scope="col">{t.eigen}</th><th scope="col">{t.delta}</th><th scope="col">{t.occ}</th></tr></thead>
        <tbody>
          {summary.nearFermi.map((s) => (
            <tr key={`${s.k}-${s.band}`}>
              <td>{s.k}</td><td>{s.band}</td>
              <td className="value-cell">{s.eigenvalueEv.toFixed(6)}</td>
              <td className="value-cell">{s.deltaEv >= 0 ? "+" : ""}{s.deltaEv.toExponential(3)}</td>
              <td className="value-cell">{s.occupation.toFixed(6)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h5>{t.partial}</h5>
      <table className="engine-gpaw-results" aria-label={t.partial}>
        <thead><tr><th scope="col">k</th><th scope="col">{t.band}</th><th scope="col">{t.eigen}</th><th scope="col">{t.occ}</th></tr></thead>
        <tbody>
          {summary.partiallyOccupied.map((s) => (
            <tr key={`${s.k}-${s.band}`}>
              <td>{s.k}</td><td>{s.band}</td>
              <td className="value-cell">{s.eigenvalueEv.toFixed(6)}</td>
              <td className="value-cell">{s.occupation.toFixed(6)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted-line">{INTEGRITY_TEXT.verified[language]}</p>
    </section>
  );
}

/** The run's own record: parameters, energies, Fermi level, SCF, resources, manifest and provenance. */
export function RunDetail({ run, language }: { run: Record<string, string | number | boolean | null | undefined>; language: Language }) {
  const t = TEXT[language];
  const rows = Object.entries(run).filter(([, value]) => value !== undefined);
  return (
    <section className="study-run" data-testid="study-run" data-run={String(run.run_id ?? "")}>
      <h5>{t.run_}: <code>{String(run.run_id ?? "—")}</code></h5>
      <table className="engine-gpaw-results" aria-label={t.run_}>
        <tbody>
          {rows.map(([key, value]) => (
            <tr key={key}><th scope="row">{key}</th><td className="value-cell">{value === null ? "—" : String(value)}</td></tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
