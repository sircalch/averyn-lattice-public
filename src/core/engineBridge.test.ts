import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  Channel: class MockChannel<T> {
    onmessage?: (event: T) => void;
  },
  invoke: vi.fn(),
  isTauri: vi.fn(() => true),
}));

import { Channel, invoke } from "@tauri-apps/api/core";
import { runCopperStructureRelax, saveEngineResultHandoff, type EngineEnvelope, type EngineProgress } from "./engineBridge";
import type { EngineStructureInput } from "./engineInput";

describe("engine progress bridge", () => {
  it("passes a Tauri channel and forwards its progress messages to the panel", async () => {
    const response: EngineEnvelope = {
      protocol: "averyn.engine-host/1",
      request_id: "run-1",
      status: "ok",
      result: {},
    };
    vi.mocked(invoke).mockResolvedValue(response);
    const onProgress = vi.fn<(event: EngineProgress) => void>();
    const structure: EngineStructureInput = {
      name: "Cu fixture",
      filename: "cu.extxyz",
      format: "extxyz",
      source: { filename: "cu.extxyz", byte_length: 32, sha256: "a".repeat(64), hash_basis: "source-text-utf8" },
      cell: { vectors: [[3.6, 0, 0], [0, 3.6, 0], [0, 0, 3.6]], volume: 46.656 },
      pbc: [true, true, true],
      sites: [{ id: "0", element: "Cu", position: [0, 0, 0] }],
    };

    await expect(runCopperStructureRelax("run-1", structure, 20, 0.02, 0.08, onProgress)).resolves.toEqual(response);

    const [command, rawArgs] = vi.mocked(invoke).mock.calls[0]!;
    expect(command).toBe("run_engine_structure_relax");
    const args = rawArgs as Record<string, unknown>;
    expect(args).toEqual(expect.objectContaining({
      runId: "run-1",
      maxSteps: 20,
      fmaxEvPerAngstrom: 0.02,
      maxStepAngstrom: 0.08,
      onProgress: expect.any(Channel),
    }));
    const channel = args.onProgress as Channel<EngineProgress>;
    const event: EngineProgress = {
      type: "progress",
      protocol: "averyn.engine-host/1",
      request_id: "run-1",
      step: 3,
      max_steps: 20,
      potential_energy_ev: -0.02,
      max_force_ev_per_angstrom: 0.1,
    };
    channel.onmessage?.(event);
    expect(onProgress).toHaveBeenCalledWith(event);
  });

  it("passes a bounded result archive to the native save dialog command", async () => {
    vi.mocked(invoke).mockResolvedValue(true);
    const bytes = new Uint8Array([80, 75, 3, 4, 1, 2]);

    await expect(saveEngineResultHandoff("cu.run-1.handoff.zip", bytes)).resolves.toBe(true);

    expect(invoke).toHaveBeenCalledWith("save_engine_result_handoff", {
      suggestedName: "cu.run-1.handoff.zip",
      bytes: [80, 75, 3, 4, 1, 2],
    });
  });
});
