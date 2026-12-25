import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EnginePilotPanel } from "./EnginePilotPanel";
import { detectLocalEngine, isDesktopHost, listEngineRuns, loadEngineRun, runCopperEos, runCopperStructureStatic, runStructureEos, runStructureOptimize, saveEngineRun, saveEngineResultHandoff, type EngineProgress } from "../core/engineBridge";
import { createEmtStructureInput } from "../core/engineInput";
import { createEngineResultHandoff } from "../core/engineResultHandoff";
import type { StructureData } from "../core/structure";

vi.mock("../core/engineBridge", () => ({
  cancelCopperEos: vi.fn(),
  detectLocalEngine: vi.fn(),
  deleteEngineRun: vi.fn(),
  isDesktopHost: vi.fn(),
  listEngineRuns: vi.fn(),
  loadEngineRun: vi.fn(),
  runCopperEos: vi.fn(),
  runCopperStructureRelax: vi.fn(),
  runCopperStructureStatic: vi.fn(),
  runStructureEos: vi.fn(),
  runStructureOptimize: vi.fn(),
  saveEngineRun: vi.fn(),
  saveEngineResultHandoff: vi.fn(),
}));

vi.mock("../core/engineResultHandoff", () => ({
  createEngineResultHandoff: vi.fn(),
}));

const statusResponse = {
  protocol: "averyn.engine-host/1" as const,
  request_id: "status-1",
  status: "ok" as const,
  result: { schema: "averyn.engine-status/1", software: { ase_version: "3.29.0", python_version: "3.12.10" } },
};

const runResponse = {
  protocol: "averyn.engine-host/1" as const,
  request_id: "run-1",
  status: "ok" as const,
  result: {
    schema: "averyn.engine-pilot/1",
    software: { ase_version: "3.29.0", python_version: "3.12.10", model: "EMT" },
    input: { volume_points: 9, volume_strain_fraction: 0.04 },
    result: { equilibrium_conventional_lattice_angstrom: 3.5898246, bulk_modulus_gpa: 134.4566 },
    external_model_benchmark: {
      reference_equilibrium_lattice_angstrom: 3.5927864930358613,
      reference_bulk_modulus_gpa: 134.776,
      lattice_relative_difference_percent: -0.08244,
      bulk_modulus_relative_difference_percent: -0.23697,
    },
    limitations: [],
  },
};

const relaxResponse = {
  protocol: "averyn.engine-host/1" as const,
  request_id: "relax-1",
  status: "ok" as const,
  result: {
    schema: "averyn.engine-structure-relax-result/1",
    software: { ase_version: "3.29.0", python_version: "3.12.10", model: "EMT", optimizer: "ase.optimize.FIRE" },
    input: { structure_name: "fcc Cu displaced", atom_count: 4, source: { filename: "fcc-cu-displaced.extxyz", byte_length: 234, sha256: "b".repeat(64), hash_basis: "retained-source-bytes" }, max_steps: 100, fmax_ev_per_angstrom: 0.02, max_step_angstrom: 0.08 },
    result: {
      converged: true,
      stopped_reason: "force_threshold",
      steps: 23,
      initial_potential_energy_ev: 0.013279577869857562,
      final_potential_energy_ev: -0.02673371313160544,
      energy_change_ev: -0.040013291001463,
      initial_max_force_ev_per_angstrom: 0.8050985034353522,
      final_max_force_ev_per_angstrom: 0.017632945715913506,
      final_mean_force_ev_per_angstrom: 0.008816472857957128,
      progress_trace: [
        { step: 0, potential_energy_ev: 0.013279577869857562, max_force_ev_per_angstrom: 0.8050985034353522 },
        { step: 23, potential_energy_ev: -0.02673371313160544, max_force_ev_per_angstrom: 0.017632945715913506 },
      ],
      final_positions_angstrom: [[0.02685, 0, 0], [0.02393, 1.8, 1.8], [1.82461, 0, 1.8], [1.82461, 1.8, 0]],
      final_forces_ev_per_angstrom: [],
      final_geometry: {
        cell_vectors_angstrom: [[3.6, 0, 0], [0, 3.6, 0], [0, 0, 3.6]],
        pbc: [true, true, true],
        sites: [
          { id: "0", element: "Cu", position_angstrom: [0.02685, 0, 0] },
          { id: "1", element: "Cu", position_angstrom: [0.02393, 1.8, 1.8] },
          { id: "2", element: "Cu", position_angstrom: [1.82461, 0, 1.8] },
          { id: "3", element: "Cu", position_angstrom: [1.82461, 1.8, 0] },
        ],
      },
    },
    files: [{ name: "relaxation-final-forces.csv", media_type: "text/csv", content: "" }],
    provenance: { limitations: [] },
  },
};

const staticStructureResponse = {
  protocol: "averyn.engine-host/1" as const,
  request_id: "static-1",
  status: "ok" as const,
  result: {
    schema: "averyn.engine-structure-result/1",
    software: { ase_version: "3.29.0", python_version: "3.12.10", model: "Effective Medium Theory (EMT)" },
    input: {
      structure_name: "fcc Cu displaced",
      atom_count: 4,
      coordinate_unit: "angstrom",
      energy_unit: "eV",
      force_unit: "eV/angstrom",
      source: {
        filename: "fcc-cu-displaced.extxyz",
        byte_length: 234,
        sha256: "32bd8d01516212f1747197e8e27d2baca082756ac6c7c92f0d5747aea2db2622",
        hash_basis: "source-text-utf8",
      },
    },
    result: {
      potential_energy_ev: 0.013279577869857562,
      potential_energy_per_atom_ev: 0.013279577869857562 / 4,
      max_force_ev_per_angstrom: 0.8050985034353522,
      mean_force_ev_per_angstrom: 0.41721407256135723,
      forces_ev_per_angstrom: [
        { id: "0", element: "Cu", position_angstrom: [0.1, 0, 0], force_ev_per_angstrom: [-0.8050985034353522, -4.5450993856277705e-15, -1.6965595595053173e-15], force_magnitude_ev_per_angstrom: 0.8050985034353522 },
        { id: "1", element: "Cu", position_angstrom: [0, 1.8, 1.8], force_ev_per_angstrom: [-0.029329641687355412, 3.066991105526995e-15, 1.8839096949108125e-15], force_magnitude_ev_per_angstrom: 0.029329641687355412 },
        { id: "2", element: "Cu", position_angstrom: [1.8, 0, 1.8], force_ev_per_angstrom: [0.41721407256135956, -2.789435349370706e-15, 3.2612801348363973e-16], force_magnitude_ev_per_angstrom: 0.41721407256135956 },
        { id: "3", element: "Cu", position_angstrom: [1.8, 1.8, 0], force_ev_per_angstrom: [0.4172140725613618, -7.144675476244977e-15, -1.1657341758564144e-15], force_magnitude_ev_per_angstrom: 0.4172140725613618 },
      ],
    },
    files: [{
      name: "forces.csv",
      media_type: "text/csv",
      content: "site_id,element\n0,Cu\n1,Cu\n2,Cu\n3,Cu\n",
    }],
    provenance: { limitations: ["ASE/EMT is an approximate model, not DFT."] },
  },
};

const optimizeResponse = {
  protocol: "averyn.engine-host/1" as const,
  request_id: "opt-1",
  status: "ok" as const,
  result: {
    schema: "averyn.engine-structure-optimize-result/1",
    software: { ase_version: "3.29.0", python_version: "3.12.10", platform: "test", calculator: "ase.calculators.emt.EMT", optimizer: "FIRE", model: "Effective Medium Theory (EMT)" },
    input: {
      calculation: "geometry-optimization",
      mode: "positions",
      mode_description: "atomic positions only; cell fixed",
      optimizer: "FIRE",
      calculator: "EMT",
      structure_name: "fcc Cu displaced",
      source: { filename: "fcc-cu-displaced.extxyz", byte_length: 124, sha256: "c".repeat(64), hash_basis: "source-text-utf8" },
      atom_count: 4,
      species: "Cu",
      periodic_boundary_conditions: [true, true, true],
      constraints: ["Cell fixed; periodic on all axes"],
      fmax_ev_per_angstrom: 0.02,
      max_steps: 100,
      max_step_angstrom: 0.08,
      units: { energy: "eV", force: "eV/angstrom", stress: "GPa", length: "angstrom", volume: "angstrom^3" },
      convergence_criterion: "ASE optimizer fmax on atomic forces (and cell generalized forces in cell modes)",
    },
    preflight: { element: "Cu", checks: [] },
    result: {
      converged: true,
      stopped_reason: "fmax_reached",
      steps: 23,
      initial_potential_energy_ev: 0.013279577869857562,
      final_potential_energy_ev: -0.02673371313160544,
      energy_change_ev: -0.03001329100146300,
      initial_max_force_ev_per_angstrom: 0.8050985034353522,
      final_max_force_ev_per_angstrom: 0.017632945715913506,
      final_max_generalized_force: 0.017632945715913506,
      initial_stress: { stress_voigt_gpa: [0, 0, 0, 0, 0, 0], hydrostatic_pressure_gpa: -1.0 },
      final_stress: { stress_voigt_gpa: [-1.1213, -1.1213, -1.1213, 0, 0, 0], hydrostatic_pressure_gpa: -1.1213 },
      initial_cell: { vectors_angstrom: [[3.6, 0, 0], [0, 3.6, 0], [0, 0, 3.6]], lengths_angstrom: [3.6, 3.6, 3.6], angles_degrees: [90, 90, 90], volume_angstrom3: 46.656 },
      final_cell: { vectors_angstrom: [[3.6, 0, 0], [0, 3.6, 0], [0, 0, 3.6]], lengths_angstrom: [3.6, 3.6, 3.6], angles_degrees: [90, 90, 90], volume_angstrom3: 46.656 },
      initial_positions_angstrom: [[0.1, 0, 0], [0, 1.8, 1.8], [1.8, 0, 1.8], [1.8, 1.8, 0]],
      final_positions_angstrom: [[0.02685, 0, 0], [0.02393, 1.8, 1.8], [1.82461, 0, 1.8], [1.82461, 1.8, 0]],
      initial_scaled_positions: [[0.0278, 0, 0], [0, 0.5, 0.5], [0.5, 0, 0.5], [0.5, 0.5, 0]],
      final_scaled_positions: [[0.00746, 0, 0], [0.00665, 0.5, 0.5], [0.50684, 0, 0.5], [0.50684, 0.5, 0]],
      max_site_displacement_angstrom: 0.1,
      trace: [
        { step: 0, potential_energy_ev: 0.013279577869857562, max_force_ev_per_angstrom: 0.8050985034353522, max_generalized_force: 0.8050985034353522, volume_angstrom3: 46.656, pressure_gpa: -1.0 },
        { step: 23, potential_energy_ev: -0.02673371313160544, max_force_ev_per_angstrom: 0.017632945715913506, max_generalized_force: 0.017632945715913506, volume_angstrom3: 46.656, pressure_gpa: -1.1213 },
      ],
    },
    files: [{ name: "optimization-trace.csv", media_type: "text/csv", content: "step,potential_energy_ev\n0,0.0132\n23,-0.0267\n" }],
    provenance: { limitations: ["EMT is an approximate interatomic model, not DFT or a universal potential."], method_scope: "ASE EMT FIRE optimization, mode 'positions'." },
  },
};

const displacedCuStructure: StructureData = {
  name: "fcc Cu displaced",
  filename: "fcc-cu-displaced.extxyz",
  format: "extxyz",
  sourceText: readFileSync(resolve(process.cwd(), "fixtures/fcc-cu-displaced.extxyz"), "utf8"),
  sites: [
    { id: "0", label: "Cu1", element: "Cu", position: [0.1, 0, 0] },
    { id: "1", label: "Cu2", element: "Cu", position: [0, 1.8, 1.8] },
    { id: "2", label: "Cu3", element: "Cu", position: [1.8, 0, 1.8] },
    { id: "3", label: "Cu4", element: "Cu", position: [1.8, 1.8, 0] },
  ],
  cell: { vectors: [[3.6, 0, 0], [0, 3.6, 0], [0, 0, 3.6]], lengths: [3.6, 3.6, 3.6], angles: [90, 90, 90], volume: 46.656 },
  pbc: [true, true, true],
  warnings: [],
  metadata: {},
};

describe("EnginePilotPanel", () => {
  afterEach(() => cleanup());

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(isDesktopHost).mockReturnValue(false);
    vi.mocked(listEngineRuns).mockResolvedValue([]);
    vi.mocked(saveEngineRun).mockResolvedValue();
  });

  it("clearly keeps the calculation unavailable in a normal browser", () => {
    render(<EnginePilotPanel language="es" />);
    expect(screen.getByText(/requiere el contenedor de escritorio/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Ejecutar cálculo" })).toBeNull();
    expect(detectLocalEngine).not.toHaveBeenCalled();
  });

  it.each([
    [new Error("Python could not be started. Install Python and ASE/NumPy/SciPy, then retry."), "No se pudo iniciar Python."],
    ["invoke detect_engine_environment failed: Python could not be started. Install Python and ASE/NumPy/SciPy, then retry.", "No se pudo iniciar Python."],
    [new Error("Python engine failed. Confirm ASE, NumPy, and SciPy are installed for Python on PATH."), "Python se inició, pero el motor falló."],
    [new Error("The engine operation exceeded its time limit and was stopped."), "La operación del motor superó el tiempo límite"],
  ])("explains an unavailable desktop engine in Spanish and keeps calculation disabled", async (backendError, localizedError) => {
    vi.mocked(isDesktopHost).mockReturnValue(true);
    vi.mocked(detectLocalEngine).mockRejectedValue(backendError);

    render(<EnginePilotPanel language="es" />);
    await waitFor(() => {
      const alertText = screen.getByRole("alert").textContent ?? "";
      expect(alertText).toContain(localizedError);
      expect(alertText).not.toContain("Python could not be started.");
    });

    expect(screen.getByText(/Python \+ ASE no están disponibles para el motor/)).toBeTruthy();
    expect(screen.queryByText(/PATH/)).toBeNull();
    expect((screen.getByRole("button", { name: "Ejecutar cálculo" }) as HTMLButtonElement).disabled).toBe(true);
    expect(detectLocalEngine).toHaveBeenCalledOnce();
  });

  it("detects ASE, runs the fixed calculation, and exposes the provenance download", async () => {
    vi.mocked(isDesktopHost).mockReturnValue(true);
    vi.mocked(detectLocalEngine).mockResolvedValue(statusResponse);
    vi.mocked(runCopperEos).mockImplementation(async (runId) => ({ ...runResponse, request_id: runId }));
    vi.mocked(listEngineRuns).mockResolvedValue([]);
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test-run");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);

    render(<EnginePilotPanel language="es" />);
    await waitFor(() => expect(screen.getByText(/Python 3\.12\.10 · ASE 3\.29\.0/)).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Ejecutar cálculo" }));

    await waitFor(() => expect(screen.getByText("3.589825 Å")).toBeTruthy());
    expect(screen.getByText("134.457 GPa")).toBeTruthy();
    expect(screen.getByText(/NIST\/OpenKIM \(ASAP EMT\).* -0\.082%/)).toBeTruthy();
    expect(runCopperEos).toHaveBeenCalledWith(expect.any(String), 9, 0.04);
    expect(saveEngineRun).toHaveBeenCalledWith(expect.objectContaining({
      schema: "averyn.materials-engine-run/1",
      run_id: expect.any(String),
    }));

    fireEvent.click(screen.getByRole("button", { name: "Descargar JSON de provenance" }));
    expect(URL.createObjectURL).toHaveBeenCalledOnce();
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledOnce();
  });

  it("reopens a previously saved local run", async () => {
    const savedRun = {
      schema: "averyn.materials-engine-run/1",
      run_id: "saved-run-1",
      started_at_utc: "2026-10-25T12:00:00.000Z",
      finished_at_utc: "2026-10-25T12:00:01.000Z",
      request: { operation: "experimental.emt_fcc_cu_eos", points: 9, volume_strain_fraction: 0.04 },
      engine_response: { ...runResponse, request_id: "saved-run-1" },
      interpretation: "Pilot fixture",
    };
    vi.mocked(isDesktopHost).mockReturnValue(true);
    vi.mocked(detectLocalEngine).mockResolvedValue(statusResponse);
    vi.mocked(listEngineRuns).mockResolvedValue([{
      run_id: "saved-run-1",
      finished_at_utc: savedRun.finished_at_utc,
      points: 9,
      volume_strain_fraction: 0.04,
      equilibrium_conventional_lattice_angstrom: 3.5898246,
      bulk_modulus_gpa: 134.4566,
    }]);
    vi.mocked(loadEngineRun).mockResolvedValue(savedRun);

    render(<EnginePilotPanel language="es" />);
    await waitFor(() => expect((screen.getByRole("button", { name: "Abrir ejecución" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Abrir ejecución" }));

    await waitFor(() => expect(screen.getByText("3.589825 Å")).toBeTruthy());
    expect(loadEngineRun).toHaveBeenCalledWith("saved-run-1");
    expect(screen.getByText("134.457 GPa")).toBeTruthy();
  });

  it("exports a reopened static result when the Builder workspace is empty", async () => {
    const savedInput = {
      name: "fcc-cu.extxyz",
      filename: "fcc-cu.extxyz",
      format: "extxyz",
      source: {
        filename: "fcc-cu.extxyz",
        byte_length: 150,
        sha256: "52542f95b4423249fabe887330d96a37a0ee4e6f005f3dc318daf939fe644d6f",
        hash_basis: "retained-source-bytes",
      },
      sites: [{ id: "0", element: "Cu", position: [0, 0, 0] }],
      cell: { vectors: [[0, 1.8, 1.8], [1.8, 0, 1.8], [1.8, 1.8, 0]], volume: 11.664 },
      pbc: [true, true, true],
    };
    const savedRun = {
      schema: "averyn.materials-engine-run/2",
      run_id: "saved-static-cu-1",
      started_at_utc: "2026-11-04T06:25:51.200Z",
      finished_at_utc: "2026-11-04T06:25:53.391Z",
      request: { operation: "experimental.emt_structure_static", structure: savedInput },
      engine_response: {
        protocol: "averyn.engine-host/1",
        request_id: "saved-static-cu-1",
        status: "ok",
        result: {
          schema: "averyn.engine-structure-result/1",
          software: { ase_version: "3.29.0", python_version: "3.12.10", model: "Effective Medium Theory (EMT)" },
          input: {
            structure_name: "fcc-cu.extxyz",
            atom_count: 1,
            coordinate_unit: "angstrom",
            energy_unit: "eV",
            force_unit: "eV/angstrom",
            source: { filename: "fcc-cu.extxyz", byte_length: 150, sha256: savedInput.source.sha256, hash_basis: "retained-source-bytes" },
          },
          result: {
            potential_energy_ev: -0.006688768685791047,
            potential_energy_per_atom_ev: -0.006688768685791047,
            max_force_ev_per_angstrom: 7.144153442714385e-15,
            mean_force_ev_per_angstrom: 7.144153442714385e-15,
            forces_ev_per_angstrom: [{ id: "0", element: "Cu", position_angstrom: [0, 0, 0], force_ev_per_angstrom: [1.4381145607049797e-15, -4.589022914382353e-15, 5.2831452388335705e-15], force_magnitude_ev_per_angstrom: 7.144153442714385e-15 }],
          },
          files: [{ name: "forces.csv", media_type: "text/csv", content: "site_id,element\n0,Cu\n" }],
          provenance: { limitations: ["EMT is an approximate interatomic model, not DFT."] },
        },
      },
      interpretation: "Experimental single-point ASE/EMT workflow.",
    };
    vi.mocked(isDesktopHost).mockReturnValue(true);
    vi.mocked(detectLocalEngine).mockResolvedValue(statusResponse);
    vi.mocked(listEngineRuns).mockResolvedValue([{
      run_id: savedRun.run_id,
      finished_at_utc: savedRun.finished_at_utc,
      operation: "experimental.emt_structure_static",
      atom_count: 1,
      potential_energy_ev: -0.006688768685791047,
      max_force_ev_per_angstrom: 7.144153442714385e-15,
    }]);
    vi.mocked(loadEngineRun).mockResolvedValue(savedRun);
    vi.mocked(createEngineResultHandoff).mockResolvedValue({
      filename: "fcc-cu.saved-static-cu-1.engine-result.handoff.rocrate.zip",
      mimeType: "application/zip",
      bytes: new Uint8Array([80, 75, 3, 4]),
      manifest: {} as never,
    });
    vi.mocked(saveEngineResultHandoff).mockResolvedValue(true);
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:saved-engine-result");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);

    render(<EnginePilotPanel language="es" />);
    await waitFor(() => expect((screen.getByRole("button", { name: "Abrir ejecución" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Abrir ejecución" }));

    expect(await screen.findByText("Resultado de estructura · fcc-cu.extxyz")).toBeTruthy();
    expect(screen.getByText("Abre una estructura periódica elemental de Cu para habilitar este cálculo.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Exportar resultado para Averyn" }));

    await waitFor(() => expect(screen.getByText(/Paquete de resultado preparado para importación experimental/)).toBeTruthy());
    expect(saveEngineResultHandoff).toHaveBeenCalledWith(
      "fcc-cu.saved-static-cu-1.engine-result.handoff.rocrate.zip",
      new Uint8Array([80, 75, 3, 4]),
    );
    expect(createEngineResultHandoff).toHaveBeenCalledWith(expect.objectContaining({
      name: "fcc-cu.extxyz",
      filename: "fcc-cu.extxyz",
      format: "extxyz",
      sourceText: "",
      sites: [{ id: "0", label: "0", element: "Cu", position: [0, 0, 0] }],
      cell: expect.objectContaining({ vectors: savedInput.cell.vectors, volume: 11.664 }),
      pbc: [true, true, true],
    }), savedRun);
  });

  it("runs and persists a static calculation for the open four-site Cu fixture", async () => {
    const expectedInput = await createEmtStructureInput(displacedCuStructure);
    expect(expectedInput.source).toEqual({
      filename: "fcc-cu-displaced.extxyz",
      byte_length: 234,
      sha256: "32bd8d01516212f1747197e8e27d2baca082756ac6c7c92f0d5747aea2db2622",
      hash_basis: "source-text-utf8",
    });
    vi.mocked(isDesktopHost).mockReturnValue(true);
    vi.mocked(detectLocalEngine).mockResolvedValue(statusResponse);
    vi.mocked(runCopperStructureStatic).mockImplementation(async (runId) => ({ ...staticStructureResponse, request_id: runId }));

    render(<EnginePilotPanel language="es" structure={displacedCuStructure} />);
    const runButton = await screen.findByRole("button", { name: "Ejecutar en estructura abierta" });
    expect((runButton as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(runButton);

    expect(await screen.findByText("Resultado de estructura · fcc Cu displaced")).toBeTruthy();
    expect(screen.getByText("0.01327958 eV")).toBeTruthy();
    expect(screen.getByText("0.00331989 eV/átomo")).toBeTruthy();
    expect(screen.getAllByText("0.805099 eV/Å")).toHaveLength(2);

    const runId = vi.mocked(runCopperStructureStatic).mock.calls[0]?.[0];
    expect(runId).toMatch(/^[0-9a-f-]{36}$/);
    expect(runCopperStructureStatic).toHaveBeenCalledWith(runId, expectedInput);
    expect(saveEngineRun).toHaveBeenCalledWith(expect.objectContaining({
      schema: "averyn.materials-engine-run/2",
      run_id: runId,
      request: { operation: "experimental.emt_structure_static", structure: expectedInput },
      engine_response: expect.objectContaining({
        request_id: runId,
        status: "ok",
        result: expect.objectContaining({
          result: expect.objectContaining({
            potential_energy_ev: 0.013279577869857562,
            forces_ev_per_angstrom: expect.arrayContaining([
              expect.objectContaining({ id: "0", element: "Cu" }),
              expect.objectContaining({ id: "3", element: "Cu" }),
            ]),
          }),
        }),
      }),
    }));
  });

  it("keeps a successful static result visible when local history saving fails", async () => {
    vi.mocked(isDesktopHost).mockReturnValue(true);
    vi.mocked(detectLocalEngine).mockResolvedValue(statusResponse);
    vi.mocked(runCopperStructureStatic).mockImplementation(async (runId) => ({ ...staticStructureResponse, request_id: runId }));
    vi.mocked(saveEngineRun).mockRejectedValue(new Error("Storage quota exceeded."));

    render(<EnginePilotPanel language="es" structure={displacedCuStructure} />);
    fireEvent.click(await screen.findByRole("button", { name: "Ejecutar en estructura abierta" }));

    expect(await screen.findByText("Resultado de estructura · fcc Cu displaced")).toBeTruthy();
    expect(screen.getByText("0.01327958 eV")).toBeTruthy();
    expect(screen.getByText("Resultado disponible en esta sesión, pero no se pudo conservar en el historial local.")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("Storage quota exceeded.");
    expect(screen.queryByText(/No se pudo calcular la estructura/)).toBeNull();
  });

  it("keeps a successful relaxation result visible when local history saving fails", async () => {
    vi.mocked(isDesktopHost).mockReturnValue(true);
    vi.mocked(detectLocalEngine).mockResolvedValue(statusResponse);
    vi.mocked(runStructureOptimize).mockImplementation(async (runId) => ({ ...optimizeResponse, request_id: runId }));
    vi.mocked(saveEngineRun).mockRejectedValue(new Error("Storage quota exceeded."));

    render(<EnginePilotPanel language="es" structure={displacedCuStructure} />);
    fireEvent.click(await screen.findByRole("button", { name: "Optimizar geometría" }));

    expect(await screen.findByText(/Optimización geométrica configurable · fcc Cu displaced/)).toBeTruthy();
    expect(screen.getByText("-0.02673371")).toBeTruthy();
    expect(screen.getByText("Resultado disponible en esta sesión, pero no se pudo conservar en el historial local.")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("Storage quota exceeded.");
    expect(screen.queryByText(/No se pudo relajar la estructura/)).toBeNull();
  });

  it("runs the bounded positional relaxation on the open Cu structure", async () => {
    vi.mocked(isDesktopHost).mockReturnValue(true);
    vi.mocked(detectLocalEngine).mockResolvedValue(statusResponse);
    let sendProgress: ((event: EngineProgress) => void) | undefined;
    let finishRelaxation: ((response: typeof optimizeResponse) => void) | undefined;
    let activeRunId = "";
    vi.mocked(runStructureOptimize).mockImplementation((runId, _structure, _mode, _optimizer, _fmax, _maxSteps, _maxStep, onProgress) => {
      activeRunId = runId;
      sendProgress = onProgress;
      return new Promise((resolve) => {
        finishRelaxation = (response) => resolve({ ...response, request_id: runId });
      });
    });
    vi.mocked(createEngineResultHandoff).mockResolvedValue({
      filename: "fcc-cu-displaced.run-1.engine-result.handoff.rocrate.zip",
      mimeType: "application/zip",
      bytes: new Uint8Array([80, 75, 3, 4]),
      manifest: {} as never,
    });
    vi.mocked(saveEngineResultHandoff).mockResolvedValue(true);
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:engine-result");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);

    const applyOptimizedGeometry = vi.fn();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<EnginePilotPanel language="es" structure={displacedCuStructure} onApplyOptimizedGeometry={applyOptimizedGeometry} />);
    await waitFor(() => expect(screen.getByText(/Python 3\.12\.10 · ASE 3\.29\.0/)).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Optimizar geometría" }));

    await waitFor(() => expect(sendProgress).toBeTypeOf("function"));
    expect(screen.getByText("Esperando el primer paso de ASE…")).toBeTruthy();
    sendProgress?.({ type: "progress", protocol: "averyn.engine-host/1", request_id: activeRunId, step: 0, max_steps: 100, potential_energy_ev: 0.013279577869857562, max_force_ev_per_angstrom: 0.8050985034353522 });
    expect(await screen.findByRole("img", { name: /Energía por paso.*1 valores ASE observados/ })).toBeTruthy();
    expect(screen.getByText("Paso 0 / 100")).toBeTruthy();
    sendProgress?.({ type: "progress", protocol: "averyn.engine-host/1", request_id: activeRunId, step: 23, max_steps: 100, potential_energy_ev: -0.02673371313160544, max_force_ev_per_angstrom: 0.017632945715913506 });
    expect(await screen.findByRole("img", { name: /Fuerza máxima por paso.*2 valores ASE observados/ })).toBeTruthy();
    expect(screen.getByText("Paso 23 / 100")).toBeTruthy();
    finishRelaxation?.(optimizeResponse);

    await waitFor(() => expect(screen.getByText(/Optimización geométrica configurable · fcc Cu displaced/)).toBeTruthy());
    expect(runStructureOptimize).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ sites: expect.any(Array) }), "positions", "FIRE", 0.02, 100, 0.08, expect.any(Function));
    expect(saveEngineRun).toHaveBeenCalledWith(expect.objectContaining({
      schema: "averyn.materials-engine-run/5",
      request: expect.objectContaining({ operation: "experimental.emt_structure_optimize", mode: "positions", optimizer: "FIRE" }),
      engine_response: expect.objectContaining({ result: expect.objectContaining({ schema: "averyn.engine-structure-optimize-result/1" }) }),
    }));
    expect(screen.getByText("-0.02673371")).toBeTruthy();
    expect(screen.getByText(/Convergencia: sí/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Aplicar geometría final al Builder" }));
    expect(window.confirm).toHaveBeenCalled();
    expect(applyOptimizedGeometry).toHaveBeenCalledWith(expect.objectContaining({
      mode: "positions",
      optimizer: "FIRE",
      converged: true,
      stopReason: "fmax_reached",
      steps: 23,
      acceptedNonConverged: false,
      finalPositions: [[0.02685, 0, 0], [0.02393, 1.8, 1.8], [1.82461, 0, 1.8], [1.82461, 1.8, 0]],
      finalCellVectors: [[3.6, 0, 0], [0, 3.6, 0], [0, 0, 3.6]],
    }));
    expect(screen.getByText(/Geometría final aplicada al Builder/)).toBeTruthy();
    // Results are not exported to Averyn: that contract covers the fixed structure results only.
    expect(screen.getByText(/La exportación a Averyn no está disponible/)).toBeTruthy();
  });

  it("applies a non-converged geometry only after a separate explicit confirmation, marked as intermediate", async () => {
    vi.mocked(isDesktopHost).mockReturnValue(true);
    vi.mocked(detectLocalEngine).mockResolvedValue(statusResponse);
    const limited = { ...optimizeResponse, result: { ...optimizeResponse.result, result: { ...optimizeResponse.result.result, converged: false, stopped_reason: "max_steps_reached", steps: 100 } } };
    vi.mocked(runStructureOptimize).mockImplementation(async (runId) => ({ ...limited, request_id: runId }));
    vi.mocked(saveEngineRun).mockResolvedValue(undefined);
    vi.mocked(listEngineRuns).mockResolvedValue([]);
    const applyOptimizedGeometry = vi.fn();
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<EnginePilotPanel language="es" structure={displacedCuStructure} onApplyOptimizedGeometry={applyOptimizedGeometry} />);
    fireEvent.click(await screen.findByRole("button", { name: "Optimizar geometría" }));
    await screen.findByText(/Convergencia: no/);

    fireEvent.click(screen.getByRole("button", { name: "Aplicar geometría final al Builder" }));
    expect(applyOptimizedGeometry).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Aplicar geometría final al Builder" }));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(String(confirm.mock.calls[0]?.[0])).toMatch(/NO convergió/);
    expect(applyOptimizedGeometry).toHaveBeenCalledWith(expect.objectContaining({ converged: false, acceptedNonConverged: true, stopReason: "max_steps_reached" }));
  });

  it("never reports convergence when the optimizer only reached the step limit", async () => {
    vi.mocked(isDesktopHost).mockReturnValue(true);
    vi.mocked(detectLocalEngine).mockResolvedValue(statusResponse);
    const limited = {
      ...optimizeResponse,
      result: {
        ...optimizeResponse.result,
        result: { ...optimizeResponse.result.result, converged: false, stopped_reason: "max_steps_reached", steps: 100, final_max_generalized_force: 0.4 },
      },
    };
    vi.mocked(runStructureOptimize).mockImplementation(async (runId) => ({ ...limited, request_id: runId }));
    vi.mocked(saveEngineRun).mockResolvedValue(undefined);
    vi.mocked(listEngineRuns).mockResolvedValue([]);

    render(<EnginePilotPanel language="es" structure={displacedCuStructure} />);
    fireEvent.click(await screen.findByRole("button", { name: "Optimizar geometría" }));

    expect(await screen.findByText(/Convergencia: no\. Se alcanzó el límite de pasos/)).toBeTruthy();
    expect(screen.queryByText(/Convergencia: sí/)).toBeNull();
    // No Builder callback is provided in this test, so applying the result is not offered.
    expect(screen.queryByRole("button", { name: "Aplicar geometría final al Builder" })).toBeNull();
  });

  it("fits a configured equation of state on the open metal and persists its reproduction inputs", async () => {
    vi.mocked(isDesktopHost).mockReturnValue(true);
    vi.mocked(detectLocalEngine).mockResolvedValue(statusResponse);
    const volumesPerAtom = [11, 11.3, 11.56, 11.8, 12.1];
    const eosResponse = {
      protocol: "averyn.engine-host/1" as const,
      request_id: "eos-fixture",
      status: "ok" as const,
      result: {
        schema: "averyn.engine-structure-eos-result/1",
        software: { ase_version: "3.29.0", python_version: "3.12.10", platform: "test", calculator: "ase.calculators.emt.EMT", model: "Effective Medium Theory (EMT)" },
        input: {
          calculation: "isotropic-volume-scan",
          structure_name: "fcc Cu displaced",
          source: { filename: "fcc-cu-displaced.extxyz", byte_length: 124, sha256: "b".repeat(64), hash_basis: "source-text-utf8" },
          atom_count: 4,
          points: 5,
          volume_strain_fraction: 0.04,
          scaling: "isotropic cell scaling; fractional coordinates preserved",
          relaxation: "none",
        },
        preflight: {
          element: "Cu",
          nearest_neighbor_angstrom: 2.55,
          longest_nearest_neighbor_angstrom: 2.55,
          min_coordination_shell: 12,
          checks: [{ id: "species", status: "pass", detail: "Single metal Cu with an EMT parameter set." }],
        },
        samples: volumesPerAtom.map((volume, index) => ({
          index: index + 1,
          volume_factor: volume / 11.56,
          cell_volume_angstrom3: volume * 4,
          volume_per_atom_angstrom3: volume,
          energy_ev: 4 * (-0.00704 + 0.02 * (volume - 11.56) ** 2),
          energy_per_atom_ev: -0.00704 + 0.02 * (volume - 11.56) ** 2,
        })),
        result: {
          equilibrium_volume_angstrom3: 46.24,
          equilibrium_volume_per_atom_angstrom3: 11.56,
          equilibrium_energy_ev: -0.02816,
          equilibrium_energy_per_atom_ev: -0.00704,
          bulk_modulus_gpa: 128.17,
          bulk_modulus_prime: 4.2,
          rmse_ev: 1e-6,
          sse_ev2: 5e-12,
          max_abs_residual_ev: 2e-6,
          warnings: [],
          fit: {
            model: "birch-murnaghan-3",
            parameters: {
              equilibrium_volume_angstrom3: 46.24,
              equilibrium_energy_ev: -0.02816,
              bulk_modulus_ev_per_angstrom3: 0.8,
              bulk_modulus_gpa: 128.17,
              bulk_modulus_prime: 4.2,
            },
            fitted_energies_ev: volumesPerAtom.map(() => -0.02816),
            residuals_ev: [0, 0, 0, 0, 0],
            parameter_uncertainty: { status: "not_reported", reason: "No validated procedure." },
          },
        },
        files: [{ name: "eos-samples.csv", media_type: "text/csv", content: "index\n1\n" }],
        provenance: { limitations: ["EMT is an approximate interatomic model, not DFT or a universal potential."] },
      },
    };
    vi.mocked(runStructureEos).mockImplementation(async (runId) => ({ ...eosResponse, request_id: runId }));
    vi.mocked(saveEngineRun).mockResolvedValue(undefined);
    vi.mocked(listEngineRuns).mockResolvedValue([]);
    render(<EnginePilotPanel language="en" structure={displacedCuStructure} />);
    await waitFor(() => expect(screen.getByText(/Python 3\.12\.10 · ASE 3\.29\.0/)).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "Fit equation of state" }));

    await waitFor(() => expect(screen.getByText("Equation of state · fcc Cu displaced")).toBeTruthy());
    expect(runStructureEos).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ sites: expect.any(Array) }), 9, 0.04);
    expect(screen.getByText("11.56000 Å³/átomo")).toBeTruthy();
    expect(screen.getByText("128.17 GPa")).toBeTruthy();
    expect(screen.getByRole("img", { name: /Energy per atom versus volume per atom/ })).toBeTruthy();
    expect(screen.getByRole("img", { name: /Residuals E − E_fit/ })).toBeTruthy();
    expect(screen.getByText(/Parameter uncertainty: not reported/)).toBeTruthy();
    expect(screen.getByText("The fit produced no warnings.")).toBeTruthy();
    expect(saveEngineRun).toHaveBeenCalledWith(expect.objectContaining({
      schema: "averyn.materials-engine-run/4",
      request: expect.objectContaining({ operation: "experimental.emt_structure_eos", points: 9, volume_strain_fraction: 0.04, structure: expect.any(Object) }),
    }));
  });

  it("restores the saved ASE trace when reopening a relaxation", async () => {
    const savedRun = {
      schema: "averyn.materials-engine-run/3",
      run_id: "saved-relax-1",
      started_at_utc: "2026-11-02T01:00:00.000Z",
      finished_at_utc: "2026-11-02T01:00:01.000Z",
      request: { operation: "experimental.emt_structure_relax", structure: { sites: [] }, max_steps: 100, fmax_ev_per_angstrom: 0.02, max_step_angstrom: 0.08 },
      engine_response: { ...relaxResponse, request_id: "saved-relax-1" },
      interpretation: "Bounded test fixture",
    };
    vi.mocked(isDesktopHost).mockReturnValue(true);
    vi.mocked(detectLocalEngine).mockResolvedValue(statusResponse);
    vi.mocked(listEngineRuns).mockResolvedValue([{
      run_id: "saved-relax-1",
      finished_at_utc: savedRun.finished_at_utc,
      operation: "experimental.emt_structure_relax",
      atom_count: 4,
      steps: 23,
      converged: true,
    }]);
    vi.mocked(loadEngineRun).mockResolvedValue(savedRun);

    render(<EnginePilotPanel language="es" structure={displacedCuStructure} />);
    await waitFor(() => expect((screen.getByRole("button", { name: "Abrir ejecución" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Abrir ejecución" }));

    expect(await screen.findByRole("img", { name: /Energía por paso.*2 valores ASE observados/ })).toBeTruthy();
    expect(screen.getByText("Paso 23 / 23")).toBeTruthy();
    expect(screen.getByText("-0.02673371 eV")).toBeTruthy();
  });
});
