import { describe, expect, it } from "vitest";
import { parseEngineConfigStatus } from "./engineSettings";

describe("parseEngineConfigStatus", () => {
  it("keeps the values the backend reports", () => {
    const parsed = parseEngineConfigStatus({
      active: { configured: true, source: "config_file", reason: "engine-config.json", interpreter_file: "python.exe" },
      saved: { present: true, usable: true, interpreter_file: "python.exe", reason: "" },
      environment_override: false,
      restart_required: true,
      pending: null,
      gpaw: { status: "not_checked", reason: "x" },
      wsl: { status: "not_checked", reason: "y" },
    });
    expect(parsed.active.source).toBe("config_file");
    expect(parsed.restart_required).toBe(true);
    expect(parsed.gpaw.status).toBe("not_checked");
  });

  it("never reports anything as available when fields are missing or unknown", () => {
    const parsed = parseEngineConfigStatus({ active: { configured: "yes", source: "from-the-web" } });
    expect(parsed.active.configured).toBe(false);
    expect(parsed.active.source).toBe("none");
    expect(parsed.restart_required).toBe(false);
    expect(parsed.saved.present).toBe(false);
  });

  it("treats a missing payload as nothing configured and nothing pending", () => {
    const parsed = parseEngineConfigStatus(undefined);
    expect(parsed.active.configured).toBe(false);
    expect(parsed.pending).toBeNull();
  });

  it("reports a verified pending selection as not active and not applied after restart", () => {
    const parsed = parseEngineConfigStatus({
      active: { configured: false, source: "none", reason: "", interpreter_file: null },
      pending: { interpreter_file: "python.exe", verified: true, python_version: "3.12.10", ase_version: "3.29.0", applies_after_restart: true },
    });
    expect(parsed.active.configured).toBe(false);
    expect(parsed.pending?.verified).toBe(true);
    expect(parsed.pending?.python_version).toBe("3.12.10");
    expect(parsed.pending?.applies_after_restart).toBe(false);
  });

  it("keeps an unverified pending selection unverified and without versions", () => {
    const parsed = parseEngineConfigStatus({ pending: { interpreter_file: "python.exe", verified: "yes" } });
    expect(parsed.pending?.verified).toBe(false);
    expect(parsed.pending?.ase_version).toBeNull();
  });
});
