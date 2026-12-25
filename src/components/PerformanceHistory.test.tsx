import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PerformanceHistory } from "./PerformanceHistory";
import type { PlanQuery } from "../core/performanceRecords";

// Only the desktop bridge and the backend commands are replaced. The records are synthetic and labelled as such.
vi.mock("../core/desktopHost", () => ({ isDesktopHost: vi.fn(() => true) }));
vi.mock("../core/engineBridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/engineBridge")>();
  return { ...actual, isDesktopHost: vi.fn(() => true) };
});
vi.mock("../core/performanceStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/performanceStore")>();
  return {
    ...actual,
    listPerformanceImports: vi.fn(),
    loadPerformanceImport: vi.fn(),
    importPerformanceSource: vi.fn(),
    discardPerformanceImport: vi.fn(),
  };
});

import { discardPerformanceImport, importPerformanceSource, listPerformanceImports, loadPerformanceImport } from "../core/performanceStore";

const SHA = "a".repeat(64);
const record = (id: string, run: string, kind: "evaluation_wall_clock" | "run_elapsed", overrides: Record<string, unknown> = {}) => ({
  schema: "averyn.performance-record/1",
  id,
  run_id: run,
  kind,
  engine: { name: "GPAW", version: "0.0-synthetic" },
  material: { formula: "Cu", provenance: "document.scope" },
  atom_count: 1,
  cutoff: { value: 500, unit: "eV" },
  kmesh: [16, 16, 16],
  kmesh_policy: "monkhorst-pack",
  irreducible_points: null,
  smearing: { value: 0.0136, unit: "eV" },
  timing: { seconds: 20, unit: "s", source_field: "evaluations[].duration_seconds" },
  hardware: { platform: "synthetic-platform", documented: false, missing: ["cpu", "memory", "core_count"] },
  started_utc: null,
  source: { file_name: "synthetic.json", file_sha256: SHA, source_schema: "mmp.cu-gpaw-bulk-eos-screen/1", adapter: "cu-screen-adapter/1", evaluation_index: 1 },
  validation: "validated",
  missing: [],
  ...overrides,
});
const stored = {
  id: "perf-src-aaaaaaaaaaaaaaaa",
  schema: "averyn.performance-import/1",
  source: { file_name: "synthetic.json", file_sha256: SHA, bytes: 100, source_schema: "mmp.cu-gpaw-bulk-eos-screen/1", adapter: "cu-screen-adapter/1", imported_unix_seconds: 1 },
  verification: { sha256_computed_by: "backend", bytes_read: 100 },
  records: [record("r-1", "run-a", "evaluation_wall_clock"), record("r-2", "run-a", "run_elapsed", { timing: { seconds: 150, unit: "s", source_field: "elapsed_seconds" } })],
  refused: [{ location: "evaluations[3]", reason: "duration_seconds is missing" }],
  notice: "synthetic",
};
const summary = { id: stored.id, file_name: "synthetic.json", file_sha256: SHA, source_schema: "mmp.cu-gpaw-bulk-eos-screen/1", records: 2, refused: 1 };

// A complete listing with the given valid records (the contract of the store listing).
const asListing = <T,>(records: T[]) => ({ status: "complete" as const, valid: records.length, rejected: [], records });

const list = vi.mocked(listPerformanceImports);
const load = vi.mocked(loadPerformanceImport);
const importMock = vi.mocked(importPerformanceSource);
const discardMock = vi.mocked(discardPerformanceImport);

beforeEach(() => {
  list.mockReset();
  load.mockReset();
  importMock.mockReset();
  discardMock.mockReset();
  list.mockResolvedValue(asListing([]));
  load.mockResolvedValue(stored as never);
});
afterEach(() => cleanup());

describe("computational history panel", () => {
  it("shows an honest empty state when nothing has been imported", async () => {
    render(<PerformanceHistory language="en" mode="history" />);
    expect(await screen.findByText(/No history imported/)).toBeTruthy();
  });

  it("lists imports, opens one, and separates evaluation time from run total", async () => {
    list.mockResolvedValue(asListing([summary]));
    render(<PerformanceHistory language="en" mode="history" />);
    fireEvent.click(await screen.findByRole("button", { name: "synthetic.json" }));
    expect(await screen.findByText("Per-evaluation time")).toBeTruthy();
    expect(screen.getByText("Run total time")).toBeTruthy();
    expect(screen.getAllByText(/not documented/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/duration_seconds is missing/).length).toBeGreaterThan(0);
  });

  it("reports a successful import and a repeated import without duplicating", async () => {
    importMock.mockResolvedValueOnce({ status: "imported", id: stored.id, records: 2 });
    render(<PerformanceHistory language="en" mode="history" />);
    fireEvent.click(await screen.findByRole("button", { name: "Import historical file" }));
    expect(await screen.findByText(/saved in the application history/)).toBeTruthy();
    importMock.mockResolvedValueOnce({ status: "already_imported", id: stored.id });
    fireEvent.click(screen.getByRole("button", { name: "Import historical file" }));
    expect(await screen.findByText(/not duplicated/)).toBeTruthy();
  });

  it("shows a cancelled import as nothing written", async () => {
    importMock.mockResolvedValueOnce({ status: "cancelled" });
    render(<PerformanceHistory language="en" mode="history" />);
    fireEvent.click(await screen.findByRole("button", { name: "Import historical file" }));
    expect(await screen.findByText("Import cancelled. Nothing was written.")).toBeTruthy();
  });

  it("discards an import only after explicit confirmation", async () => {
    list.mockResolvedValue(asListing([summary]));
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<PerformanceHistory language="en" mode="history" />);
    fireEvent.click(await screen.findByRole("button", { name: "Discard import" }));
    expect(discardMock).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Discard import" }));
    await waitFor(() => expect(discardMock).toHaveBeenCalledWith(stored.id));
    confirm.mockRestore();
  });

  it("shows the reason when the backend refuses to list", async () => {
    list.mockRejectedValue(new Error("A stored import is not valid JSON."));
    render(<PerformanceHistory language="en" mode="history" />);
    expect((await screen.findByRole("alert")).textContent).toContain("not valid JSON");
  });
});

describe("eligibility for the plan", () => {
  const plan: PlanQuery = { engine: "GPAW", atomCount: 1, kmesh: [16, 16, 16], cutoffEv: 500, smearingEv: null, formula: "Cu" };

  it("reports the independence state with its explanation, never an estimate, for correlated runs", async () => {
    list.mockResolvedValue(asListing([summary]));
    load.mockResolvedValue(stored as never);
    render(<PerformanceHistory language="en" mode="eligibility" planQuery={plan} />);
    expect((await screen.findByTestId("eligibility-state")).textContent).toContain("INDEPENDENCE NOT ESTABLISHED");
    expect(screen.getByText(/Hardware is not documented/)).toBeTruthy();
  });

  it("states that the history cannot be evaluated when the plan lacks a cutoff", () => {
    render(<PerformanceHistory language="en" mode="eligibility" planQuery={null} />);
    expect(screen.getByText(/lacks a cutoff or a material/)).toBeTruthy();
  });

  it("does not stop the planner when there is no history at all", async () => {
    render(<PerformanceHistory language="en" mode="eligibility" planQuery={plan} />);
    await waitFor(() => expect(list).toHaveBeenCalled());
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("outside the desktop application", () => {
  it("says the history needs the desktop application instead of pretending to have data", async () => {
    const engine = await import("../core/desktopHost");
    vi.mocked(engine.isDesktopHost).mockReturnValueOnce(false);
    render(<PerformanceHistory language="en" mode="history" />);
    expect(screen.getByText("The history is only available in the desktop application.")).toBeTruthy();
    expect(list).not.toHaveBeenCalled();
  });
});
