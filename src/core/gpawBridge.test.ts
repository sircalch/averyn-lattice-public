import { describe, expect, it } from "vitest";
import {
  GPAW_DEFAULT_PRESET_VALUES,
  GPAW_PRESET_LIMITS,
  isTerminalGpawState,
  preflightStructure,
  validatePreset,
} from "./gpawBridge";

// Diamond silicon, primitive two-atom cell, a = 5.431 angstrom (same geometry as the pilot fixture).
const a = 5.431;
const siliconCell = [
  [0, a / 2, a / 2],
  [a / 2, 0, a / 2],
  [a / 2, a / 2, 0],
];
const silicon = {
  cell: { vectors: siliconCell },
  sites: [
    { element: "Si", position: [0, 0, 0] },
    { element: "Si", position: [a / 4, a / 4, a / 4] },
  ],
  pbc: [true, true, true] as const,
};

describe("GPAW preflight of a Builder structure", () => {
  it("accepts the diamond silicon structure and produces the bridge input", () => {
    const { checks, input } = preflightStructure(silicon);
    expect(checks.every((check) => check.ok)).toBe(true);
    expect(input?.sites.map((site) => site.element)).toEqual(["Si", "Si"]);
    expect(input?.pbc).toEqual([true, true, true]);
  });

  it("refuses a non-periodic structure", () => {
    const { checks, input } = preflightStructure({ ...silicon, pbc: [true, true, false] });
    expect(checks.find((check) => check.id === "periodicity")?.ok).toBe(false);
    expect(input).toBeNull();
  });

  it("refuses unsupported elements and reports the ones found", () => {
    const { checks, input } = preflightStructure({ ...silicon, sites: [{ element: "Fe", position: [0, 0, 0] }] });
    const elements = checks.find((check) => check.id === "elements");
    expect(elements?.ok).toBe(false);
    expect(elements?.message).toContain("Fe");
    expect(input).toBeNull();
  });

  it("refuses more atoms than the pilot allows", () => {
    const sites = Array.from({ length: 9 }, (_, index) => ({ element: "Si", position: [index * 0.2, 0, 0] }));
    const { checks } = preflightStructure({ ...silicon, sites });
    expect(checks.find((check) => check.id === "atom_count")?.ok).toBe(false);
  });

  it("refuses overlapping sites, counting periodic images", () => {
    const sites = [
      { element: "Si", position: [0, 0, 0] },
      { element: "Si", position: [0.5, 0, 0] },
    ];
    expect(preflightStructure({ ...silicon, sites }).checks.find((check) => check.id === "overlap")?.ok).toBe(false);
  });

  it("reports a missing structure explicitly", () => {
    const { checks, input } = preflightStructure(null);
    expect(checks[0]?.id).toBe("structure");
    expect(checks[0]?.ok).toBe(false);
    expect(input).toBeNull();
  });
});

describe("GPAW preset validation", () => {
  it("accepts the default pilot values and returns the canonical preset", () => {
    const { errors, preset } = validatePreset({ ...GPAW_DEFAULT_PRESET_VALUES });
    expect(errors).toEqual({});
    expect(preset).toMatchObject({ name: "gpaw-static-pw-pbe-v1", functional: "PBE", mode: "pw", spin: "unpolarized" });
  });

  it("refuses values outside the declared limits, with the unit in the message", () => {
    const { errors, preset } = validatePreset({ ...GPAW_DEFAULT_PRESET_VALUES, ecut_ev: 50 });
    expect(preset).toBeNull();
    expect(errors.ecut_ev).toContain("eV");
  });

  it("refuses non-integer grids and iteration counts and non-numeric input", () => {
    expect(validatePreset({ ...GPAW_DEFAULT_PRESET_VALUES, kpts_per_axis: 2.5 }).errors.kpts_per_axis).toBeDefined();
    expect(validatePreset({ ...GPAW_DEFAULT_PRESET_VALUES, max_scf_iterations: 10.5 }).errors.max_scf_iterations).toBeDefined();
    expect(validatePreset({ ...GPAW_DEFAULT_PRESET_VALUES, smearing_ev: Number.NaN }).errors.smearing_ev).toBeDefined();
  });

  it("keeps the frontend limits identical to the adapter limits it mirrors", () => {
    expect(GPAW_PRESET_LIMITS.ecut_ev).toMatchObject({ min: 200, max: 1000 });
    expect(GPAW_PRESET_LIMITS.kpts_per_axis).toMatchObject({ min: 1, max: 12 });
    expect(GPAW_PRESET_LIMITS.smearing_ev).toMatchObject({ min: 0.001, max: 0.2 });
    expect(GPAW_PRESET_LIMITS.scf_energy_tolerance_ev).toMatchObject({ min: 1e-8, max: 1e-3 });
    expect(GPAW_PRESET_LIMITS.max_scf_iterations).toMatchObject({ min: 10, max: 300 });
  });
});

describe("GPAW run states", () => {
  it("treats only finished states as terminal", () => {
    expect(isTerminalGpawState("starting")).toBe(false);
    expect(isTerminalGpawState("running")).toBe(false);
    expect(isTerminalGpawState("cancelling")).toBe(false);
    expect(isTerminalGpawState("pending_reconciliation")).toBe(false);
    expect(isTerminalGpawState("supervisor_lost")).toBe(true);
    for (const state of ["completed", "not_converged", "error", "timeout", "cancelled", "start_failed", "cleanup_unconfirmed", "unknown", "supervisor_lost"] as const) {
      expect(isTerminalGpawState(state)).toBe(true);
    }
  });
});
