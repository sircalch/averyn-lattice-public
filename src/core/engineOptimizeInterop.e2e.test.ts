import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createEmtStructureInput } from "./engineInput";
import { createEngineResultHandoff, OPTIMIZE_OPERATION } from "./engineResultHandoff";
import { parseXyz } from "./xyz";

/**
 * Opt-in producer half of the Lattice -> Averyn interop check.
 *
 * It runs the real ASE/EMT host (`scripts/experimental/engine_host.py`) for one optimization,
 * wraps the answer in the same saved-run shape the desktop app stores, and writes the
 * production handoff package with `createEngineResultHandoff`. It does not declare the result
 * valid. The Averyn importer then consumes the file in a separate test.
 *
 * Enabled only when AVERYN_INTEROP_PACKAGE is set to the output .zip path, so the default suite
 * does not spawn Python.
 */
const outputPath = process.env.AVERYN_INTEROP_PACKAGE;
const maybe = outputPath ? describe : describe.skip;

maybe("Lattice optimization handoff for Averyn (opt-in E2E producer)", () => {
  it("runs a real optimization (AVERYN_INTEROP_MODE, default cell) and writes an optimize-3 handoff package", async () => {
    const structure = parseXyz(readFileSync(resolve(__dirname, "../../fixtures/fcc-cu-displaced.extxyz"), "utf8"), "fcc-cu-displaced.extxyz");
    const input = await createEmtStructureInput(structure);
    const mode = (process.env.AVERYN_INTEROP_MODE ?? "cell") as "positions" | "cell" | "joint";
    if (!["positions", "cell", "joint"].includes(mode)) throw new Error("AVERYN_INTEROP_MODE must be positions, cell or joint");
    const requestId = `interop-optimize-${mode}-1`;
    const parameters = {
      structure: input,
      mode,
      optimizer: "FIRE",
      fmax_ev_per_angstrom: 0.01,
      max_steps: 100,
      max_step_angstrom: 0.2,
    };
    const hostPath = resolve(__dirname, "../../scripts/experimental/engine_host.py");
    const stdout = execFileSync("python", ["-B", "-I", "-u", hostPath], {
      input: `${JSON.stringify({ protocol: "averyn.engine-host/1", request_id: requestId, operation: OPTIMIZE_OPERATION, parameters })}\n`,
      encoding: "utf8",
      timeout: 120_000,
      maxBuffer: 16 * 1024 * 1024,
    });
    const envelope = JSON.parse(stdout.trim().split("\n").at(-1) ?? "{}") as { status: string; result?: Record<string, unknown> };
    expect(envelope.status).toBe("ok");
    const result = envelope.result as Record<string, unknown>;
    const scalar = (result.result as Record<string, unknown>).converged;
    expect(typeof scalar).toBe("boolean");

    // Mirror the saved-run shape the desktop app persists (schema v5, request + engine_response).
    const run = {
      schema: "averyn.materials-engine-run/5",
      run_id: `interop-run-cu-${mode}-1`,
      started_at_utc: "2026-11-06T10:00:00.000Z",
      finished_at_utc: "2026-11-06T10:00:05.000Z",
      request: {
        operation: OPTIMIZE_OPERATION,
        structure: input,
        mode,
        optimizer: "FIRE",
        fmax_ev_per_angstrom: 0.01,
        max_steps: 100,
        max_step_angstrom: 0.2,
      },
      engine_response: { protocol: "averyn.engine-host/1", request_id: requestId, status: "ok", result },
    };
    const handoff = await createEngineResultHandoff(structure, run, new Date("2026-11-06T10:00:06.000Z"));
    mkdirSync(dirname(outputPath!), { recursive: true });
    writeFileSync(outputPath!, handoff.bytes);
    expect(handoff.manifest.run.operation).toBe(OPTIMIZE_OPERATION);
    expect(handoff.manifest.optimization?.mode).toBe(mode);
  });
});
