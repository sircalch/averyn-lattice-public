// Electronic diagnostic of one GPAW run (electronic_diagnostics.json, schema averyn.dft-electronic-diagnostics/1).
// Pure functions: parse, validate and summarise. The values are the ones the run recorded; nothing is invented here.
//
// The data are a discrete set of eigenstates at the k points of the irreducible mesh, with occupations and weights. They are
// NOT a density of states: a histogram of these states is not a converged DOS, and this module never presents it as one.

export const DIAGNOSTIC_SCHEMA = "averyn.dft-electronic-diagnostics/1";

export type ElectronicDiagnostic = {
  schema: typeof DIAGNOSTIC_SCHEMA;
  convention: string;
  ibz_k_points: number[][];
  bands: number;
  eigenvalues_ev: number[][];
  raw_occupations: number[][];
  summary: {
    checks: Record<string, unknown>;
    electrons_total: number;
    fermi_ev: number;
    partially_occupied: Array<{ band: number; eigenvalue_ev: number; k_index: number; occupation: number }>;
    per_k: Array<{ electrons: number; k_index: number; occupied_bands: number; weight: number }>;
  };
};

/** How the diagnostic is covered: by the run's own manifest, or by a supplement that the manifest does not list. */
export type DiagnosticCoverage = "original_manifest" | "external_supplement" | "unverified";

export const COVERAGE_TEXT: Record<DiagnosticCoverage, { es: string; en: string }> = {
  original_manifest: {
    es: "Cubierto por el manifiesto original del run (verificado)",
    en: "Covered by the run's original manifest (verified)",
  },
  external_supplement: {
    es: "Suplemento externo: el manifiesto del run no lo lista",
    en: "External supplement: the run's manifest does not list it",
  },
  unverified: { es: "No verificado", en: "Not verified" },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Validates the shape and the internal consistency of the file. Throws with the first problem; never returns a partial. */
export function parseElectronicDiagnostic(raw: unknown): ElectronicDiagnostic {
  if (!isRecord(raw)) throw new Error("diagnostic is not an object");
  if (raw.schema !== DIAGNOSTIC_SCHEMA) throw new Error("diagnostic has an unknown schema");
  if (!Array.isArray(raw.ibz_k_points) || !raw.ibz_k_points.every((k) => Array.isArray(k) && k.length === 3 && k.every(finite))) {
    throw new Error("diagnostic k points are not three finite coordinates each");
  }
  const bands = raw.bands;
  if (typeof bands !== "number" || !Number.isInteger(bands) || bands <= 0) throw new Error("diagnostic band count is invalid");
  const eig = raw.eigenvalues_ev;
  const occ = raw.raw_occupations;
  const nk = raw.ibz_k_points.length;
  if (!Array.isArray(eig) || eig.length !== nk || !eig.every((row) => Array.isArray(row) && row.length === bands && row.every(finite))) {
    throw new Error("diagnostic eigenvalues do not match the k points and bands");
  }
  if (!Array.isArray(occ) || occ.length !== nk || !occ.every((row) => Array.isArray(row) && row.length === bands && row.every(finite))) {
    throw new Error("diagnostic occupations do not match the k points and bands");
  }
  const summary = raw.summary;
  if (!isRecord(summary) || !finite(summary.electrons_total) || !finite(summary.fermi_ev)) {
    throw new Error("diagnostic summary has no electron count or Fermi level");
  }
  if (!Array.isArray(summary.per_k) || summary.per_k.length !== nk) throw new Error("diagnostic per-k summary does not match the k points");
  if (!Array.isArray(summary.partially_occupied)) throw new Error("diagnostic partially occupied list is missing");
  return raw as unknown as ElectronicDiagnostic;
}

export type DiagnosticSummary = {
  fermiEv: number;
  electronsCounted: number;
  valenceElectrons: number | null;
  /** True when the counted electrons equal the valence count within 1e-6. Null when the valence count is not given. */
  electronsMatch: boolean | null;
  kPoints: Array<{ index: number; coordinates: number[]; weight: number; electrons: number; share: number }>;
  nearFermi: Array<{ k: number; band: number; eigenvalueEv: number; deltaEv: number; occupation: number }>;
  partiallyOccupied: Array<{ k: number; band: number; eigenvalueEv: number; occupation: number }>;
  /** Electrons recomputed from weight x 2 x sum(occupations); compared with the file's per-k electrons. */
  maxElectronDeviation: number;
  discreteWarning: string;
};

export const DISCRETE_WARNING_EN = "These are discrete eigenstates at the irreducible k points. They are not a density of states and are not a converged DOS.";
export const DISCRETE_WARNING_ES = "Son estados discretos en los puntos k irreducibles. No son una densidad de estados y no son una DOS convergida.";

/** Summary of the diagnostic for the viewer. `windowEv` selects the eigenstates close to E_F. */
export function diagnosticSummary(d: ElectronicDiagnostic, options: { valenceElectrons?: number | null; windowEv?: number } = {}): DiagnosticSummary {
  const windowEv = options.windowEv ?? 0.5;
  const fermi = d.summary.fermi_ev;
  const perK = d.raw_occupations.map((row, k) => {
    const weight = d.summary.per_k[k]?.weight ?? 0;
    return { k, weight, electrons: 2 * weight * row.reduce((a, b) => a + b, 0), occupations: row };
  });
  const counted = d.summary.electrons_total;
  const valence = options.valenceElectrons ?? null;
  let maxDeviation = 0;
  perK.forEach((entry, k) => {
    const filed = d.summary.per_k[k]?.electrons;
    if (finite(filed)) maxDeviation = Math.max(maxDeviation, Math.abs(entry.electrons - filed));
  });
  const nearFermi: DiagnosticSummary["nearFermi"] = [];
  d.eigenvalues_ev.forEach((row, k) => {
    row.forEach((eigenvalue, band) => {
      const delta = eigenvalue - fermi;
      if (Math.abs(delta) <= windowEv) {
        nearFermi.push({ k, band, eigenvalueEv: eigenvalue, deltaEv: delta, occupation: d.raw_occupations[k]?.[band] ?? 0 });
      }
    });
  });
  const partially = d.raw_occupations.flatMap((row, k) =>
    row
      .map((occupation, band) => ({ k, band, occupation, eigenvalueEv: d.eigenvalues_ev[k]?.[band] ?? 0 }))
      .filter((state) => state.occupation > 0.01 && state.occupation < 0.99),
  );
  return {
    fermiEv: fermi,
    electronsCounted: counted,
    valenceElectrons: valence,
    electronsMatch: valence === null ? null : Math.abs(counted - valence) < 1e-6,
    kPoints: d.ibz_k_points.map((coordinates, index) => ({
      index,
      coordinates,
      weight: d.summary.per_k[index]?.weight ?? 0,
      electrons: perK[index]?.electrons ?? 0,
      share: counted > 0 ? (perK[index]?.electrons ?? 0) / counted : 0,
    })),
    nearFermi,
    partiallyOccupied: partially,
    maxElectronDeviation: maxDeviation,
    discreteWarning: DISCRETE_WARNING_EN,
  };
}

/** Valence electrons of aluminium in the PAW setup used by the study (3 valence electrons). */
export const AL_VALENCE_ELECTRONS = 3;
