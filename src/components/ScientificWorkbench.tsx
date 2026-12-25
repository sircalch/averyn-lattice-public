import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { isDesktopHost } from "../core/desktopHost";
import { createStoredMaterial, deleteStoredMaterial, listStoredMaterials, materialRecordFromStored, newMaterialId, toStoredMaterial, type StoredMaterial } from "../core/materialStore";
import { listPerformanceImports, type PerformanceImportSummary } from "../core/performanceStore";
import type { StoreListing } from "../core/storeListing";
import { StoreRecoveryPanel } from "./StoreRecoveryPanel";
import { createCampaignPlan, discardCampaignPlan, duplicatePlanDocument, listCampaignPlans, loadCampaignPlan, newPlanId, utcSeconds, type StoredPlanSummary } from "../core/planStore";
import { PerformanceHistory } from "./PerformanceHistory";
import { ScientificStudiesView } from "./ScientificStudiesView";
import { EvidenceCenter } from "./EvidenceCenter";
import { ReportBuilder } from "./ReportBuilder";
import { EMPTY_SELECTION, type EvidenceSelection } from "../core/evidenceNavigation";
import type { PlanQuery } from "../core/performanceRecords";
import { approximatelyEquivalent, exactIdentityKey, materialFromStructure, type MaterialRecord } from "../core/materialModel";
import { CAMPAIGN_KINDS, campaignPlanDocument, planCampaign, type CampaignDraft, type CampaignKind, type CampaignPlan } from "../core/campaignPlanner";
import { buildReportFiles, type ReportInput } from "../core/scientificReport";
import { exportPackage, utf8, type ExportManifestEntry } from "../core/studyExport";
import { INTEGRITY_TEXT, listGpawStudies, ORIGIN_TEXT, type StudyList } from "../core/gpawStudies";
import type { StructureData } from "../core/structure";
import { errorMessage } from "../core/errorMessage";

type Language = "es" | "en";

export const WORKBENCH_SECTIONS = [
  "materials",
  "studies",
  "campaigns",
  "calculations",
  "convergence",
  "eos",
  "diagnostics",
  "evidence",
  "reports",
  "settings",
] as const;
export type WorkbenchSection = (typeof WORKBENCH_SECTIONS)[number];

/** Sections with a working integration in this build. The rest say so; they never show controls that do nothing. */
export const CONNECTED_SECTIONS: readonly WorkbenchSection[] = ["materials", "campaigns", "calculations", "convergence", "eos", "reports", "evidence"];

const LABELS: Record<WorkbenchSection, { es: string; en: string }> = {
  materials: { es: "Materiales", en: "Materials" },
  studies: { es: "Estudios", en: "Studies" },
  campaigns: { es: "Planificador de campañas", en: "Campaign Planner" },
  calculations: { es: "Cálculos", en: "Calculations" },
  convergence: { es: "Convergencia", en: "Convergence" },
  eos: { es: "EOS", en: "EOS" },
  diagnostics: { es: "Diagnósticos electrónicos", en: "Electronic Diagnostics" },
  evidence: { es: "Evidencia", en: "Evidence" },
  reports: { es: "Informes", en: "Reports" },
  settings: { es: "Configuración científica", en: "Scientific Settings" },
};

const NOT_CONNECTED_TEXT = {
  es: "Esta sección aún no está conectada en esta versión. No hay operaciones disponibles aquí.",
  en: "This section is not connected in this version. No operations are available here.",
};

const COPY = {
  es: {
    heading: "Espacio científico",
    nav: "Secciones del espacio científico",
    plannedStatus: "PLANNED — NOT STARTED",
    registerCurrent: "Registrar estructura actual",
    noStructure: "Abre o crea una estructura en el constructor para registrarla aquí.",
    registry: "Registros de materiales (sesión actual)",
    registryNotice: "Estos registros viven en esta sesión. Fuera de la aplicación de escritorio no se guardan.",
    registryStored: "Registros guardados en el almacén de la aplicación. Sobreviven al cierre.",
    savedToStore: "Registro guardado en el almacén de la aplicación.",
    deletedFromStore: "Registro eliminado del almacén de la aplicación.",
    deleteConfirm: "¿Eliminar este registro del almacén de la aplicación? No se puede deshacer.",
    deleteRecord: "Eliminar registro guardado",
    storeLoading: "Leyendo el almacén de materiales…",
    empty: "Todavía no hay materiales registrados.",
    duplicate: "Duplicado exacto de",
    selectA: "Material A",
    selectB: "Material B",
    compare: "Comparación",
    exact: "Identidad exacta de representación",
    exactYes: "Sí: misma representación almacenada",
    exactNo: "No: representación distinta",
    approx: "Equivalencia geométrica aproximada (tolerancias explícitas)",
    approxNotes: "Esta comparación no busca operaciones de simetría ni cambios de celda o de origen fuera de la tolerancia.",
    formula: "Fórmula",
    reduced: "Fórmula reducida",
    atoms: "Átomos",
    volume: "Volumen de celda",
    volumePerAtom: "Volumen por átomo",
    periodicity: "Periodicidad",
    noCell: "Sin celda: molécula o estructura no periódica",
    cell: "Vectores de celda (Å)",
    composition: "Composición",
    kind: "Tipo de campaña",
    material: "Material registrado",
    selectMaterial: "Selecciona un material",
    kMesh: "Mallas k (n por eje, separadas por comas)",
    cutoff: "Cutoff (eV, separados por comas)",
    smearing: "Smearing (eV, separados por comas)",
    volumes: "Factores de volumen (separados por comas)",
    repetitions: "Repeticiones",
    fixedK: "Malla k fija",
    fixedCutoff: "Cutoff fijo (eV)",
    fixedSmearing: "Smearing fijo (eV)",
    engine: "Motor de cálculo",
    engineNotConnected: "No conectado en esta vista: el plan se puede guardar, pero no puede iniciarse aquí.",
    budget: "Presupuesto de nuevas ejecuciones",
    issues: "Validación",
    issuesNone: "Sin incidencias.",
    calcs: "Cálculos planificados",
    calcIndex: "#",
    calcVaried: "Variable",
    calcValue: "Valor",
    calcFamily: "Familia",
    calcStatus: "Estado",
    reused: "REUSED (coincidencia exacta)",
    newRun: "NEW (pendiente, no iniciado)",
    newRuns: "Nuevas ejecuciones",
    reusedRuns: "Reutilizables",
    estimate: "Estimación de recursos",
    estimateNone: "INSUFFICIENT DATA FOR RELIABLE ESTIMATE: no hay historial comparable conectado a esta vista.",
    savePlan: "Guardar plan (no inicia cálculos)",
    planStored: "Plan guardado en el almacén de la aplicación. No se ha iniciado ningún cálculo.",
    exportPlan: "Exportar plan a una carpeta",
    savedPlansTitle: "Planes guardados",
    noSavedPlans: "Todavía no hay planes guardados.",
    openPlan: "Abrir",
    duplicatePlan: "Duplicar como nuevo plan",
    discardPlan: "Descartar",
    discardConfirm: "¿Descartar este plan guardado? Se eliminará del almacén de la aplicación.",
    planDuplicated: "Plan duplicado como nuevo plan guardado.",
    planDiscarded: "Plan descartado del almacén.",
    planDetail: "Plan guardado",
    planNotStartedNote: "Ningún cálculo se ha ejecutado para este plan. Es solo un documento de planificación.",
    savePlanBlocked: "El plan tiene errores que impiden guardarlo.",
    saving: "Guardando…",
    saved: "Plan guardado en",
    saveCancelled: "Guardado cancelado. No se escribió ningún archivo.",
    error: "Error",
    reportTitle: "Informe del espacio científico",
    reportBuild: "Exportar informe (Markdown, JSON, CSV)",
    reportNote: "Incluye materiales registrados y el plan actual. No incluye figuras: no hay series de energía en esta sesión.",
    evidenceLoad: "Consultar estudios históricos",
    evidenceLoading: "Cargando estudios…",
    evidenceEmpty: "No hay estudios disponibles.",
    evidenceUnavailable: "Los estudios no están disponibles en esta instalación.",
    evidenceNote: "Estado de integridad tal como lo verifica el host. No se modifican los archivos originales.",
    origin: "Origen",
    integrity: "Integridad",
    title: "Título",
    kindCol: "Tipo",
    navigate: "Usar flechas para cambiar de sección",
  },
  en: {
    heading: "Scientific workspace",
    nav: "Scientific workspace sections",
    plannedStatus: "PLANNED — NOT STARTED",
    registerCurrent: "Register current structure",
    noStructure: "Open or build a structure in the builder to register it here.",
    registry: "Material records (this session)",
    registryNotice: "These records live in this session. Outside the desktop app they are not kept.",
    registryStored: "Records saved in the application store. They survive closing the app.",
    savedToStore: "Record saved in the application store.",
    deletedFromStore: "Record deleted from the application store.",
    deleteConfirm: "Delete this record from the application store? This cannot be undone.",
    deleteRecord: "Delete saved record",
    storeLoading: "Reading the material store…",
    empty: "No materials registered yet.",
    duplicate: "Exact duplicate of",
    selectA: "Material A",
    selectB: "Material B",
    compare: "Comparison",
    exact: "Exact representation identity",
    exactYes: "Yes: same stored representation",
    exactNo: "No: different representation",
    approx: "Approximate geometric equivalence (explicit tolerances)",
    approxNotes: "This comparison does not search symmetry operations or cell or origin changes beyond the tolerance.",
    formula: "Formula",
    reduced: "Reduced formula",
    atoms: "Atoms",
    volume: "Cell volume",
    volumePerAtom: "Volume per atom",
    periodicity: "Periodicity",
    noCell: "No cell: molecule or non-periodic structure",
    cell: "Cell vectors (Å)",
    composition: "Composition",
    kind: "Campaign type",
    material: "Registered material",
    selectMaterial: "Select a material",
    kMesh: "k meshes (n per axis, comma-separated)",
    cutoff: "Cutoff (eV, comma-separated)",
    smearing: "Smearing (eV, comma-separated)",
    volumes: "Volume scale factors (comma-separated)",
    repetitions: "Repetitions",
    fixedK: "Fixed k mesh",
    fixedCutoff: "Fixed cutoff (eV)",
    fixedSmearing: "Fixed smearing (eV)",
    engine: "Calculation engine",
    engineNotConnected: "Not connected in this view: the plan can be saved, but cannot start here.",
    budget: "New-run budget",
    issues: "Validation",
    issuesNone: "No issues.",
    calcs: "Planned calculations",
    calcIndex: "#",
    calcVaried: "Varied",
    calcValue: "Value",
    calcFamily: "Family",
    calcStatus: "Status",
    reused: "REUSED (exact match)",
    newRun: "NEW (pending, not started)",
    newRuns: "New runs",
    reusedRuns: "Reusable",
    estimate: "Resource estimate",
    estimateNone: "INSUFFICIENT DATA FOR RELIABLE ESTIMATE: no comparable history is connected to this view.",
    savePlan: "Save plan (does not start calculations)",
    planStored: "Plan saved in the application store. No calculation was started.",
    exportPlan: "Export plan to a folder",
    savedPlansTitle: "Saved plans",
    noSavedPlans: "No saved plans yet.",
    openPlan: "Open",
    duplicatePlan: "Duplicate as new plan",
    discardPlan: "Discard",
    discardConfirm: "Discard this saved plan? It will be removed from the application store.",
    planDuplicated: "Plan duplicated as a new saved plan.",
    planDiscarded: "Plan discarded from the store.",
    planDetail: "Saved plan",
    planNotStartedNote: "No calculation has been run for this plan. It is a planning document only.",
    savePlanBlocked: "The plan has errors that prevent saving it.",
    saving: "Saving…",
    saved: "Plan saved to",
    saveCancelled: "Save cancelled. No file was written.",
    error: "Error",
    reportTitle: "Workspace report",
    reportBuild: "Export report (Markdown, JSON, CSV)",
    reportNote: "Includes registered materials and the current plan. No figures: this session has no energy series.",
    evidenceLoad: "Load historical studies",
    evidenceLoading: "Loading studies…",
    evidenceEmpty: "No studies available.",
    evidenceUnavailable: "Studies are not available in this installation.",
    evidenceNote: "Integrity status as verified by the host. Original files are not modified.",
    origin: "Origin",
    integrity: "Integrity",
    title: "Title",
    kindCol: "Type",
    navigate: "Use arrow keys to change section",
  },
} as const;

export interface RegisteredMaterial {
  readonly id: string;
  readonly record: MaterialRecord;
  readonly identity: string | null;
  readonly duplicateOf: string | null;
  /** True when the record is held by the desktop material store (survives restart). False: this session only. */
  readonly persisted: boolean;
}

function duplicateOfIn(registry: readonly RegisteredMaterial[], identity: string | null): string | null {
  if (identity === null) return null;
  return registry.find((entry) => entry.identity === identity)?.id ?? null;
}

/** Parses a comma-separated list. Tokens that are not numbers become NaN so validation reports them instead of dropping them. */
export function parseNumberList(text: string): number[] {
  const tokens = text.split(",").map((token) => token.trim()).filter((token) => token.length > 0);
  return tokens.map((token) => (/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(token) ? Number(token) : Number.NaN));
}

function parseOptional(text: string): number | null {
  if (text.trim() === "") return null;
  const values = parseNumberList(text);
  return values.length === 1 ? values[0]! : Number.NaN;
}

function formatNumber(value: number): string {
  return Number.isFinite(value) ? String(Number(value.toPrecision(10))) : "—";
}

export function ScientificWorkbench({ language, structure }: { language: Language; structure: StructureData | undefined }) {
  const t = COPY[language];
  const [section, setSection] = useState<WorkbenchSection>("materials");
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);

  // State lives here, above the sections, so switching sections never discards it.
  const [registry, setRegistry] = useState<RegisteredMaterial[]>([]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [compareId, setCompareId] = useState<string>("");
  const [registerError, setRegisterError] = useState<string>("");
  const [draft, setDraft] = useState({
    kind: "kpoint-convergence" as CampaignKind,
    materialId: "",
    kMesh: "12, 16, 20",
    cutoff: "",
    smearing: "",
    volumes: "",
    repetitions: "3",
    fixedK: "",
    fixedCutoff: "500",
    fixedSmearing: "0.1",
    budget: "",
  });
  const [savedPlans, setSavedPlans] = useState<StoredPlanSummary[]>([]);
  // Listings with their rejected entries. They feed the recovery panel above every section, so they survive a change of section.
  const [materialListing, setMaterialListing] = useState<StoreListing<StoredMaterial> | null>(null);
  const [planListing, setPlanListing] = useState<StoreListing<StoredPlanSummary> | null>(null);
  const [performanceListing, setPerformanceListing] = useState<StoreListing<PerformanceImportSummary> | null>(null);
  const [listingErrors, setListingErrors] = useState<{ materials: string | null; plans: string | null; performance: string | null }>({ materials: null, plans: null, performance: null });
  const [openPlan, setOpenPlan] = useState<StoredPlanSummary | null>(null);
  const [planStoreState, setPlanStoreState] = useState<{ status: "idle" | "loading" | "ready" | "error" | "saving"; message?: string }>({ status: "idle" });
  const [saveState, setSaveState] = useState<{ status: "idle" | "saving" | "saved" | "cancelled" | "error"; message?: string; files?: ExportManifestEntry[] }>({ status: "idle" });
  const [studies, setStudies] = useState<{ status: "idle" | "loading" | "ready" | "error"; list?: StudyList; message?: string }>({ status: "idle" });
  const [evidenceSelection, setEvidenceSelection] = useState<EvidenceSelection>(EMPTY_SELECTION);
  const [reportState, setReportState] = useState<{ status: "idle" | "saving" | "saved" | "cancelled" | "error"; message?: string }>({ status: "idle" });

  const selected = registry.find((entry) => entry.id === selectedId) ?? registry[0];
  // The comparison partner defaults to a different record than the selected one; it is never the same record.
  const compared = registry.find((entry) => entry.id === compareId && entry.id !== selected?.id) ?? registry.find((entry) => entry.id !== selected?.id);

  const desktop = isDesktopHost();
  const [storeState, setStoreState] = useState<{ status: "idle" | "loading" | "ready" | "error" | "saving"; message?: string }>({ status: desktop ? "loading" : "idle" });

  // On desktop the registry is the backend's record set: it is read on open, so it survives closing the application.
  useEffect(() => {
    if (!desktop) return;
    let cancelled = false;
    listStoredMaterials()
      .then((listing) => {
        if (cancelled) return;
        setMaterialListing(listing);
        setListingErrors((current) => ({ ...current, materials: null }));
        const loaded = listing.records.map((item) => ({
          id: item.id,
          record: materialRecordFromStored(item),
          identity: item.identity.exact_key,
          duplicateOf: null as string | null,
          persisted: true,
        }));
        setRegistry(loaded.map((entry, index) => ({ ...entry, duplicateOf: duplicateOfIn(loaded.slice(0, index), entry.identity) })));
        setStoreState({ status: "ready" });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const message = errorMessage(error, String(error));
        setMaterialListing(null);
        setListingErrors((current) => ({ ...current, materials: message }));
        setStoreState({ status: "error", message });
      });
    return () => {
      cancelled = true;
    };
  }, [desktop]);

  const registerCurrent = useCallback(async () => {
    if (!structure) return;
    try {
      const record = materialFromStructure(structure);
      const identity = exactIdentityKey(record);
      const duplicateOf = duplicateOfIn(registry, identity);
      if (desktop) {
        setStoreState({ status: "saving" });
        const id = newMaterialId();
        const stored: StoredMaterial = await toStoredMaterial({ id, record, registeredUtc: new Date().toISOString().replace(/\.\d{3}Z$/, "Z") });
        await createStoredMaterial(stored);
        setRegistry((current) => [...current, { id, record, identity, duplicateOf, persisted: true }]);
        setSelectedId(id);
        setStoreState({ status: "ready", message: t.savedToStore });
      } else {
        const id = `mat-${registry.length + 1}`;
        setRegistry((current) => [...current, { id, record, identity, duplicateOf, persisted: false }]);
        setSelectedId(id);
      }
      setRegisterError("");
    } catch (error) {
      const message = errorMessage(error, t.error);
      setRegisterError(message);
      if (desktop) setStoreState({ status: "error", message });
    }
  }, [desktop, registry, structure, t.error, t.savedToStore]);

  const deleteSelected = useCallback(async () => {
    if (!selected || !selected.persisted) return;
    if (!window.confirm(t.deleteConfirm)) return;
    try {
      setStoreState({ status: "saving" });
      await deleteStoredMaterial(selected.id);
      setRegistry((current) => current.filter((entry) => entry.id !== selected.id).map((entry) => ({ ...entry })));
      setSelectedId("");
      setStoreState({ status: "ready", message: t.deletedFromStore });
    } catch (error) {
      setStoreState({ status: "error", message: errorMessage(error, t.error )});
    }
  }, [selected, t]);

  const kindOptions = CAMPAIGN_KINDS;
  const planDraft: CampaignDraft = useMemo(() => {
    const kMeshValues = parseNumberList(draft.kMesh);
    return {
      kind: draft.kind,
      materialId: draft.materialId || null,
      engine: { available: false, name: null },
      kMeshValues,
      cutoffValuesEv: parseNumberList(draft.cutoff),
      smearingValuesEv: parseNumberList(draft.smearing),
      volumeScaleValues: parseNumberList(draft.volumes),
      repetitions: draft.repetitions.trim() === "" ? null : Number(draft.repetitions),
      fixed: {
        kMesh: parseOptional(draft.fixedK),
        cutoffEv: parseOptional(draft.fixedCutoff),
        smearingEv: parseOptional(draft.fixedSmearing),
      },
      maxNewRuns: draft.budget.trim() === "" ? null : Number(draft.budget),
    };
  }, [draft]);

  const plan: CampaignPlan = useMemo(() => planCampaign(planDraft), [planDraft]);
  const blockingIssues = plan.issues.filter((entry) => entry.severity === "error" && entry.code !== "ENGINE_UNAVAILABLE");
  const canSavePlan = plan.calculations.length > 0 && blockingIssues.length === 0;

  const planDocument = useCallback((createdUtc: string, planId: string) => {
    const material = registry.find((entry) => entry.id === draft.materialId);
    const base = JSON.parse(campaignPlanDocument(plan, planDraft, { createdUtc })) as Record<string, unknown>;
    return {
      ...base,
      plan_id: planId,
      units: { cutoff: "eV", smearing: "eV", energy: "eV/atom", volume: "Å^3/atom" },
      structure: material
        ? {
            formula: material.record.formula,
            reduced_formula: material.record.reducedFormula,
            atoms: material.record.atomCount,
            periodicity: material.record.periodicity,
            source_filename: material.record.source.filename,
            identity_key: material.identity,
          }
        : null,
      provenance: { created_by: "averyn-scientific-workbench", generator: "campaignPlanner/1", engine_started: false },
    };
  }, [draft.materialId, plan, planDraft, registry]);

  const refreshPlans = useCallback(async () => {
    try {
      const listing = await listCampaignPlans();
      setPlanListing(listing);
      setSavedPlans([...listing.records]);
      setListingErrors((current) => ({ ...current, plans: null }));
    } catch (error) {
      const message = errorMessage(error, t.error);
      setPlanListing(null);
      setListingErrors((current) => ({ ...current, plans: message }));
      setPlanStoreState({ status: "error", message });
    }
  }, [t.error]);

  const refreshPerformance = useCallback(async () => {
    try {
      setPerformanceListing(await listPerformanceImports());
      setListingErrors((current) => ({ ...current, performance: null }));
    } catch (error) {
      setPerformanceListing(null);
      setListingErrors((current) => ({ ...current, performance: errorMessage(error, t.error )}));
    }
  }, [t.error]);

  // The performance listing is read on desktop and again on each change of section, so the recovery panel is current.
  useEffect(() => {
    if (!desktop) return;
    void refreshPerformance();
  }, [desktop, refreshPerformance, section]);

  useEffect(() => {
    if (!desktop) return;
    void refreshPlans();
  }, [desktop, refreshPlans]);

  const savePlan = useCallback(async () => {
    if (!canSavePlan) return;
    setSaveState({ status: "saving" });
    try {
      const createdUtc = utcSeconds();
      if (desktop) {
        // Stored in the application's plan store. Nothing is started: the document says so and the backend refuses otherwise.
        const id = newPlanId();
        await createCampaignPlan(planDocument(createdUtc, id));
        await refreshPlans();
        setSaveState({ status: "saved", message: t.planStored });
        return;
      }
      const result = await exportPackage([
        { name: "campaign-plan.json", data: utf8(JSON.stringify(planDocument(createdUtc, `plan-${createdUtc.replace(/[^0-9]/g, "").slice(0, 14)}`), null, 2) + "\n"), type: "application/json", schema: "averyn.campaign-plan/1" },
      ]);
      if (result.status === "cancelled") setSaveState({ status: "cancelled", message: t.saveCancelled });
      else setSaveState({ status: "saved", message: t.saved, files: result.files });
    } catch (error) {
      setSaveState({ status: "error", message: errorMessage(error, t.error )});
    }
  }, [canSavePlan, desktop, planDocument, refreshPlans, t]);

  const exportCurrentPlan = useCallback(async () => {
    if (!canSavePlan) return;
    try {
      const createdUtc = utcSeconds();
      const result = await exportPackage([
        { name: "campaign-plan.json", data: utf8(JSON.stringify(planDocument(createdUtc, `plan-${createdUtc.replace(/[^0-9]/g, "").slice(0, 14)}`), null, 2) + "\n"), type: "application/json", schema: "averyn.campaign-plan/1" },
      ]);
      if (result.status === "cancelled") setSaveState({ status: "cancelled", message: t.saveCancelled });
      else setSaveState({ status: "saved", message: t.saved, files: result.files });
    } catch (error) {
      setSaveState({ status: "error", message: errorMessage(error, t.error )});
    }
  }, [canSavePlan, planDocument, t]);

  const openSavedPlan = useCallback(async (id: string) => {
    try {
      setPlanStoreState({ status: "saving" });
      setOpenPlan(await loadCampaignPlan(id));
      setPlanStoreState({ status: "ready" });
    } catch (error) {
      setPlanStoreState({ status: "error", message: errorMessage(error, t.error )});
    }
  }, [t.error]);

  const duplicateSavedPlan = useCallback(async (plan: StoredPlanSummary) => {
    try {
      setPlanStoreState({ status: "saving" });
      const copy = duplicatePlanDocument(plan);
      await createCampaignPlan(copy);
      await refreshPlans();
      setPlanStoreState({ status: "ready", message: t.planDuplicated });
    } catch (error) {
      setPlanStoreState({ status: "error", message: errorMessage(error, t.error )});
    }
  }, [refreshPlans, t]);

  const discardSavedPlan = useCallback(async (id: string) => {
    if (!window.confirm(t.discardConfirm)) return;
    try {
      setPlanStoreState({ status: "saving" });
      await discardCampaignPlan(id);
      setOpenPlan((current) => (current && current.plan_id === id ? null : current));
      await refreshPlans();
      setPlanStoreState({ status: "ready", message: t.planDiscarded });
    } catch (error) {
      setPlanStoreState({ status: "error", message: errorMessage(error, t.error )});
    }
  }, [refreshPlans, t]);

  const loadStudies = useCallback(async () => {
    setStudies({ status: "loading" });
    try {
      const list = await listGpawStudies();
      setStudies({ status: "ready", list });
    } catch (error) {
      setStudies({ status: "error", message: errorMessage(error, t.error )});
    }
  }, [t.error]);

  const exportReport = useCallback(async () => {
    setReportState({ status: "saving" });
    try {
      const materialRows = registry.map((entry) => ({
        id: entry.id,
        formula: entry.record.formula,
        reduced_formula: entry.record.reducedFormula,
        atoms: entry.record.atomCount,
        volume_angstrom3: entry.record.volumeAngstrom3 ?? "",
        periodic: entry.record.periodicity.join("/"),
        duplicate_of: entry.duplicateOf ?? "",
      }));
      const planRows = plan.calculations.map((entry) => ({
        index: entry.index,
        varied: entry.varied,
        value: entry.value,
        family: entry.family,
        status: entry.reused ? "reused" : "planned_not_started",
      }));
      const input: ReportInput = {
        title: t.reportTitle,
        studyId: "workspace-session",
        generatedUtc: new Date().toISOString(),
        parameters: { plan_kind: draft.kind, plan_valid: plan.valid },
        units: { volume: "Å^3", cutoff: "eV", smearing: "eV" },
        tables: [
          { name: "materials", columns: ["id", "formula", "reduced_formula", "atoms", "volume_angstrom3", "periodic", "duplicate_of"], rows: materialRows },
          { name: "plan", columns: ["index", "varied", "value", "family", "status"], rows: planRows },
        ],
        series: [],
        provenance: [
          ...registry.map((entry) => ({ source: entry.record.source.filename, material_id: entry.id, format: entry.record.source.format })),
        ],
        authorNotes: undefined,
      };
      const files = buildReportFiles(input);
      const result = await exportPackage(files.map((file) => ({ name: file.name, data: file.data, type: file.type, schema: file.schema ?? null })));
      if (result.status === "cancelled") setReportState({ status: "cancelled", message: t.saveCancelled });
      else setReportState({ status: "saved", message: `${t.saved}: ${result.files.map((f) => f.name).join(", ")}` });
    } catch (error) {
      setReportState({ status: "error", message: errorMessage(error, t.error )});
    }
  }, [draft.kind, plan, registry, t]);

  const onTabKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next: number | null = null;
    if (event.key === "ArrowDown" || event.key === "ArrowRight") next = (index + 1) % WORKBENCH_SECTIONS.length;
    if (event.key === "ArrowUp" || event.key === "ArrowLeft") next = (index - 1 + WORKBENCH_SECTIONS.length) % WORKBENCH_SECTIONS.length;
    if (event.key === "Home") next = 0;
    if (event.key === "End") next = WORKBENCH_SECTIONS.length - 1;
    if (next === null) return;
    event.preventDefault();
    const target = WORKBENCH_SECTIONS[next]!;
    setSection(target);
    tabs.current[next]?.focus();
  };

  const renderMaterials = () => (
    <section aria-labelledby="wb-materials">
      <h2 id="wb-materials">{LABELS.materials[language]}</h2>
      <div className="workbench-row">
        <button className="button button-primary" type="button" onClick={registerCurrent} disabled={!structure}>{t.registerCurrent}</button>
        {!structure && <p className="workbench-muted">{t.noStructure}</p>}
      </div>
      {registerError && <p role="alert" className="workbench-error">{t.error}: {registerError}</p>}
      <h3>{t.registry}</h3>
      <p className="workbench-muted">{desktop ? t.registryStored : t.registryNotice}</p>
      {storeState.status === "loading" && <p role="status">{t.storeLoading}</p>}
      {storeState.status === "saving" && <p role="status">{t.saving}</p>}
      {storeState.message && storeState.status === "ready" && <p role="status">{storeState.message}</p>}
      {storeState.status === "error" && <p role="alert" className="workbench-error">{t.error}: {storeState.message}</p>}
      {registry.length === 0 ? <p className="workbench-empty">{t.empty}</p> : (
        <table className="workbench-table">
          <thead><tr><th>ID</th><th>{t.formula}</th><th>{t.atoms}</th><th>{t.volume}</th><th>{t.periodicity}</th><th>Duplicado</th></tr></thead>
          <tbody>
            {registry.map((entry) => (
              <tr key={entry.id} aria-selected={entry.id === selected?.id}>
                <td><button type="button" className="link-button" onClick={() => setSelectedId(entry.id)}>{entry.id}</button></td>
                <td>{entry.record.formula}</td>
                <td>{entry.record.atomCount}</td>
                <td>{entry.record.volumeAngstrom3 === null ? "—" : `${formatNumber(entry.record.volumeAngstrom3)} Å³`}</td>
                <td>{entry.record.periodicity.some(Boolean) ? entry.record.periodicity.map((flag) => (flag ? "p" : "·")).join(" ") : t.noCell}</td>
                <td>{entry.duplicateOf ? `${t.duplicate} ${entry.duplicateOf}` : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {selected && (
        <div className="workbench-detail">
          <h3>{selected.record.name}</h3>
          <dl>
            <dt>{t.formula}</dt><dd>{selected.record.formula}</dd>
            <dt>{t.reduced}</dt><dd>{selected.record.reducedFormula}</dd>
            <dt>{t.atoms}</dt><dd>{selected.record.atomCount}</dd>
            <dt>{t.volume}</dt><dd>{selected.record.volumeAngstrom3 === null ? "—" : `${formatNumber(selected.record.volumeAngstrom3)} Å³`}</dd>
            <dt>{t.volumePerAtom}</dt><dd>{selected.record.volumePerAtomAngstrom3 === null ? "—" : `${formatNumber(selected.record.volumePerAtomAngstrom3)} Å³/atom`}</dd>
            <dt>{t.periodicity}</dt><dd>{selected.record.latticeVectors ? selected.record.periodicity.map((flag) => (flag ? "true" : "false")).join(", ") : t.noCell}</dd>
          </dl>
          <h4>{t.composition}</h4>
          <table className="workbench-table"><thead><tr><th>Element</th><th>n</th><th>x</th></tr></thead><tbody>
            {selected.record.composition.map((row) => <tr key={row.element}><td>{row.element}</td><td>{row.count}</td><td>{formatNumber(row.fraction)}</td></tr>)}
          </tbody></table>
          {selected.record.latticeVectors && (
            <>
              <h4>{t.cell}</h4>
              <table className="workbench-table"><tbody>
                {selected.record.latticeVectors.map((vector, index) => <tr key={index}><td>{index + 1}</td>{vector.map((value, axis) => <td key={axis}>{formatNumber(value)}</td>)}</tr>)}
              </tbody></table>
            </>
          )}
          {selected.record.warnings.map((warning) => <p key={warning} className="workbench-warning" role="status">{warning}</p>)}
          {selected.persisted && <button className="button button-secondary" type="button" onClick={() => void deleteSelected()}>{t.deleteRecord}</button>}
        </div>
      )}
      {registry.length >= 2 && selected && compared && (
        <div className="workbench-detail">
          <h3>{t.compare}</h3>
          <label>{t.selectB}
            <select value={compared.id} onChange={(event) => setCompareId(event.target.value)}>
              {registry.map((entry) => <option key={entry.id} value={entry.id}>{entry.id} · {entry.record.formula}</option>)}
            </select>
          </label>
          <p><strong>{t.exact}:</strong> {selected.identity !== null && selected.identity === compared.identity ? t.exactYes : t.exactNo}</p>
          {(() => {
            const result = approximatelyEquivalent(selected.record, compared.record);
            return (
              <>
                <p><strong>{t.approx}:</strong> {result.status === "equivalent_within_tolerance" ? "equivalent_within_tolerance" : result.status}</p>
                {result.status === "different" && <ul>{result.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>}
                {result.status === "undetermined" && <ul>{result.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>}
                <p className="workbench-muted">{t.approxNotes}</p>
              </>
            );
          })()}
        </div>
      )}
    </section>
  );

  const firstCalculation = plan.calculations[0];
  const planMaterial = registry.find((entry) => entry.id === draft.materialId);
  const planQuery: PlanQuery | null = planMaterial && firstCalculation && firstCalculation.cutoffEv !== null
    ? {
        engine: "GPAW",
        atomCount: planMaterial.record.atomCount,
        kmesh: firstCalculation.kMesh !== null ? [firstCalculation.kMesh, firstCalculation.kMesh, firstCalculation.kMesh] : null,
        cutoffEv: firstCalculation.cutoffEv,
        smearingEv: firstCalculation.smearingEv,
        formula: planMaterial.record.formula,
      }
    : null;
  const renderCampaigns = () => (
    <section aria-labelledby="wb-campaigns">
      <h2 id="wb-campaigns">{LABELS.campaigns[language]}</h2>
      <p className="workbench-status" data-testid="plan-status"><strong>{t.plannedStatus}</strong></p>
      <div className="workbench-form">
        <label>{t.kind}
          <select value={draft.kind} onChange={(event) => setDraft({ ...draft, kind: event.target.value as CampaignKind })}>
            {kindOptions.map((kind) => <option key={kind} value={kind}>{kind}</option>)}
          </select>
        </label>
        <label>{t.material}
          <select value={draft.materialId} onChange={(event) => setDraft({ ...draft, materialId: event.target.value })}>
            <option value="">{t.selectMaterial}</option>
            {registry.map((entry) => <option key={entry.id} value={entry.id}>{entry.id} · {entry.record.formula}</option>)}
          </select>
        </label>
        <label>{t.kMesh}<input value={draft.kMesh} onChange={(event) => setDraft({ ...draft, kMesh: event.target.value })} /></label>
        <label>{t.cutoff}<input value={draft.cutoff} onChange={(event) => setDraft({ ...draft, cutoff: event.target.value })} /></label>
        <label>{t.smearing}<input value={draft.smearing} onChange={(event) => setDraft({ ...draft, smearing: event.target.value })} /></label>
        <label>{t.volumes}<input value={draft.volumes} onChange={(event) => setDraft({ ...draft, volumes: event.target.value })} /></label>
        <label>{t.repetitions}<input value={draft.repetitions} onChange={(event) => setDraft({ ...draft, repetitions: event.target.value })} inputMode="numeric" /></label>
        <label>{t.fixedK}<input value={draft.fixedK} onChange={(event) => setDraft({ ...draft, fixedK: event.target.value })} /></label>
        <label>{t.fixedCutoff}<input value={draft.fixedCutoff} onChange={(event) => setDraft({ ...draft, fixedCutoff: event.target.value })} /></label>
        <label>{t.fixedSmearing}<input value={draft.fixedSmearing} onChange={(event) => setDraft({ ...draft, fixedSmearing: event.target.value })} /></label>
        <label>{t.budget}<input value={draft.budget} onChange={(event) => setDraft({ ...draft, budget: event.target.value })} inputMode="numeric" /></label>
      </div>
      <p className="workbench-muted">{t.engine}: {t.engineNotConnected}</p>
      <h3>{t.issues}</h3>
      {plan.issues.length === 0 ? <p>{t.issuesNone}</p> : (
        <ul className="workbench-issues">
          {plan.issues.map((entry) => <li key={`${entry.code}-${entry.field}-${entry.message}`} data-severity={entry.severity}>{entry.severity === "error" ? "⛔" : "⚠"} {entry.code} · {entry.field}: {entry.message}</li>)}
        </ul>
      )}
      <p><strong>{t.newRuns}:</strong> {plan.newRuns} · <strong>{t.reusedRuns}:</strong> {plan.reusedRuns}</p>
      <h3>{t.calcs}</h3>
      {plan.calculations.length === 0 ? <p className="workbench-empty">—</p> : (
        <table className="workbench-table">
          <thead><tr><th>{t.calcIndex}</th><th>{t.calcVaried}</th><th>{t.calcValue}</th><th>{t.calcFamily}</th><th>{t.calcStatus}</th></tr></thead>
          <tbody>
            {plan.calculations.map((entry) => (
              <tr key={entry.index}><td>{entry.index}</td><td>{entry.varied}</td><td>{String(entry.value)}</td><td>{entry.family}</td><td>{entry.reused ? t.reused : t.newRun}</td></tr>
            ))}
          </tbody>
        </table>
      )}
      <h3>{t.estimate}</h3>
      <p className="workbench-empty">{t.estimateNone}</p>
      <PerformanceHistory language={language} mode="eligibility" planQuery={planQuery} />
      {desktop && (
        <div className="workbench-row">
          <button className="button button-secondary" type="button" onClick={() => void exportCurrentPlan()} disabled={!canSavePlan}>{t.exportPlan}</button>
        </div>
      )}
      {desktop && (
        <div className="workbench-detail">
          <h3>{t.savedPlansTitle}</h3>
          {planStoreState.status === "error" && <p role="alert" className="workbench-error">{t.error}: {planStoreState.message}</p>}
          {planStoreState.message && planStoreState.status === "ready" && <p role="status">{planStoreState.message}</p>}
          {savedPlans.length === 0 ? <p className="workbench-empty">{t.noSavedPlans}</p> : (
            <table className="workbench-table">
              <thead><tr><th>ID</th><th>{t.kind}</th><th>{t.calcStatus}</th><th /></tr></thead>
              <tbody>
                {savedPlans.map((item) => (
                  <tr key={item.plan_id}>
                    <td>{item.plan_id}</td>
                    <td>{item.kind}</td>
                    <td>{t.plannedStatus}</td>
                    <td className="workbench-row">
                      <button type="button" className="button button-secondary" onClick={() => void openSavedPlan(item.plan_id)}>{t.openPlan}</button>
                      <button type="button" className="button button-secondary" onClick={() => void duplicateSavedPlan(item)}>{t.duplicatePlan}</button>
                      <button type="button" className="button button-secondary" onClick={() => void discardSavedPlan(item.plan_id)}>{t.discardPlan}</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {openPlan && (
            <div className="workbench-detail" aria-label={t.planDetail}>
              <h4>{openPlan.plan_id}</h4>
              <p className="workbench-status"><strong>{t.plannedStatus}</strong></p>
              <p className="workbench-muted">{t.planNotStartedNote}</p>
              <table className="workbench-table">
                <thead><tr><th>{t.calcIndex}</th><th>{t.calcVaried}</th><th>{t.calcValue}</th><th>{t.calcFamily}</th><th>{t.calcStatus}</th></tr></thead>
                <tbody>
                  {openPlan.calculations.map((entry, index) => (
                    <tr key={index}><td>{String(entry.index ?? index + 1)}</td><td>{String(entry.varied ?? "")}</td><td>{String(entry.value ?? "")}</td><td>{String(entry.family ?? "")}</td><td>{entry.reused === true ? t.reused : t.newRun}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      <div className="workbench-row">
        <button className="button button-primary" type="button" onClick={() => void savePlan()} disabled={!canSavePlan || saveState.status === "saving"}>{t.savePlan}</button>
        {!canSavePlan && <p className="workbench-muted">{t.savePlanBlocked}</p>}
      </div>
      {saveState.status !== "idle" && (
        <p role="status" className={saveState.status === "error" ? "workbench-error" : undefined}>
          {saveState.status === "saving" ? t.saving : saveState.message}
          {saveState.status === "saved" && saveState.files && <> ({saveState.files.map((f) => `${f.name} sha256=${f.sha256.slice(0, 12)}…`).join("; ")})</>}
        </p>
      )}
    </section>
  );

  const renderReports = () => (
    <section aria-labelledby="wb-reports">
      <h2 id="wb-reports">{LABELS.reports[language]}</h2>
      <ReportBuilder language={language} desktop={desktop} studies={studies.list} selection={evidenceSelection} onSelection={setEvidenceSelection} />
      <h3>{language === "es" ? "Informe de materiales y planes de la sesión" : "Session materials and plans report"}</h3>
      <p className="workbench-muted">{t.reportNote}</p>
      <button className="button button-primary" type="button" onClick={() => void exportReport()} disabled={reportState.status === "saving"}>{t.reportBuild}</button>
      {reportState.status !== "idle" && <p role="status" className={reportState.status === "error" ? "workbench-error" : undefined}>{reportState.status === "saving" ? t.saving : reportState.message}</p>}
    </section>
  );

  const renderEvidence = () => (
    <section aria-labelledby="wb-evidence">
      <h2 id="wb-evidence">{LABELS.evidence[language]}</h2>
      <p className="workbench-muted">{t.evidenceNote}</p>
      <button className="button button-secondary" type="button" onClick={() => void loadStudies()} disabled={studies.status === "loading"}>{t.evidenceLoad}</button>
      {studies.status === "loading" && <p role="status">{t.evidenceLoading}</p>}
      {studies.status === "error" && <p role="alert" className="workbench-error">{t.error}: {studies.message}</p>}
      {studies.status === "ready" && studies.list && !studies.list.available && <p role="status">{t.evidenceUnavailable}{studies.list.reason ? ` (${studies.list.reason})` : ""}</p>}
      {studies.status === "ready" && studies.list?.available && studies.list.studies.length === 0 && <p className="workbench-empty">{t.evidenceEmpty}</p>}
      {studies.status === "ready" && studies.list?.available && studies.list.studies.length > 0 && (
        <table className="workbench-table">
          <thead><tr><th>ID</th><th>{t.title}</th><th>{t.kindCol}</th><th>{t.origin}</th><th>{t.integrity}</th></tr></thead>
          <tbody>
            {studies.list.studies.map((study) => (
              <tr key={study.id}>
                <td>{study.id}</td>
                <td>{study.title}</td>
                <td>{study.kind}</td>
                <td>{ORIGIN_TEXT[study.label_origin][language]}</td>
                <td>{INTEGRITY_TEXT[study.integrity][language]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <EvidenceCenter language={language} desktop={desktop} studies={studies.list} selection={evidenceSelection} onSelection={setEvidenceSelection} />
    </section>
  );

  const renderBody = () => {
    switch (section) {
      case "materials": return renderMaterials();
      case "campaigns": return renderCampaigns();
      case "reports": return renderReports();
      case "evidence": return renderEvidence();
      case "calculations": return <PerformanceHistory language={language} mode="history" />;
      case "convergence": return <ScientificStudiesView language={language} desktop={desktop} kinds={["convergence"]} />;
      case "eos": return <ScientificStudiesView language={language} desktop={desktop} kinds={["eos-synthetic"]} />;
      default:
        return (
          <section aria-labelledby={`wb-${section}`}>
            <h2 id={`wb-${section}`}>{LABELS[section][language]}</h2>
            <p className="workbench-empty">{NOT_CONNECTED_TEXT[language]}</p>
          </section>
        );
    }
  };

  return (
    <div className="scientific-workbench">
      <header className="workbench-header">
        <p className="section-kicker">{t.heading}</p>
        <h1>{structure?.name ?? t.heading}</h1>
      </header>
      <StoreRecoveryPanel
        language={language}
        materials={{ listing: materialListing, error: listingErrors.materials }}
        plans={{ listing: planListing, error: listingErrors.plans }}
        performance={{ listing: performanceListing, error: listingErrors.performance }}
      />
      <div className="workbench-layout">
        <nav aria-label={t.nav} className="workbench-nav">
          <p className="workbench-muted">{t.navigate}</p>
          <div role="tablist" aria-orientation="vertical">
            {WORKBENCH_SECTIONS.map((key, index) => (
              <button
                key={key}
                ref={(element) => { tabs.current[index] = element; }}
                type="button"
                role="tab"
                id={`wb-tab-${key}`}
                aria-selected={section === key}
                aria-controls={`wb-panel-${key}`}
                tabIndex={section === key ? 0 : -1}
                className={section === key ? "workbench-tab is-active" : "workbench-tab"}
                onClick={() => setSection(key)}
                onKeyDown={(event) => onTabKey(event, index)}
              >
                {LABELS[key][language]}
                {!CONNECTED_SECTIONS.includes(key) && <span className="workbench-badge">{language === "es" ? "no conectada" : "not connected"}</span>}
              </button>
            ))}
          </div>
        </nav>
        <div role="tabpanel" id={`wb-panel-${section}`} aria-labelledby={`wb-tab-${section}`} className="workbench-panel">
          {renderBody()}
        </div>
      </div>
    </div>
  );
}
