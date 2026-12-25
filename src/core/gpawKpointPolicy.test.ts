import { describe, expect, it } from "vitest";
import {
  GPAW_DEFAULT_KPOINT_POLICY,
  GPAW_DEFAULT_PRESET_VALUES,
  classifyEvidence,
  convergenceVerdict,
  describeKpointMesh,
  evidenceClassLabel,
  evidenceLabel,
  formatMevPerAtom,
  kpointPolicyOf,
  summarizeRun,
  validatePreset,
  type ConvergencePoint,
  type GpawRunStatus,
} from "./gpawBridge";

const a = 5.431;
const cell = [
  [0, a / 2, a / 2],
  [a / 2, 0, a / 2],
  [a / 2, a / 2, 0],
];

function requestFor(options: { kpts?: number; ecut?: number; policy?: string | null; siteShift?: number } = {}) {
  const preset: Record<string, unknown> = {
    name: "gpaw-static-pw-pbe-v1",
    functional: "PBE",
    mode: "pw",
    ecut_ev: options.ecut ?? 300,
    kpts_per_axis: options.kpts ?? 8,
    smearing_ev: 0.05,
    spin: "unpolarized",
    scf_energy_tolerance_ev: 1e-6,
    max_scf_iterations: 100,
  };
  if (options.policy !== null) preset.kpoint_policy = options.policy ?? "gamma";
  return {
    structure: {
      cell_vectors_angstrom: cell,
      sites: [
        { element: "Si", position_angstrom: [0, 0, 0] },
        { element: "Si", position_angstrom: [a / 4 + (options.siteShift ?? 0), a / 4, a / 4] },
      ],
      pbc: [true, true, true],
    },
    preset,
  };
}

function statusFor(options: Parameters<typeof requestFor>[0] & { state?: GpawRunStatus["state"]; evidence?: string; energy?: number; runId?: string } = {}): GpawRunStatus {
  return {
    run_id: options.runId ?? "dft-0123456789abcdef",
    state: options.state ?? "completed",
    reconciled: null,
    run_dir: "/home/user/averyn-gpaw-runs/dft-0123456789abcdef",
    launch: null,
    cleanup: { clean: true },
    cancel: null,
    live_processes: 0,
    classification: "smoke",
    request: requestFor(options),
    evidence: options.evidence === undefined ? null : { status: options.evidence },
    integrity: null,
    result: {
      status: "ok",
      error: null,
      energy_free_ev: -10.8,
      energy_extrapolated_t0_ev: options.energy ?? -10.79,
      smearing_contribution_ev: 0.01,
      fermi_level_ev: 6.1,
      valence_electrons: 8,
      scf_converged: true,
      iterations: 8,
      wall_seconds: 4.5,
      engine: { name: "GPAW", version: "26.7.0" },
      ase_version: "3.29.0",
      python: "3.12.3",
      parameters: {},
      setups: [{ element: "Si", file: "Si.PBE.gz", sha256: "2defcf97f4072f0946dd4ad44cbb78bb48987a64f38a79afbf62ff66c6154ef0" }],
      log_sha256: "00",
      max_rss_kb: 150 * 1024,
    },
  } as unknown as GpawRunStatus;
}

describe("k-point policy in the preset", () => {
  const values = { ...GPAW_DEFAULT_PRESET_VALUES };

  it("defaults to the Γ-centred mesh, which is also the historical meaning", () => {
    expect(GPAW_DEFAULT_KPOINT_POLICY).toBe("gamma");
    expect(validatePreset(values).preset?.kpoint_policy).toBe("gamma");
    expect(kpointPolicyOf(undefined)).toBe("gamma");
  });

  it("carries the chosen Monkhorst–Pack policy into the preset", () => {
    expect(validatePreset(values, "monkhorst-pack").preset?.kpoint_policy).toBe("monkhorst-pack");
  });

  it("refuses anything outside the closed set, with a message", () => {
    for (const bad of ["shifted", "Gamma", "", null, 1]) {
      const result = validatePreset(values, bad);
      expect(result.preset, String(bad)).toBeNull();
      expect(result.errors.kpoint_policy, String(bad)).toBeTruthy();
    }
    expect(kpointPolicyOf("shifted")).toBeNull();
  });

  it("keeps the numeric limits in force alongside the policy", () => {
    const result = validatePreset({ ...values, kpts_per_axis: 13 }, "gamma");
    expect(result.preset).toBeNull();
    expect(result.errors.kpts_per_axis).toBeTruthy();
  });
});

describe("what the chosen mesh means", () => {
  it("describes the Γ-centred mesh as including Γ, with the full mesh size", () => {
    const text = describeKpointMesh("gamma", 8, "en");
    expect(text.meaning).toContain("Γ");
    expect(text.fullMesh).toContain("8×8×8 = 512");
  });

  it("states the Monkhorst–Pack behaviour for even and odd meshes", () => {
    const text = describeKpointMesh("monkhorst-pack", 4, "es");
    expect(text.title).toBe("Monkhorst–Pack");
    expect(text.meaning).toContain("no incluye Γ");
    expect(text.meaning).toContain("impar incluye Γ");
  });

  it("reports an invalid mesh size instead of a count", () => {
    expect(describeKpointMesh("gamma", 0, "en").fullMesh).toBe("Invalid mesh.");
  });
});

describe("summary of a stored run", () => {
  it("separates a completed calculation from its finalized evidence", () => {
    const completed = summarizeRun(statusFor({ evidence: "not_finalized" }));
    expect(completed.state).toBe("completed");
    expect(completed.finalized).toBe(false);
    expect(completed.evidence).toBe("not_finalized");

    const finalized = summarizeRun(statusFor({ evidence: "finalized" }));
    expect(finalized.finalized).toBe(true);
  });

  it("reads the energy per atom and the runtime and memory of the run", () => {
    const summary = summarizeRun(statusFor({ energy: -10.79 }));
    expect(summary.atoms).toBe(2);
    expect(summary.energyPerAtomEv).toBeCloseTo(-5.395, 6);
    expect(summary.runtimeS).toBe(4.5);
    expect(summary.maxMemoryMb).toBeCloseTo(150, 6);
  });

  it("treats a record without a policy as Γ-centred", () => {
    expect(summarizeRun(statusFor({ policy: null } as never)).kpointPolicy).toBe("gamma");
  });

  it("keeps the compatibility key across k and cutoff, and changes it with policy, engine or structure", () => {
    const base = summarizeRun(statusFor({ kpts: 8, ecut: 300 })).compatibilityKey;
    expect(base).not.toBeNull();
    expect(summarizeRun(statusFor({ kpts: 12, ecut: 600 })).compatibilityKey).toBe(base);
    expect(summarizeRun(statusFor({ kpts: 8, policy: "monkhorst-pack" })).compatibilityKey).not.toBe(base);
    expect(summarizeRun(statusFor({ kpts: 8, siteShift: 0.2 })).compatibilityKey).not.toBe(base);
  });

  it("names every evidence state in both languages", () => {
    expect(evidenceLabel("finalized", "en")).toContain("original manifest");
    expect(evidenceLabel("finalized", "es")).toContain("manifiesto original");
    expect(evidenceLabel("unknown_state", "en")).toBe("unknown_state");
  });

  it("separates the evidence classes: a missing manifest is not a lost supervisor by itself", () => {
    const base = { state: "completed" as const, logMatches: null, origin: null };
    expect(classifyEvidence({ ...base, evidence: "finalized" })).toBe("finalized_original");
    expect(classifyEvidence({ ...base, evidence: "not_finalized", origin: { evidenceOrigin: "historical_pre_finalization" } })).toBe("pre_finalization_historical");
    expect(classifyEvidence({ ...base, evidence: "not_finalized", origin: { supplement: { kind: "external_backfill", path: "x", logMatchesResult: true } } })).toBe("external_backfill");
    expect(classifyEvidence({ ...base, evidence: "not_finalized", origin: { supplement: { kind: "external_backfill", path: "x", logMatchesResult: false } } })).toBe("external_supplement_log_differs");
    expect(classifyEvidence({ ...base, evidence: "not_finalized", origin: { supplement: { kind: "external_backfill", path: "x", logMatchesResult: null } } })).toBe("external_supplement_unverified");
    expect(classifyEvidence({ ...base, evidence: "not_finalized", origin: null })).toBe("unknown");
    expect(classifyEvidence({ ...base, state: "supervisor_lost", evidence: "not_finalized", origin: { evidenceOrigin: "historical_pre_finalization" } })).toBe("supervisor_lost");
  });

  it("never presents an external supplement as an original manifest", () => {
    for (const cls of ["external_backfill", "external_supplement_log_differs", "external_supplement_unverified"] as const) {
      expect(evidenceClassLabel(cls, "es")).toContain("suplemento externo");
      expect(evidenceClassLabel(cls, "es")).toContain("sin manifiesto original");
    }
    expect(evidenceClassLabel("pre_finalization_historical", "es")).toContain("No es una pérdida del supervisor");
  });

  it("keeps tiny step values visible instead of rounding them to zero", () => {
    expect(formatMevPerAtom(-0.0000085)).toBe("-8.500e-6");
    expect(formatMevPerAtom(-0.0526)).toBe("-0.052600");
    expect(formatMevPerAtom(null)).toBe("—");
  });

  it("does not compare a run whose record omits a required parameter", () => {
    const status = statusFor({});
    const withoutPaw = { ...status, result: { ...status.result!, setups: [] } } as GpawRunStatus;
    const summary = summarizeRun(withoutPaw);
    expect(summary.compatibilityKey).toBeNull();
    expect(summary.missingForComparison).toContain("PAW datasets");
  });
});

describe("numerical verdict of one series", () => {
  const point = (value: number, energy: number, scf = true): ConvergencePoint => ({
    runId: `dft-${value}`,
    kpointsPerAxis: value,
    ecutEv: 300,
    energyPerAtomEv: energy / 2,
    energyExtrapolatedEv: energy,
    scfConverged: scf,
    finalized: true,
    evidence: "finalized",
    state: "completed",
    origin: null,
    logMatches: null,
    atoms: 2,
  });

  it("is claimed only when the last two steps meet the tolerance and every SCF converged", () => {
    const verdict = convergenceVerdict([point(4, -10.6), point(6, -10.6004), point(8, -10.60045)], "kpointsPerAxis", 1);
    expect(verdict.claimed).toBe(true);
  });

  it("is not claimed when the last step exceeds the tolerance", () => {
    expect(convergenceVerdict([point(4, -10.6), point(6, -10.6004), point(8, -10.6040)], "kpointsPerAxis", 1).claimed).toBe(false);
  });

  it("is not claimed on SCF convergence alone, and a single step is not enough", () => {
    expect(convergenceVerdict([point(4, -10.6, false), point(6, -10.6, false), point(8, -10.6, false)], "kpointsPerAxis", 1).claimed).toBe(false);
    expect(convergenceVerdict([point(4, -10.6), point(8, -10.6)], "kpointsPerAxis", 1).claimed).toBe(false);
  });

  it("accepts a step exactly at the tolerance (boundary inclusive)", () => {
    const points = [point(4, -10.6), point(6, -10.6 - 0.002), point(8, -10.6 - 0.002)];
    const magnitude = Math.abs(convergenceVerdict(points, "kpointsPerAxis", 1000).steps[0]?.deltaMevPerAtom ?? Number.NaN);
    expect(convergenceVerdict(points, "kpointsPerAxis", magnitude).steps[0]?.accepted).toBe(true);
    expect(convergenceVerdict(points, "kpointsPerAxis", magnitude * 0.999).steps[0]?.accepted).toBe(false);
  });
});
