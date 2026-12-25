import { invoke } from "@tauri-apps/api/core";

export type EngineSource = "environment" | "config_file" | "none";

export type EngineSideStatus = {
  configured: boolean;
  source: EngineSource;
  reason: string;
  interpreter_file: string | null;
};

/** The selection waiting in memory. It is never the active engine. */
export type PendingSelection = {
  interpreter_file: string | null;
  verified: boolean;
  python_version: string | null;
  ase_version: string | null;
  applies_after_restart: false;
};

export type EngineConfigStatus = {
  active: EngineSideStatus;
  saved: { present: boolean; usable: boolean; interpreter_file: string | null; reason: string };
  environment_override: boolean;
  restart_required: boolean;
  pending: PendingSelection | null;
  gpaw: { status: string; reason: string };
  wsl: { status: string; reason: string };
};

export type InterpreterVerification = {
  ok: boolean;
  reason?: string;
  python_version?: string | null;
  ase_version?: string | null;
  platform?: string | null;
  gpaw?: { status: string; reason: string };
};

/** Result of choosing a file in the native dialog. Nothing has been run yet. */
export type SelectOutcome =
  | { status: "cancelled" }
  | { status: "rejected"; interpreter_file?: string; reason?: string }
  | { status: "selected"; interpreter_file: string; verified: false };

/** Result of the explicit verification, started only after the user accepted the consent text. */
export type VerifyOutcome =
  | { status: "verified" | "failed"; interpreter_file: string; verification: InterpreterVerification }
  | { status: "stale"; reason: string };

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function bool(value: unknown): boolean {
  return value === true;
}

function source(value: unknown): EngineSource {
  return value === "environment" || value === "config_file" ? value : "none";
}

function parsePending(value: unknown): PendingSelection | null {
  if (typeof value !== "object" || value === null) return null;
  const pending = value as Record<string, unknown>;
  return {
    interpreter_file: text(pending.interpreter_file),
    verified: bool(pending.verified),
    python_version: text(pending.python_version),
    ase_version: text(pending.ase_version),
    applies_after_restart: false,
  };
}

/** Reads the status returned by the backend. Unknown or missing fields become safe defaults (nothing is shown as available). */
export function parseEngineConfigStatus(raw: unknown): EngineConfigStatus {
  const value = (raw ?? {}) as Record<string, unknown>;
  const active = (value.active ?? {}) as Record<string, unknown>;
  const saved = (value.saved ?? {}) as Record<string, unknown>;
  const gpaw = (value.gpaw ?? {}) as Record<string, unknown>;
  const wsl = (value.wsl ?? {}) as Record<string, unknown>;
  return {
    active: {
      configured: bool(active.configured),
      source: source(active.source),
      reason: text(active.reason) ?? "",
      interpreter_file: text(active.interpreter_file),
    },
    saved: {
      present: bool(saved.present),
      usable: bool(saved.usable),
      interpreter_file: text(saved.interpreter_file),
      reason: text(saved.reason) ?? "",
    },
    environment_override: bool(value.environment_override),
    restart_required: bool(value.restart_required),
    pending: parsePending(value.pending),
    gpaw: { status: text(gpaw.status) ?? "unknown", reason: text(gpaw.reason) ?? "" },
    wsl: { status: text(wsl.status) ?? "unknown", reason: text(wsl.reason) ?? "" },
  };
}

export async function getEngineConfigStatus(): Promise<EngineConfigStatus> {
  return parseEngineConfigStatus(await invoke("engine_config_status"));
}

/** Opens the native file dialog. Choosing a file does not run it. The frontend never supplies a path. */
export async function selectEngineInterpreter(): Promise<SelectOutcome> {
  return (await invoke("engine_pick_interpreter")) as SelectOutcome;
}

/** Runs the fixed interpreter check. Call only after the user has accepted the consent text. */
export async function verifyPendingInterpreter(): Promise<VerifyOutcome> {
  return (await invoke("engine_verify_pending")) as VerifyOutcome;
}

export async function confirmEngineInterpreter(): Promise<{ status: string; restart_required: boolean }> {
  const raw = (await invoke("engine_confirm_interpreter")) as Record<string, unknown>;
  return { status: text(raw.status) ?? "unknown", restart_required: bool(raw.restart_required) };
}

export async function discardEngineInterpreter(): Promise<void> {
  await invoke("engine_discard_pending");
}

export async function resetEngineInterpreter(): Promise<void> {
  await invoke("engine_reset_interpreter");
}

export type RuntimeState = "absent" | "ready" | "outdated" | "damaged" | "unknown";

export type RuntimeStatus = {
  state: RuntimeState;
  reason: string;
  python_version: string | null;
  packages: string[];
};

/** Outcome of creating or repairing the managed runtime. `ready_to_confirm` leaves a verified interpreter pending. */
export type RuntimeCreateOutcome =
  | { status: "cancelled" }
  | { status: "ready_to_confirm" | "built_but_not_verified"; verification: InterpreterVerification }
  | { status: "failed"; step: string; reason: string; kind?: string; detail?: string };

export function parseRuntimeStatus(raw: unknown): RuntimeStatus {
  const value = (raw ?? {}) as Record<string, unknown>;
  const state: RuntimeState =
    value.state === "absent" || value.state === "ready" || value.state === "outdated" || value.state === "damaged"
      ? value.state
      : "unknown";
  return {
    state,
    reason: text(value.reason) ?? "",
    python_version: text(value.python_version),
    packages: Array.isArray(value.packages) ? value.packages.filter((p): p is string => typeof p === "string") : [],
  };
}

export async function getRuntimeStatus(): Promise<RuntimeStatus> {
  return parseRuntimeStatus(await invoke("engine_runtime_status"));
}

/** Opens the native dialog for a base Python 3.12 and builds the isolated runtime. Call only after the download notice was accepted. */
export async function createManagedRuntime(repair: boolean): Promise<RuntimeCreateOutcome> {
  return (await invoke("engine_runtime_create", { repair })) as RuntimeCreateOutcome;
}

export async function removeManagedRuntime(): Promise<{ status: string; restart_required: boolean }> {
  const raw = (await invoke("engine_runtime_remove")) as Record<string, unknown>;
  return { status: text(raw.status) ?? "unknown", restart_required: bool(raw.restart_required) };
}
