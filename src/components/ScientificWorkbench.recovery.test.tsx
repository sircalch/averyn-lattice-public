import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ScientificWorkbench } from "./ScientificWorkbench";
import { cellFromParameters, type AtomicSite, type StructureData, type Vec3 } from "../core/structure";
import { materialFromStructure } from "../core/materialModel";
import { toStoredMaterial, type StoredMaterial } from "../core/materialStore";
import { LISTING_SCHEMA, parseStoreListing, type StoreListing } from "../core/storeListing";

// Desktop path with the three stores replaced at their Tauri boundary. The listing shape is the real contract, parsed by the real code.
vi.mock("../core/desktopHost", () => ({ isDesktopHost: vi.fn(() => true) }));
vi.mock("../core/engineBridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/engineBridge")>();
  return { ...actual, isDesktopHost: vi.fn(() => true) };
});
vi.mock("../core/materialStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/materialStore")>();
  return { ...actual, listStoredMaterials: vi.fn(), createStoredMaterial: vi.fn(), deleteStoredMaterial: vi.fn() };
});
vi.mock("../core/planStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/planStore")>();
  return { ...actual, listCampaignPlans: vi.fn(), createCampaignPlan: vi.fn(), loadCampaignPlan: vi.fn(), discardCampaignPlan: vi.fn() };
});
vi.mock("../core/performanceStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/performanceStore")>();
  return { ...actual, listPerformanceImports: vi.fn(), loadPerformanceImport: vi.fn(), importPerformanceSource: vi.fn(), discardPerformanceImport: vi.fn() };
});

import { listStoredMaterials } from "../core/materialStore";
import { listCampaignPlans } from "../core/planStore";
import { listPerformanceImports } from "../core/performanceStore";

const asRecord = <T,>(value: unknown) => value as T;

function listing<T extends { id: string }>(records: T[], rejected: Array<{ file: string; category: string }> = []): StoreListing<T> {
  return parseStoreListing(
    {
      schema: LISTING_SCHEMA,
      status: rejected.length === 0 ? "complete" : "partial",
      counts: { valid: records.length, rejected: rejected.length },
      records,
      rejected: rejected.map((r) => ({ ...r, reason: "fixed backend reason" })),
    },
    asRecord<T>,
  );
}

function structure(): StructureData {
  const cell = cellFromParameters([4.05, 4.05, 4.05], [90, 90, 90]);
  const fractionals: Vec3[] = [[0, 0, 0], [0.5, 0.5, 0], [0.5, 0, 0.5], [0, 0.5, 0.5]];
  const sites: AtomicSite[] = fractionals.map((fractional, index) => ({
    id: `s${index}`, label: `Al${index + 1}`, element: "Al", fractional,
    position: [0, 1, 2].map((axis) => fractional[0] * cell.vectors[0][axis]! + fractional[1] * cell.vectors[1][axis]! + fractional[2] * cell.vectors[2][axis]!) as unknown as Vec3,
  }));
  return { name: "synthetic", filename: "synthetic.cif", format: "cif", sourceText: "", sites, cell, pbc: [true, true, true], warnings: [], metadata: {} };
}

async function storedMaterial(id: string): Promise<StoredMaterial> {
  return toStoredMaterial({ id, record: materialFromStructure(structure()), registeredUtc: "2026-11-11T10:00:00Z" });
}

const plan = (planId: string, materialId: string) => ({
  schema: "averyn.campaign-plan/1",
  plan_id: planId,
  status: "planned_not_started",
  kind: "kpoint-convergence",
  material_id: materialId,
  created_utc: "2026-11-11T10:00:00Z",
  calculations: [],
  provenance: { engine_started: false },
});

const materialsMock = vi.mocked(listStoredMaterials);
const plansMock = vi.mocked(listCampaignPlans);
const performanceMock = vi.mocked(listPerformanceImports);

beforeEach(() => {
  materialsMock.mockReset();
  plansMock.mockReset();
  performanceMock.mockReset();
  plansMock.mockResolvedValue(listing([]));
  performanceMock.mockResolvedValue(listing([]));
});
afterEach(() => cleanup());

function openWorkbench() {
  return render(<ScientificWorkbench language="es" structure={undefined} />);
}

describe("Scientific Workbench: recovery of a partial store", () => {
  it("lists the valid material, warns about the rejected file, and never shows the rejected file as a valid row", async () => {
    const valid = await storedMaterial("mat-valid-0001");
    materialsMock.mockResolvedValue(listing([valid], [{ file: "mat-broken-0002", category: "invalid_json" }]));
    openWorkbench();
    const panel = await screen.findByTestId("store-recovery-panel");
    expect(within(panel).getByText("Se cargaron 1 de 2 registros. Un archivo no pudo validarse y permanece sin modificaciones.")).toBeTruthy();
    expect(await screen.findByText("mat-valid-0001")).toBeTruthy();
    // The table holds only the valid record; the damaged one appears only in the recovery panel's list of rejected records.
    const tables = document.querySelectorAll("table.workbench-table");
    const rowsText = Array.from(tables).map((t) => t.textContent ?? "").join("\n");
    expect(rowsText).not.toContain("mat-broken-0002");
  });

  it("keeps the recovery information visible after changing section", async () => {
    materialsMock.mockResolvedValue(listing([], [{ file: "mat-only-0003", category: "structurally_invalid" }]));
    openWorkbench();
    expect(await screen.findByTestId("store-recovery-partial")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: /Planificador/ }));
    expect(screen.getByTestId("store-recovery-panel")).toBeTruthy();
    expect(screen.getByTestId("store-recovery-partial").textContent).toContain("Se cargaron 0 de 1 registros.");
  });

  it("shows a global failure of the material store as a failure, with no record shown as valid", async () => {
    materialsMock.mockRejectedValue(new Error("The local material store could not be inspected."));
    openWorkbench();
    expect(await screen.findByTestId("store-recovery-global-error")).toBeTruthy();
    expect(screen.getByTestId("store-recovery-global-error").textContent).toContain("Ninguno de sus registros se muestra como válido");
    expect(screen.queryByTestId("store-recovery-partial")).toBeNull();
  });

  it("reports a plan whose material is not among the saved materials, without modifying the plan", async () => {
    const valid = await storedMaterial("mat-valid-0004");
    materialsMock.mockResolvedValue(listing([valid]));
    plansMock.mockResolvedValue(listing([plan("plan-20261111100000-ref1", "mat-gone-0005")] as never) as never);
    openWorkbench();
    const unresolved = await screen.findByTestId("store-recovery-unresolved");
    expect(unresolved.textContent).toContain("El plan plan-20261111100000-ref1 apunta al material mat-gone-0005");
    expect(screen.queryByTestId("store-recovery-partial")).toBeNull();
    // Nothing offered to the user changes the plan.
    expect(within(screen.getByTestId("store-recovery-panel")).queryAllByRole("button")).toHaveLength(0);
  });

  it("warns about a partial performance history, and that warning survives a change of section", async () => {
    materialsMock.mockResolvedValue(listing([]));
    performanceMock.mockResolvedValue(listing([], [{ file: "perf-src-0000000000000008", category: "integrity_mismatch" }]));
    openWorkbench();
    const block = await screen.findByTestId("store-recovery-partial");
    expect(block.textContent).toContain("Historial de rendimiento");
    expect(block.textContent).toContain("Se cargaron 0 de 1 registros.");
    fireEvent.click(screen.getByRole("tab", { name: /Planificador/ }));
    await waitFor(() => expect(screen.getByTestId("store-recovery-partial").textContent).toContain("Historial de rendimiento"));
  });

  it("shows no recovery panel when every store is complete", async () => {
    materialsMock.mockResolvedValue(listing([await storedMaterial("mat-valid-0006")]));
    openWorkbench();
    await screen.findByText("mat-valid-0006");
    expect(screen.queryByTestId("store-recovery-panel")).toBeNull();
  });
});
