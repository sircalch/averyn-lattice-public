import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ScientificWorkbench } from "./ScientificWorkbench";
import { listGpawStudies, loadGpawStudy } from "../core/gpawStudies";
import { EOS_MODELS } from "../core/eosFit";
import { invoke } from "@tauri-apps/api/core";

// Deterministic interface test for the two engine states the supervisor reports: a busy engine and a timed-out operation.
// Only the Tauri boundary is replaced (`invoke`). The real `runEosFit`, the real `parseEosFitResult` and the real EOS view run,
// with the exact messages the Rust supervisor returns (src-tauri/src/engine.rs). This does NOT prove a real saturation or timeout
// of the packaged application; that is documented as NOT RUN in the acceptance matrix.
const BUSY = "Too many engine fits are already running. Wait for one to finish and try again.";
const TIMEOUT = "The engine operation exceeded its time limit and was stopped.";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../core/desktopHost", () => ({ isDesktopHost: vi.fn(() => true) }));

vi.mock("../core/engineBridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/engineBridge")>();
  return { ...actual, isDesktopHost: vi.fn(() => true) };
});

vi.mock("../core/gpawStudies", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/gpawStudies")>();
  return { ...actual, listGpawStudies: vi.fn(), loadGpawStudy: vi.fn() };
});

const invokeMock = vi.mocked(invoke);
const listMock = vi.mocked(listGpawStudies);
const loadMock = vi.mocked(loadGpawStudy);

// A verified study entry is required for the EOS detail to render. The document is a synthetic demonstration fixture.
const index = {
  available: true,
  studies: [{ id: "synthetic-eos-b", kind: "eos-synthetic" as const, title: "SYNTHETIC EOS demonstration", label_origin: "synthetic" as const, integrity: "verified" as const }],
};
const study = {
  schema: "averyn.gpaw-study/1",
  id: "synthetic-eos-b",
  kind: "eos-synthetic" as const,
  title: "SYNTHETIC EOS demonstration",
  warning: "Synthetic data for an interface test.",
  label_origin: "synthetic" as const,
  truth: { v0_ang3_per_atom: 16.5, e0_ev_per_atom: -3.7, b0_gpa: 75, b1: 4.5 },
  volumes_ang3_per_atom: [15, 16, 17, 18],
  energies_ev_per_atom: [-3.6, -3.7, -3.65, -3.5],
  fits: [],
  verdict: "synthetic",
  reference_published: { v0_ang3_per_atom: 16.5, b0_gpa: 75, b1: 4.5, source: "synthetic reference for an interface test" },
};

// A complete response in the shape parseEosFitResult accepts, for the retry that must succeed.
function validFit(model: (typeof EOS_MODELS)[number]) {
  return {
    schema: "averyn.eos-fit/1",
    data_origin: "synthetic",
    model,
    n_points: 4,
    software: { ase_version: "3.29.0" },
    units: {},
    fit: {
      v0_ang3_per_atom: 16.5, e0_ev_per_atom: -3.7, a0_ang: 4.05, b0_gpa: 75, b1: 4.5, b1_defensible: true,
      rms_mev_per_atom: 0.1, max_abs_mev_per_atom: 0.2, inside_interval: true, residuals_mev: [0.1, -0.1, 0.05, -0.05],
      curve: { volume_ang3_per_atom: [15, 16, 17, 18], energy_ev_per_atom: [-3.6, -3.7, -3.65, -3.5] },
    },
    comparison: EOS_MODELS.map((m) => ({ model: m, v0_ang3_per_atom: 16.5, e0_ev_per_atom: -3.7, a0_ang: 4.05, b0_gpa: 75, b1: 4.5, rms_mev_per_atom: 0.1, inside_interval: true })),
    sensitivity: { spread: {}, leave_one_out: [] },
    verdict: "synthetic verdict",
    reasons: [],
    warnings: [],
  };
}

async function openEosWithBusyEngine(firstError: string) {
  invokeMock.mockReset();
  invokeMock.mockImplementation((async (command: string, args?: unknown) => {
    if (command !== "run_eos_fit") throw new Error(`unexpected command ${command}`);
    const first = invokeMock.mock.calls.filter((call) => call[0] === "run_eos_fit").length === 1;
    if (first) throw firstError;
    return validFit((args as { model: (typeof EOS_MODELS)[number] }).model);
  }) as unknown as typeof invoke);
  render(<ScientificWorkbench language="en" structure={undefined} />);
  fireEvent.click(screen.getByRole("tab", { name: /^EOS$/ }));
  fireEvent.click(screen.getByRole("button", { name: "Read studies" }));
  await screen.findByTestId("study-eos");
}

beforeEach(() => {
  listMock.mockReset();
  loadMock.mockReset();
  listMock.mockResolvedValue(index);
  loadMock.mockResolvedValue(study as never);
});
afterEach(() => cleanup());

describe("the EOS view when the engine is busy or the operation times out", () => {
  it("busy: shows the supervisor's message, stops loading, shows no fitted value, and a retry recovers", async () => {
    await openEosWithBusyEngine(BUSY);
    const alert = await within(screen.getByTestId("study-eos")).findByRole("alert");
    expect(alert.textContent).toContain(BUSY);
    const view = screen.getByTestId("study-eos");
    expect(view.querySelector('[aria-live="polite"]')).toBeNull();
    expect(view.querySelectorAll("td.value-cell")).toHaveLength(0);

    // Retry by choosing another model: the view calls the engine again and nothing from the failed attempt is kept.
    fireEvent.change(document.getElementById("study-eos-model") as HTMLSelectElement, { target: { value: "murnaghan" } });
    await waitFor(() => expect(view.querySelectorAll("td.value-cell").length).toBeGreaterThan(0));
    expect(within(screen.getByTestId("study-eos")).queryByRole("alert")).toBeNull();
    expect(invokeMock.mock.calls.filter((call) => call[0] === "run_eos_fit")).toHaveLength(2);
  });

  it("timeout: shows the supervisor's message, stops loading, shows no partial values, and a retry recovers", async () => {
    await openEosWithBusyEngine(TIMEOUT);
    const alert = await within(screen.getByTestId("study-eos")).findByRole("alert");
    expect(alert.textContent).toContain(TIMEOUT);
    const view = screen.getByTestId("study-eos");
    expect(view.querySelector('[aria-live="polite"]')).toBeNull();
    expect(view.querySelectorAll("td.value-cell")).toHaveLength(0);

    fireEvent.change(document.getElementById("study-eos-model") as HTMLSelectElement, { target: { value: "vinet" } });
    await waitFor(() => expect(view.querySelectorAll("td.value-cell").length).toBeGreaterThan(0));
    expect(within(screen.getByTestId("study-eos")).queryByRole("alert")).toBeNull();
  });

  it("the cancel path is not offered: the EOS view has no cancel control", async () => {
    await openEosWithBusyEngine(TIMEOUT);
    await within(screen.getByTestId("study-eos")).findByRole("alert");
    expect(screen.queryByRole("button", { name: /cancel/i })).toBeNull();
  });
});
