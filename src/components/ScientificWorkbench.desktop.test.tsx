import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ScientificWorkbench } from "./ScientificWorkbench";
import { cellFromParameters, type AtomicSite, type StructureData, type Vec3 } from "../core/structure";
import { materialFromStructure } from "../core/materialModel";
import { toStoredMaterial, type StoredMaterial } from "../core/materialStore";

// Desktop path: the store bridge is replaced at its Tauri boundary; the record construction is the real code.
vi.mock("../core/desktopHost", () => ({ isDesktopHost: vi.fn(() => true) }));
vi.mock("../core/engineBridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/engineBridge")>();
  return { ...actual, isDesktopHost: vi.fn(() => true) };
});
vi.mock("../core/materialStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/materialStore")>();
  return { ...actual, listStoredMaterials: vi.fn(), createStoredMaterial: vi.fn(), deleteStoredMaterial: vi.fn() };
});

import { createStoredMaterial, deleteStoredMaterial, listStoredMaterials } from "../core/materialStore";
import { createCampaignPlan, discardCampaignPlan, listCampaignPlans, loadCampaignPlan } from "../core/planStore";

// Synthetic fixture (element symbol used only to pass validation; the geometry is a test cell).
function structure(): StructureData {
  const cell = cellFromParameters([4.05, 4.05, 4.05], [90, 90, 90]);
  const fractionals: Vec3[] = [[0, 0, 0], [0.5, 0.5, 0], [0.5, 0, 0.5], [0, 0.5, 0.5]];
  const sites: AtomicSite[] = fractionals.map((fractional, index) => ({
    id: `s${index}`, label: `Al${index + 1}`, element: "Al", fractional,
    position: [0, 1, 2].map((axis) => fractional[0] * cell.vectors[0][axis]! + fractional[1] * cell.vectors[1][axis]! + fractional[2] * cell.vectors[2][axis]!) as unknown as Vec3,
  }));
  return { name: "synthetic", filename: "synthetic.cif", format: "cif", sourceText: "", sites, cell, pbc: [true, true, true], warnings: [], metadata: {} };
}

// A complete listing with the given valid records (the contract of the store listing).
const asListing = <T,>(records: T[]) => ({ status: "complete" as const, valid: records.length, rejected: [], records });

const listMock = vi.mocked(listStoredMaterials);
const createMock = vi.mocked(createStoredMaterial);
const deleteMock = vi.mocked(deleteStoredMaterial);

beforeEach(() => {
  listMock.mockReset();
  createMock.mockReset();
  deleteMock.mockReset();
  createMock.mockResolvedValue("mat-x");
  deleteMock.mockResolvedValue(true);
});
afterEach(() => cleanup());

vi.mock("../core/planStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/planStore")>();
  return { ...actual, listCampaignPlans: vi.fn(), createCampaignPlan: vi.fn(), loadCampaignPlan: vi.fn(), discardCampaignPlan: vi.fn() };
});

describe("desktop material store", () => {
  it("shows the records the backend holds when the workbench opens", async () => {
    const stored: StoredMaterial = await toStoredMaterial({ id: "mat-1-aaaa", record: materialFromStructure(structure()), registeredUtc: "2026-11-11T10:00:00Z" });
    listMock.mockResolvedValue(asListing([stored]));
    render(<ScientificWorkbench language="en" structure={undefined} />);
    expect(await screen.findByText("mat-1-aaaa")).toBeTruthy();
    expect(screen.getByText(/survive closing the app/)).toBeTruthy();
  });

  it("saves a newly registered structure to the store before showing it as saved", async () => {
    listMock.mockResolvedValue(asListing([]));
    render(<ScientificWorkbench language="en" structure={structure()} />);
    await waitFor(() => expect(listMock).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Register current structure" }));
    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
    const sent = createMock.mock.calls[0]![0];
    expect(sent.id).toMatch(/^mat-[a-z0-9-]+$/);
    expect(sent.identity.exact_key_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(await screen.findByText("Record saved in the application store.")).toBeTruthy();
  });

  it("reports a backend refusal instead of showing the record as saved", async () => {
    listMock.mockResolvedValue(asListing([]));
    createMock.mockRejectedValue(new Error("Material identifier already exists or could not be saved."));
    render(<ScientificWorkbench language="en" structure={structure()} />);
    await waitFor(() => expect(listMock).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Register current structure" }));
    await waitFor(() => expect(screen.getAllByRole("alert").some((node) => (node.textContent ?? "").includes("already exists"))).toBe(true));
    expect(screen.queryByText("Record saved in the application store.")).toBeNull();
  });

  it("deletes a stored record only after explicit confirmation", async () => {
    const stored = await toStoredMaterial({ id: "mat-2-bbbb", record: materialFromStructure(structure()), registeredUtc: "2026-11-11T10:00:00Z" });
    listMock.mockResolvedValue(asListing([stored]));
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<ScientificWorkbench language="en" structure={undefined} />);
    await screen.findByText("mat-2-bbbb");
    fireEvent.click(screen.getByRole("button", { name: "mat-2-bbbb" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete saved record" }));
    expect(deleteMock).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Delete saved record" }));
    await waitFor(() => expect(deleteMock).toHaveBeenCalledWith("mat-2-bbbb"));
    expect(within(screen.getByRole("tabpanel")).queryByText("mat-2-bbbb")).toBeNull();
    confirm.mockRestore();
  });
});

const planList = vi.mocked(listCampaignPlans);
const planCreate = vi.mocked(createCampaignPlan);
const planLoad = vi.mocked(loadCampaignPlan);
const planDiscard = vi.mocked(discardCampaignPlan);

function storedPlan(id: string) {
  return {
    schema: "averyn.campaign-plan/1",
    plan_id: id,
    status: "planned_not_started",
    kind: "kpoint-convergence",
    material_id: "mat-1-aaaa",
    created_utc: "2026-11-11T10:00:00Z",
    calculations: [{ index: 1, varied: "kMesh", value: 12, family: "monkhorst-pack", reused: false }],
    provenance: { engine_started: false, created_by: "averyn-scientific-workbench" },
  };
}

describe("desktop campaign plan store", () => {
  beforeEach(() => {
    planList.mockReset();
    planCreate.mockReset();
    planLoad.mockReset();
    planDiscard.mockReset();
    planList.mockResolvedValue(asListing([]));
    listMock.mockResolvedValue(asListing([]));
    planCreate.mockImplementation(async (plan) => String(plan.plan_id));
  });

  async function registeredWorkbench() {
    listMock.mockResolvedValue(asListing([]));
    const view = render(<ScientificWorkbench language="en" structure={structure()} />);
    await waitFor(() => expect(listMock).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Register current structure" }));
    await waitFor(() => expect(createMock).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("tab", { name: /Campaign Planner/ }));
    fireEvent.change(screen.getByLabelText(/Registered material/), { target: { value: createMock.mock.calls[0]![0].id } });
    return view;
  }

  it("saves a planning document that states nothing was started and uses backend-valid fields", async () => {
    await registeredWorkbench();
    fireEvent.click(screen.getByRole("button", { name: /Save plan/ }));
    await waitFor(() => expect(planCreate).toHaveBeenCalledTimes(1));
    const sent = planCreate.mock.calls[0]![0];
    expect(String(sent.plan_id)).toMatch(/^plan-[0-9]{14}-[a-z0-9]{4}$/);
    expect(sent.status).toBe("planned_not_started");
    expect((sent.provenance as Record<string, unknown>).engine_started).toBe(false);
    expect(String(sent.created_utc)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(await screen.findByText(/No calculation was started/)).toBeTruthy();
  });

  it("lists saved plans and opens one with the not-started note", async () => {
    planList.mockResolvedValue(asListing([storedPlan("plan-20261111100000-abcd")]));
    planLoad.mockResolvedValue(storedPlan("plan-20261111100000-abcd"));
    render(<ScientificWorkbench language="en" structure={undefined} />);
    fireEvent.click(screen.getByRole("tab", { name: /Campaign Planner/ }));
    expect(await screen.findByText("plan-20261111100000-abcd")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    await waitFor(() => expect(planLoad).toHaveBeenCalledWith("plan-20261111100000-abcd"));
    expect(await screen.findByText("No calculation has been run for this plan. It is a planning document only.")).toBeTruthy();
  });

  it("duplicates a plan as a new identifier and keeps the original untouched", async () => {
    const original = storedPlan("plan-20261111100000-abcd");
    planList.mockResolvedValue(asListing([original]));
    render(<ScientificWorkbench language="en" structure={undefined} />);
    fireEvent.click(screen.getByRole("tab", { name: /Campaign Planner/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Duplicate as new plan" }));
    await waitFor(() => expect(planCreate).toHaveBeenCalledTimes(1));
    const copy = planCreate.mock.calls[0]![0];
    expect(copy.plan_id).not.toBe(original.plan_id);
    expect(copy.duplicated_from).toBe(original.plan_id);
    expect(copy.status).toBe("planned_not_started");
  });

  it("discards a saved plan only after confirmation", async () => {
    planList.mockResolvedValue(asListing([storedPlan("plan-20261111100000-abcd")]));
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<ScientificWorkbench language="en" structure={undefined} />);
    fireEvent.click(screen.getByRole("tab", { name: /Campaign Planner/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
    expect(planDiscard).not.toHaveBeenCalled();
    confirm.mockRestore();
  });
});
