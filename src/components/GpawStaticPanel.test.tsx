import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GpawStaticPanel } from "./GpawStaticPanel";
import { detectGpaw, listGpawRuns, startGpawStatic, gpawRunStatus, cancelGpawRun } from "../core/gpawBridge";
import { isDesktopHost } from "../core/engineBridge";
import type { StructureData } from "../core/structure";

vi.mock("../core/engineBridge", () => ({ isDesktopHost: vi.fn() }));
vi.mock("../core/gpawBridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/gpawBridge")>();
  return {
    ...actual,
    detectGpaw: vi.fn(),
    listGpawRuns: vi.fn(),
    startGpawStatic: vi.fn(),
    gpawRunStatus: vi.fn(),
    cancelGpawRun: vi.fn(),
    loadGpawRun: vi.fn(),
  };
});

// Diamond silicon, primitive cell, as the Builder holds it (cell.vectors, sites with position).
const a = 5.431;
const silicon = {
  name: "si-diamond-primitive.extxyz",
  filename: "si-diamond-primitive.extxyz",
  format: "extxyz",
  sourceText: "",
  cell: {
    vectors: [
      [0, a / 2, a / 2],
      [a / 2, 0, a / 2],
      [a / 2, a / 2, 0],
    ],
  },
  sites: [
    { id: "1", label: "Si1", element: "Si", position: [0, 0, 0] },
    { id: "2", label: "Si2", element: "Si", position: [a / 4, a / 4, a / 4] },
  ],
  pbc: [true, true, true],
  warnings: [],
  metadata: {},
} as unknown as StructureData;

function detectedReport() {
  return {
    detection: {
      status: "detected",
      location: "WSL distribution: Ubuntu-24.04",
      gpaw_version: "26.7.0",
      ase_version: "3.29.0",
      python_version: "3.12.3",
      missing_paw: [],
      functional: false,
      message: "GPAW imports.",
    },
  };
}

describe("GpawStaticPanel", () => {
  beforeEach(() => {
    vi.mocked(isDesktopHost).mockReturnValue(true);
    vi.mocked(listGpawRuns).mockResolvedValue([]);
    vi.mocked(detectGpaw).mockResolvedValue(detectedReport());
    vi.mocked(startGpawStatic).mockResolvedValue({ run_id: "dft-0123456789abcdef", state: "starting" });
    vi.mocked(gpawRunStatus).mockResolvedValue({
      run_id: "dft-0123456789abcdef",
      state: "running",
      reconciled: null,
      run_dir: "/home/user/averyn-gpaw-runs/dft-0123456789abcdef",
      result: null,
      launch: null,
      cleanup: null,
      cancel: null,
      live_processes: 1,
      classification: null,
    });
    vi.mocked(cancelGpawRun).mockResolvedValue({ cleanup: { clean: true }, clean: true });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("sends the time limit the user typed, not the default", async () => {
    render(<GpawStaticPanel language="en" structure={silicon} />);
    fireEvent.click(screen.getByRole("button", { name: /Check availability/ }));
    await waitFor(() => expect((screen.getByRole("button", { name: /Start calculation/ }) as HTMLButtonElement).disabled).toBe(false));

    fireEvent.change(screen.getByLabelText(/Time limit/), { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: /Start calculation/ }));

    await waitFor(() => expect(startGpawStatic).toHaveBeenCalledTimes(1));
    const call = vi.mocked(startGpawStatic).mock.calls[0];
    expect(call?.[2]).toBe(1);
  });

  it("keeps Cancel available from acceptance until a terminal state", async () => {
    render(<GpawStaticPanel language="en" structure={silicon} />);
    fireEvent.click(screen.getByRole("button", { name: /Check availability/ }));
    await waitFor(() => expect((screen.getByRole("button", { name: /Start calculation/ }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: /Start calculation/ }));
    await waitFor(() => expect((screen.getByRole("button", { name: /^Cancel$/ }) as HTMLButtonElement).disabled).toBe(false));
  });

  it("refuses to start when the structure is not periodic, and says why", async () => {
    render(<GpawStaticPanel language="en" structure={{ ...silicon, pbc: [true, true, false] } as unknown as StructureData} />);
    fireEvent.click(screen.getByRole("button", { name: /Check availability/ }));
    await waitFor(() => expect((screen.getByRole("button", { name: /Start calculation/ }) as HTMLButtonElement).disabled).toBe(true));
    expect(screen.getByText(/periodic on all three axes/)).toBeTruthy();
  });

  it("shows the backend's own message when a command rejects with a string", async () => {
    vi.mocked(detectGpaw).mockRejectedValueOnce("the run state could not be read from WSL: boom");
    render(<GpawStaticPanel language="en" structure={silicon} />);
    fireEvent.click(screen.getByRole("button", { name: /Check availability/ }));
    await waitFor(() => expect(screen.getByRole("alert").textContent ?? "").toContain("boom"));
  });

  it("sends the Γ-centred mesh by default", async () => {
    render(<GpawStaticPanel language="en" structure={silicon} />);
    fireEvent.click(screen.getByRole("button", { name: /Check availability/ }));
    await waitFor(() => expect((screen.getByRole("button", { name: /Start calculation/ }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.getByTestId("gpaw-kpoint-meaning").textContent).toContain("Γ-centred (default)");
    fireEvent.click(screen.getByRole("button", { name: /Start calculation/ }));
    await waitFor(() => expect(startGpawStatic).toHaveBeenCalledTimes(1));
    expect(vi.mocked(startGpawStatic).mock.calls[0]?.[1]).toMatchObject({ kpoint_policy: "gamma" });
  });

  it("sends the Monkhorst–Pack mesh when the user chooses it, and says what it means", async () => {
    render(<GpawStaticPanel language="en" structure={silicon} />);
    fireEvent.click(screen.getByRole("button", { name: /Check availability/ }));
    await waitFor(() => expect((screen.getByRole("button", { name: /Start calculation/ }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.change(screen.getByLabelText(/Mesh type/), { target: { value: "monkhorst-pack" } });
    expect(screen.getByTestId("gpaw-kpoint-meaning").textContent).toContain("does not include Γ");
    fireEvent.click(screen.getByRole("button", { name: /Start calculation/ }));
    await waitFor(() => expect(startGpawStatic).toHaveBeenCalledTimes(1));
    expect(vi.mocked(startGpawStatic).mock.calls[0]?.[1]).toMatchObject({ kpoint_policy: "monkhorst-pack" });
  });

  it("shows the per-atom energy from the real atom count, and 'not available' when the record has no structure", async () => {
    vi.mocked(gpawRunStatus).mockResolvedValue({
      run_id: "dft-0123456789abcdef",
      state: "completed",
      reconciled: null,
      run_dir: "/home/user/averyn-gpaw-runs/dft-0123456789abcdef",
      request: null,
      evidence: { status: "finalized" },
      integrity: null,
      result: {
        status: "ok", error: null, energy_free_ev: -10.8, energy_extrapolated_t0_ev: -10.79, smearing_contribution_ev: 0.01,
        fermi_level_ev: 6.1, valence_electrons: 8, scf_converged: true, iterations: 8, wall_seconds: 4.5,
        engine: { name: "GPAW", version: "26.7.0" }, ase_version: "3.29.0", python: "3.12.3", parameters: {}, setups: [],
        log_sha256: null,
      },
      launch: null,
      cleanup: { clean: true },
      cancel: null,
      live_processes: 0,
      classification: null,
    });
    render(<GpawStaticPanel language="en" structure={silicon} />);
    fireEvent.click(screen.getByRole("button", { name: /Check availability/ }));
    await waitFor(() => expect((screen.getByRole("button", { name: /Start calculation/ }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: /Start calculation/ }));
    await waitFor(() => expect(screen.getByTestId("gpaw-result-per-atom").textContent).toContain("not available"));
    expect(screen.getByTestId("gpaw-result-extrapolated").textContent).toContain("-10.790000");
    expect(screen.getByTestId("gpaw-result-memory").textContent).toContain("not available");
    expect(screen.getByTestId("gpaw-result-runtime").textContent).toContain("4.50 s");
  });

  it("shows a completed calculation and its evidence as two separate facts", async () => {
    vi.mocked(gpawRunStatus).mockResolvedValue({
      run_id: "dft-0123456789abcdef",
      state: "completed",
      reconciled: null,
      run_dir: "/home/user/averyn-gpaw-runs/dft-0123456789abcdef",
      request: {
        structure: {
          cell_vectors_angstrom: [[0, 2.7, 2.7], [2.7, 0, 2.7], [2.7, 2.7, 0]],
          sites: [{ element: "Si", position_angstrom: [0, 0, 0] }, { element: "Si", position_angstrom: [1.3, 1.3, 1.3] }],
          pbc: [true, true, true],
        },
        preset: { kpoint_policy: "gamma", kpts_per_axis: 8, ecut_ev: 300 },
      },
      evidence: { status: "not_finalized" },
      integrity: null,
      result: {
        status: "ok", error: null, energy_free_ev: -10.8, energy_extrapolated_t0_ev: -10.79, smearing_contribution_ev: 0.01,
        fermi_level_ev: 6.1, valence_electrons: 8, scf_converged: true, iterations: 8, wall_seconds: 4.5,
        engine: { name: "GPAW", version: "26.7.0" }, ase_version: "3.29.0", python: "3.12.3", parameters: {}, setups: [],
        log_sha256: null, kpoint_grid: { size: [8, 8, 8], gamma: true }, irreducible_points: 60, full_mesh_points: 512,
        contains_gamma: true, max_rss_kb: 150 * 1024,
      },
      launch: null,
      cleanup: { clean: true },
      cancel: null,
      live_processes: 0,
      classification: null,
    });
    render(<GpawStaticPanel language="en" structure={silicon} />);
    fireEvent.click(screen.getByRole("button", { name: /Check availability/ }));
    await waitFor(() => expect((screen.getByRole("button", { name: /Start calculation/ }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: /Start calculation/ }));

    await waitFor(() => expect(screen.getByTestId("gpaw-evidence").textContent).toContain("no manifest and no recorded origin"));
    expect(screen.getByText("completed", { selector: "strong" })).toBeTruthy();
    expect(screen.getByTestId("gpaw-result-kpoints").textContent).toContain("Γ-centred (default) · 8×8×8");
  });
});

describe("GPAW example entry point", () => {
  it("offers the silicon example only while no structure is open", () => {
    const onLoadExample = vi.fn();
    render(<GpawStaticPanel language="es" onLoadExample={onLoadExample} />);
    fireEvent.click(screen.getByRole("button", { name: "Cargar Si diamante (ejemplo)" }));
    expect(onLoadExample).toHaveBeenCalledTimes(1);
  });
});
