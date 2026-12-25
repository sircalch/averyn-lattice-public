// Read-only navigation over a loaded scientific study: study → campaign → series → run → artefacts. Pure functions: they read
// the document the backend already returned and never compute or infer a missing value. A field absent from the document is
// reported as null, and the interface shows it as unavailable.
//
// Rules:
//   - The scientific detail is only offered when the study's integrity, as reported by the backend index, is "verified".
//     This module does not decide integrity; it receives it.
//   - A run is looked up only inside the series it was selected from, so a run's values cannot be attributed to another run.
//   - Artefact coverage comes from the document's own `coverage` field. A missing field is reported as "not recorded", never as
//     covered by the original manifest.

import type {
  ArtifactRecord,
  CampaignStudy,
  ConvergenceStudy,
  StudyDocument,
  StudyIntegrity,
} from "./gpawStudies";

export interface EvidenceSelection {
  readonly studyId: string | null;
  readonly campaignId: string | null;
  readonly seriesId: string | null;
  readonly runId: string | null;
}

export const EMPTY_SELECTION: EvidenceSelection = { studyId: null, campaignId: null, seriesId: null, runId: null };

/** Changing a level clears every level below it, so no stale child selection can point at another study's data. */
export function selectAt(current: EvidenceSelection, level: "study" | "campaign" | "series" | "run", id: string | null): EvidenceSelection {
  if (level === "study") return { studyId: id, campaignId: null, seriesId: null, runId: null };
  if (level === "campaign") return { ...current, campaignId: id, seriesId: null, runId: null };
  if (level === "series") return { ...current, seriesId: id, runId: null };
  return { ...current, runId: id };
}

export interface NavItem {
  readonly id: string;
  readonly label: string;
}

export interface SeriesItem extends NavItem {
  readonly runIds: readonly string[];
  readonly family: string | null;
  readonly smearingEv: number | null;
  readonly cutoffEv: number | null;
  readonly status: string | null;
}

/** Campaigns of a study. A convergence study is one campaign: its series are the study's series. */
export function campaignsOf(doc: StudyDocument): NavItem[] {
  if (doc.kind === "eos-synthetic") return [];
  return [{ id: doc.id, label: doc.title }];
}

export function seriesOf(doc: StudyDocument, campaignId: string | null): SeriesItem[] {
  if (campaignId === null || campaignId !== doc.id) return [];
  if (doc.kind === "convergence") {
    return doc.series.map((series) => ({
      id: series.series_id,
      label: `${series.family} · ${series.smearing_ev} eV · ${series.cutoff_ev} eV`,
      runIds: [...new Set(series.points.map((point) => point.run_id))],
      family: series.family,
      smearingEv: series.smearing_ev,
      cutoffEv: series.cutoff_ev,
      status: series.status,
    }));
  }
  if (doc.kind === "campaign") {
    const families = [...new Set(doc.calculations.map((calc) => calc.family))];
    return families.map((family) => {
      const members = doc.calculations.filter((calc) => calc.family === family);
      return {
        id: `family:${family}`,
        label: `${family} · ${members.length} calculations`,
        runIds: [...new Set(members.map((calc) => calc.run_id).filter((id): id is string => typeof id === "string" && id.length > 0))],
        family,
        smearingEv: null,
        cutoffEv: null,
        status: null,
      };
    });
  }
  return [];
}

export interface RunDetail {
  readonly runId: string;
  readonly origin: string | null;
  readonly integrityRecorded: string | null;
  readonly reproductionOf: string | null;
  readonly energyEv: number | null;
  readonly energyPerAtomEv: number | null;
  readonly energyFreeEv: number | null;
  readonly fermiEv: number | null;
  readonly irreducible: number | null;
  readonly scfConverged: boolean | null;
  readonly iterations: number | null;
  readonly wallSeconds: number | null;
  readonly maxRssKb: number | null;
  readonly mesh: number | null;
  readonly family: string | null;
  readonly smearingEv: number | null;
  readonly cutoffEv: number | null;
  readonly symmetryPolicy: string | null;
  readonly seriesStatus: string | null;
  readonly calculationState: string | null;
  readonly reusedFrom: string | null;
}

const orNull = <T,>(value: T | null | undefined): T | null => (value === undefined ? null : value);

/** The detail of one run, looked up inside one series only. Null when the run is not in that series. */
export function runDetail(doc: StudyDocument, seriesId: string | null, runId: string | null): RunDetail | null {
  if (seriesId === null || runId === null) return null;
  if (doc.kind === "convergence") {
    const series = doc.series.find((item) => item.series_id === seriesId);
    const point = series?.points.find((item) => item.run_id === runId);
    if (!series || !point) return null;
    return {
      runId,
      origin: orNull(point.origin),
      integrityRecorded: orNull(point.integrity_recorded),
      reproductionOf: point.reproduction_of ? JSON.stringify(point.reproduction_of) : null,
      energyEv: orNull(point.energy_ev),
      energyPerAtomEv: orNull(point.energy_per_atom_ev),
      energyFreeEv: orNull(point.energy_free_ev),
      fermiEv: orNull(point.fermi_ev),
      irreducible: orNull(point.irreducible),
      scfConverged: orNull(point.scf_converged),
      iterations: orNull(point.iterations),
      wallSeconds: orNull(point.wall_seconds),
      maxRssKb: orNull(point.max_rss_kb),
      mesh: orNull(point.n),
      family: series.family,
      smearingEv: series.smearing_ev,
      cutoffEv: series.cutoff_ev,
      symmetryPolicy: orNull(series.symmetry_policy),
      seriesStatus: series.status,
      calculationState: null,
      reusedFrom: null,
    };
  }
  if (doc.kind === "campaign" && seriesId.startsWith("family:")) {
    const family = seriesId.slice("family:".length);
    const calc = doc.calculations.find((item) => item.family === family && item.run_id === runId);
    if (!calc) return null;
    return {
      runId,
      origin: orNull(calc.origin),
      integrityRecorded: orNull(calc.integrity),
      reproductionOf: null,
      energyEv: orNull(calc.energy_extrapolated_ev),
      energyPerAtomEv: null,
      energyFreeEv: null,
      fermiEv: orNull(calc.fermi_ev),
      irreducible: orNull(calc.irreducible),
      scfConverged: orNull(calc.scf_converged),
      iterations: null,
      wallSeconds: orNull(calc.wall_seconds),
      maxRssKb: orNull(calc.max_rss_kb),
      mesh: orNull(calc.n),
      family: calc.family,
      smearingEv: null,
      cutoffEv: null,
      symmetryPolicy: null,
      seriesStatus: null,
      calculationState: orNull(calc.state),
      reusedFrom: orNull(calc.reused_from),
    };
  }
  return null;
}

/** Every run identifier that the document itself contains (in a series, or as a campaign calculation). */
export function runIdsOf(doc: StudyDocument): Set<string> {
  if (doc.kind === "convergence") return new Set(doc.series.flatMap((series) => series.points.map((point) => point.run_id)));
  if (doc.kind === "campaign") return new Set(doc.calculations.map((calc) => calc.run_id).filter((id): id is string => typeof id === "string" && id.length > 0));
  return new Set();
}

/**
 * Artefacts of one run, study-level artefacts (no run named), and broken references: artefacts that name a run which the
 * document does not contain. A broken reference is listed, never hidden and never attributed to another run.
 */
export function artifactsFor(
  doc: StudyDocument,
  runId: string | null,
): { forRun: ArtifactRecord[]; studyLevel: ArtifactRecord[]; brokenReferences: ArtifactRecord[] } {
  // The synthetic EOS demonstration has no artefact list in its contract; it is treated as empty, not as missing data.
  const all = doc.kind === "eos-synthetic" ? [] : [...(doc.artifacts ?? []), ...(doc.diagnostics ?? [])];
  const known = runIdsOf(doc);
  const forRun = runId === null ? [] : all.filter((artifact) => artifact.run_id === runId);
  const studyLevel = all.filter((artifact) => artifact.run_id === undefined || artifact.run_id === null);
  const brokenReferences = all.filter((artifact) => typeof artifact.run_id === "string" && artifact.run_id.length > 0 && !known.has(artifact.run_id));
  return { forRun, studyLevel, brokenReferences };
}

export type CoverageCategory = "original_manifest" | "external_supplement" | "unverified" | "not_recorded";

/** The document's own coverage field. Anything else, or nothing, is "not recorded": never presented as covered. */
export function coverageOf(artifact: ArtifactRecord): CoverageCategory {
  if (artifact.coverage === "original_manifest") return "original_manifest";
  if (artifact.coverage === "external_supplement") return "external_supplement";
  if (artifact.coverage === "unverified") return "unverified";
  return "not_recorded";
}

/** Only a verified study may show scientific detail. The integrity comes from the backend index, not from the document. */
export function mayShowScientificDetail(integrity: StudyIntegrity | null | undefined): boolean {
  return integrity === "verified";
}

export function isConvergence(doc: StudyDocument): doc is ConvergenceStudy {
  return doc.kind === "convergence";
}

export function isCampaign(doc: StudyDocument): doc is CampaignStudy {
  return doc.kind === "campaign";
}
