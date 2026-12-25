import { describe, expect, it } from "vitest";
import { traceRows, traceRun, type ReproductionRecord, type RunRecord } from "./evidenceTrace";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

function run(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    runId: "synthetic-run-1",
    engine: "gpaw",
    inputs: { kmesh: 12, cutoff_ev: 500 },
    outputs: { energy_ev_per_atom: -3.7, volume_angstrom3_per_atom: 16.5 },
    manifest: [{ path: "result.json", sha256: HASH_A }, { path: "log.txt", sha256: HASH_B }],
    ...overrides,
  };
}

function reproduction(overrides: Partial<ReproductionRecord> = {}): ReproductionRecord {
  return {
    originalRunId: "synthetic-run-1",
    reproducedRunId: "synthetic-run-2",
    independentOrigin: true,
    toleranceRelative: 1e-6,
    outputs: { energy_ev_per_atom: -3.7, volume_angstrom3_per_atom: 16.5 },
    ...overrides,
  };
}

describe("traceRun states", () => {
  it("is documented but not intact or reproduced when nothing has been checked", () => {
    const trace = traceRun(run());
    expect(trace.states).toEqual(["documented"]);
    expect(trace.intact.status).toBe("not_checked");
    expect(trace.reproduction.status).toBe("not_demonstrated");
  });

  it("is intact only when every manifest file exists and matches its hash", () => {
    const verified = traceRun(run({ recomputed: { "result.json": HASH_A, "log.txt": HASH_B } }));
    expect(verified.intact.status).toBe("verified");
    expect(verified.states).toContain("intact");
  });

  it("reports a modified file by name and does not claim intact", () => {
    const modified = traceRun(run({ recomputed: { "result.json": HASH_B, "log.txt": HASH_B } }));
    expect(modified.intact.status).toBe("modified");
    expect(modified.intact.modified).toEqual(["result.json"]);
    expect(modified.states).not.toContain("intact");
  });

  it("reports a missing file and does not claim intact", () => {
    const missing = traceRun(run({ recomputed: { "result.json": HASH_A } }));
    expect(missing.intact.status).toBe("missing");
    expect(missing.intact.missing).toEqual(["log.txt"]);
  });

  it("does not upgrade to independently reproduced without a matching independent record", () => {
    expect(traceRun(run(), [reproduction({ independentOrigin: false })]).reproduction.status).toBe("not_demonstrated");
    expect(traceRun(run(), [reproduction({ reproducedRunId: "synthetic-run-1" })]).reproduction.status).toBe("not_demonstrated");
  });

  it("reproduces only when every declared output agrees within the declared tolerance", () => {
    const ok = traceRun(run(), [reproduction()]);
    expect(ok.reproduction.status).toBe("independently_reproduced");
    expect(ok.states).toContain("independently_reproduced");
    const off = traceRun(run(), [reproduction({ outputs: { energy_ev_per_atom: -3.6, volume_angstrom3_per_atom: 16.5 } })]);
    expect(off.reproduction.status).toBe("not_demonstrated");
    expect(off.reproduction.reasons.join(" ")).toMatch(/energy_ev_per_atom/);
  });

  it("does not treat a reproduction with a missing output as agreeing", () => {
    const partial = traceRun(run(), [reproduction({ outputs: { energy_ev_per_atom: -3.7 } })]);
    expect(partial.reproduction.status).toBe("not_demonstrated");
  });

  it("keeps the four states separate: intact is not reproduction, and reproduction is not intact", () => {
    const trace = traceRun(run({ recomputed: { "result.json": HASH_A, "log.txt": HASH_B } }), []);
    expect(trace.states).toEqual(["documented", "intact"]);
    expect(trace.states).not.toContain("independently_reproduced");
  });

  it("lists missing documentation fields rather than inventing them", () => {
    const trace = traceRun(run({ engine: null, inputs: {}, manifest: [] }));
    expect(trace.documented.ok).toBe(false);
    expect(trace.documented.missing).toEqual(expect.arrayContaining(["engine", "inputs", "manifest"]));
    expect(trace.states).toEqual(["not_demonstrated"]);
  });
});

describe("traceRows", () => {
  it("produces one row per run with the separate states", () => {
    const rows = traceRows([traceRun(run({ recomputed: { "result.json": HASH_A, "log.txt": HASH_B } }))]);
    expect(rows).toEqual([
      { run_id: "synthetic-run-1", documented: "yes", integrity: "verified", reproduction: "not_demonstrated", states: "documented|intact" },
    ]);
  });
});
