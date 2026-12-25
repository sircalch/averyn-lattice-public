import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EngineSettingsPanel } from "./EngineSettingsPanel";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("../core/engineBridge", () => ({ detectLocalEngine: vi.fn() }));

const configStatus = {
  active: { configured: false, source: "none", reason: "", interpreter_file: null },
  saved: { present: false, usable: false, interpreter_file: null, reason: "" },
  environment_override: false,
  restart_required: false,
  pending: null,
  gpaw: { status: "not_checked", reason: "" },
  wsl: { status: "not_checked", reason: "" },
};

function backend(runtime: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  invoke.mockImplementation(async (command: string) => {
    if (command === "engine_config_status") return configStatus;
    if (command === "engine_runtime_status") return runtime;
    if (command in extra) return extra[command];
    throw new Error(`unexpected command ${String(command)}`);
  });
}

describe("EngineSettingsPanel managed runtime", () => {
  beforeEach(() => {
    invoke.mockReset();
  });
  afterEach(() => cleanup());

  it("offers to create the environment when none exists and asks for consent before doing anything", async () => {
    backend({ state: "absent", packages: ["ase", "numpy", "scipy"] });
    render(<EngineSettingsPanel language="es" desktop />);
    const create = await screen.findByRole("button", { name: /Crear entorno administrado/ });
    fireEvent.click(create);
    expect(screen.getByText(/Se descargarán 3 paquetes/)).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith("engine_runtime_create", expect.anything());
  });

  it("creates the environment only after the consent button and reports that confirmation is still needed", async () => {
    backend(
      { state: "absent", packages: ["ase", "numpy", "scipy"] },
      { engine_runtime_create: { status: "ready_to_confirm", verification: { ok: true } } },
    );
    render(<EngineSettingsPanel language="en" desktop />);
    fireEvent.click(await screen.findByRole("button", { name: /Create managed environment/ }));
    fireEvent.click(screen.getByRole("button", { name: "Continue and choose Python" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("engine_runtime_create", { repair: false }));
    expect(await screen.findByText(/Confirm it in step 2/)).toBeTruthy();
  });

  it("shows a failed installation with its reason and does not claim success", async () => {
    backend(
      { state: "absent", packages: ["ase"] },
      { engine_runtime_create: { status: "failed", step: "base_check", reason: "needs Python 3.12" } },
    );
    render(<EngineSettingsPanel language="en" desktop />);
    fireEvent.click(await screen.findByRole("button", { name: /Create managed environment/ }));
    fireEvent.click(screen.getByRole("button", { name: "Continue and choose Python" }));
    expect(await screen.findByText(/could not be created: needs Python 3.12/)).toBeTruthy();
    expect(screen.queryByText(/Confirm it in step 2/)).toBeNull();
  });

  it("explains a classified failure in the interface language and keeps the backend text for the English one", async () => {
    const failure = { status: "failed", step: "install_packages", kind: "disk_space", reason: "There is not enough free disk space for the packages. Free some space and retry.", detail: "WinError 112" };
    backend({ state: "absent", packages: ["ase"] }, { engine_runtime_create: failure });
    render(<EngineSettingsPanel language="es" desktop />);
    fireEvent.click(await screen.findByRole("button", { name: /Crear entorno administrado/ }));
    fireEvent.click(screen.getByRole("button", { name: "Continuar y elegir Python" }));
    expect(await screen.findByText(/No hay espacio libre suficiente en el disco/)).toBeTruthy();
    cleanup();
    invoke.mockReset();
    backend({ state: "absent", packages: ["ase"] }, { engine_runtime_create: failure });
    render(<EngineSettingsPanel language="en" desktop />);
    fireEvent.click(await screen.findByRole("button", { name: /Create managed environment/ }));
    fireEvent.click(screen.getByRole("button", { name: "Continue and choose Python" }));
    expect(await screen.findByText(/There is not enough free disk space/)).toBeTruthy();
  });

  it("offers repair for an outdated or damaged environment and never offers create over an existing one", async () => {
    backend({ state: "outdated", packages: ["ase"] });
    render(<EngineSettingsPanel language="en" desktop />);
    expect(await screen.findByRole("button", { name: /Repair managed environment/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Create managed environment/ })).toBeNull();
  });

  it("asks before removing and says projects are not touched", async () => {
    backend({ state: "ready", python_version: "3.12", packages: ["ase"] }, { engine_runtime_remove: { status: "removed", restart_required: false } });
    render(<EngineSettingsPanel language="en" desktop />);
    fireEvent.click(await screen.findByRole("button", { name: "Remove managed environment" }));
    expect(screen.getByText(/your projects and data are not touched/)).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith("engine_runtime_remove");
    fireEvent.click(screen.getByRole("button", { name: "Yes, remove" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("engine_runtime_remove"));
  });

  it("does not render managed-environment actions outside the desktop host", () => {
    render(<EngineSettingsPanel language="en" desktop={false} />);
    expect(screen.queryByRole("button", { name: /managed environment/ })).toBeNull();
  });
});
