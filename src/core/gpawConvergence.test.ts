import { describe, expect, it } from "vitest";
import { summarizeRun, type GpawRunStatus, type GpawRunSummary } from "./gpawBridge";
import { groupConvergenceSeries, nonComparableRuns } from "./gpawConvergence";

const a = 5.431;
const cell = [
  [0, a / 2, a / 2],
  [a / 2, 0, a / 2],
  [a / 2, a / 2, 0],
];

function run(runId: string, options: { kpts: number; ecut: number; energy: number; policy?: string | null; engine?: string; siteShift?: number }): GpawRunSummary {
  const preset: Record<string, unknown> = {
    name: "gpaw-static-pw-pbe-v1", functional: "PBE", mode: "pw", ecut_ev: options.ecut, kpts_per_axis: options.kpts,
    smearing_ev: 0.05, spin: "unpolarized", scf_energy_tolerance_ev: 1e-6, max_scf_iterations: 100,
  };
  if (options.policy !== null) preset.kpoint_policy = options.policy ?? "gamma";
  const status = {
    run_id: runId, state: "completed", reconciled: null, run_dir: `/runs/${runId}`, launch: null, cleanup: { clean: true },
    cancel: null, live_processes: 0, classification: null,
    request: {
      structure: {
        cell_vectors_angstrom: cell,
        sites: [
          { element: "Si", position_angstrom: [0, 0, 0] },
          { element: "Si", position_angstrom: [a / 4 + (options.siteShift ?? 0), a / 4, a / 4] },
        ],
        pbc: [true, true, true],
      },
      preset,
    },
    result: {
      status: "ok", error: null, energy_free_ev: options.energy, energy_extrapolated_t0_ev: options.energy,
      smearing_contribution_ev: 0, fermi_level_ev: 6, valence_electrons: 8, scf_converged: true, iterations: 8,
      wall_seconds: 3, engine: { name: "GPAW", version: options.engine ?? "26.7.0" }, ase_version: "3.29.0", python: "3.12.3",
      parameters: {}, setups: [{ element: "Si", file: "Si.PBE.gz", sha256: "2defcf97f4072f0946dd4ad44cbb78bb48987a64f38a79afbf62ff66c6154ef0" }], log_sha256: "00",
    },
  } as unknown as GpawRunStatus;
  return summarizeRun(status);
}

describe("grouping of stored runs into comparable series", () => {
  it("builds a k series and a cutoff series from runs that differ only in those parameters", () => {
    const runs = [
      run("dft-000000000000000a", { kpts: 4, ecut: 300, energy: -10.6 }),
      run("dft-000000000000000b", { kpts: 8, ecut: 300, energy: -10.7 }),
      run("dft-000000000000000c", { kpts: 8, ecut: 400, energy: -10.71 }),
    ];
    const groups = groupConvergenceSeries(runs);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.kSeries?.fixedParameter).toBe("ecutEv");
    expect(groups[0]?.kSeries?.fixedValue).toBe(300);
    expect(groups[0]?.kSeries?.points.map((p) => p.kpointsPerAxis)).toEqual([4, 8]);
    expect(groups[0]?.cutoffSeries?.fixedParameter).toBe("kpointsPerAxis");
    expect(groups[0]?.cutoffSeries?.points.map((p) => p.ecutEv)).toEqual([300, 400]);
  });

  it("never compares different policies, engines or structures", () => {
    const runs = [
      run("dft-000000000000000a", { kpts: 4, ecut: 300, energy: -10.6 }),
      run("dft-000000000000000b", { kpts: 8, ecut: 300, energy: -10.7, policy: "monkhorst-pack" }),
      run("dft-000000000000000c", { kpts: 8, ecut: 300, energy: -10.7, engine: "26.8.0" }),
      run("dft-000000000000000d", { kpts: 8, ecut: 300, energy: -10.7, siteShift: 0.3 }),
    ];
    const groups = groupConvergenceSeries(runs);
    // Each run is alone in its group, so no group has two points to compare.
    expect(groups).toHaveLength(0);
  });

  it("reads a record without a policy as Γ-centred, so historical runs group with explicit Γ runs", () => {
    const runs = [
      run("dft-000000000000000a", { kpts: 4, ecut: 300, energy: -10.6, policy: null }),
      run("dft-000000000000000b", { kpts: 8, ecut: 300, energy: -10.7, policy: "gamma" }),
    ];
    const groups = groupConvergenceSeries(runs);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.policy).toBe("gamma");
    expect(groups[0]?.kSeries?.points).toHaveLength(2);
  });

  it("keeps one point per varied value, the most recent (first listed)", () => {
    const runs = [
      run("dft-000000000000000n", { kpts: 8, ecut: 300, energy: -10.79 }),
      run("dft-000000000000000o", { kpts: 8, ecut: 300, energy: -10.5 }),
      run("dft-000000000000000p", { kpts: 4, ecut: 300, energy: -10.6 }),
    ];
    const series = groupConvergenceSeries(runs)[0]?.kSeries;
    // The first listed run for k = 8 (n) is kept; the later duplicate (o) is dropped; k = 4 (p) is kept.
    expect(series?.points.map((p) => p.runId)).toEqual(["dft-000000000000000n", "dft-000000000000000p"]);
  });

  it("leaves out runs without an energy or without a compatibility key", () => {
    const incomplete = { ...run("dft-000000000000000a", { kpts: 4, ecut: 300, energy: -10.6 }), energyPerAtomEv: null };
    expect(groupConvergenceSeries([incomplete, run("dft-000000000000000b", { kpts: 8, ecut: 300, energy: -10.7 })])).toHaveLength(0);
  });
});

describe("runs that cannot be compared are listed, never completed", () => {
  it("lists a run whose record omits the PAW datasets, with the missing field named", () => {
    const withoutPaw = run("dft-000000000000000e", { kpts: 6, ecut: 300, energy: -10.7 });
    const incomplete = { ...withoutPaw, compatibilityKey: null, missingForComparison: ["PAW datasets"] };
    expect(nonComparableRuns([incomplete])).toEqual([{ runId: "dft-000000000000000e", missing: ["PAW datasets"] }]);
  });

  it("does not put an incomplete run into any comparison group", () => {
    const complete = [
      run("dft-000000000000000a", { kpts: 4, ecut: 300, energy: -10.6 }),
      run("dft-000000000000000b", { kpts: 8, ecut: 300, energy: -10.7 }),
    ];
    const incomplete = { ...run("dft-000000000000000c", { kpts: 12, ecut: 300, energy: -10.79 }), compatibilityKey: null };
    const groups = groupConvergenceSeries([...complete, incomplete]);
    expect(groups[0]?.kSeries?.points.map((p) => p.runId)).toEqual(["dft-000000000000000a", "dft-000000000000000b"]);
  });
});
