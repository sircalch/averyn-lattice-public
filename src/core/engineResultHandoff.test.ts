import { createHash } from "node:crypto";
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { createEngineResultHandoff, ENGINE_RESULT_HANDOFF_MANIFEST_FILENAME, ENGINE_RESULT_FILENAME, ENGINE_RESULT_RO_CRATE_FILENAME, ENGINE_RESULT_STRUCTURE_FILENAME } from "./engineResultHandoff";
import { structureFromEngineInput, type EngineStructureInput } from "./engineInput";
import type { StructureData } from "./structure";

const structure: StructureData = {
  name: "fcc Cu displaced",
  filename: "fcc-cu-displaced.extxyz",
  format: "extxyz",
  sourceText: "4\nLattice=\"3.6 0 0 0 3.6 0 0 0 3.6\"\n",
  sites: [
    { id: "1", label: "Cu1", element: "Cu", position: [0.1, 0, 0] },
    { id: "2", label: "Cu2", element: "Cu", position: [0, 1.8, 1.8] },
    { id: "3", label: "Cu3", element: "Cu", position: [1.8, 0, 1.8] },
    { id: "4", label: "Cu4", element: "Cu", position: [1.8, 1.8, 0] },
  ],
  cell: { vectors: [[3.6, 0, 0], [0, 3.6, 0], [0, 0, 3.6]], lengths: [3.6, 3.6, 3.6], angles: [90, 90, 90], volume: 46.656 },
  pbc: [true, true, true],
  warnings: [],
  metadata: {},
};

const run = {
  schema: "averyn.materials-engine-run/3",
  run_id: "relax-run-1",
  started_at_utc: "2026-10-31T06:00:00.000Z",
  finished_at_utc: "2026-10-31T06:00:01.000Z",
  request: {
    operation: "experimental.emt_structure_relax",
    structure: {
      sites: structure.sites.map((site) => ({ id: site.id, element: site.element, position: site.position })),
      cell: { vectors: structure.cell!.vectors, volume: structure.cell!.volume },
      pbc: [true, true, true],
      source: { filename: "fcc-cu-displaced.extxyz", sha256: "a".repeat(64) },
    },
  },
  engine_response: {
    protocol: "averyn.engine-host/1",
    request_id: "relax-run-1",
    status: "ok",
    result: {
      schema: "averyn.engine-structure-relax-result/1",
      software: { model: "EMT", ase_version: "3.29.0", optimizer: "ase.optimize.FIRE" },
      input: { source: { filename: "fcc-cu-displaced.extxyz", sha256: "a".repeat(64) } },
      result: { final_potential_energy_ev: -0.02 },
      provenance: { limitations: ["Experimental fixed-cell result."] },
    },
  },
};

describe("createEngineResultHandoff", () => {
  it("creates a hash-addressed four-file RO-Crate result package", async () => {
    const output = await createEngineResultHandoff(structure, run, new Date("2026-10-31T06:01:00.000Z"));
    const entries = unzipSync(output.bytes);
    expect(Object.keys(entries).sort()).toEqual([
      ENGINE_RESULT_FILENAME,
      ENGINE_RESULT_HANDOFF_MANIFEST_FILENAME,
      ENGINE_RESULT_RO_CRATE_FILENAME,
      ENGINE_RESULT_STRUCTURE_FILENAME,
    ].sort());
    const manifest = JSON.parse(strFromU8(entries[ENGINE_RESULT_HANDOFF_MANIFEST_FILENAME]!)) as typeof output.manifest;
    expect(manifest.format).toBe("averyn-lattice-engine-result-handoff");
    expect(manifest.target.importStatus).toBe("experimental-import-proposal");
    expect(manifest.run.runId).toBe("relax-run-1");
    expect(manifest.input.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(manifest.result.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.parse(strFromU8(entries[ENGINE_RESULT_FILENAME]!))).toEqual(run);
    expect(strFromU8(entries[ENGINE_RESULT_RO_CRATE_FILENAME]!)).toContain(ENGINE_RESULT_HANDOFF_MANIFEST_FILENAME);
    expect(manifest.warnings).toContain("The original source file is not included in this package; its filename and SHA-256 are retained in the manifest.");
    expect(manifest.warnings).toContain("This experimental handoff is ingested by the current Averyn Workbench as a persisted Run and ScientificResult; successful ingestion does not establish scientific validity or physical accuracy.");
    expect(manifest.warnings).toContain("Imported evidence remains pending until independent validation and the required QA checks are recorded.");
    expect(manifest.warnings.join(" ")).not.toMatch(/does not yet ingest|must be mapped/i);
    expect(manifest.warnings).not.toContain("The original imported file remains separately available via source export; this file represents the currently edited structure only.");
  });

  it("packages the real saved one-site Cu run from its registered geometry after reopen", async () => {
    const sourceSha256 = "52542f95b4423249fabe887330d96a37a0ee4e6f005f3dc318daf939fe644d6f";
    const input: EngineStructureInput = {
      name: "fcc-cu.extxyz",
      filename: "fcc-cu.extxyz",
      format: "extxyz",
      source: { filename: "fcc-cu.extxyz", byte_length: 150, sha256: sourceSha256, hash_basis: "retained-source-bytes" },
      sites: [{ id: "0", element: "Cu", position: [0, 0, 0] }],
      cell: { vectors: [[0, 1.8, 1.8], [1.8, 0, 1.8], [1.8, 1.8, 0]], volume: 11.664 },
      pbc: [true, true, true],
    };
    const savedRun = {
      schema: "averyn.materials-engine-run/2",
      run_id: "f48c246b-f1a0-466c-ab6c-c149a859f142",
      started_at_utc: "2026-11-04T06:25:51.200Z",
      finished_at_utc: "2026-11-04T06:25:53.391Z",
      request: { operation: "experimental.emt_structure_static", structure: input },
      engine_response: {
        protocol: "averyn.engine-host/1",
        request_id: "f48c246b-f1a0-466c-ab6c-c149a859f142",
        status: "ok",
        result: {
          schema: "averyn.engine-structure-result/1",
          software: { model: "Effective Medium Theory (EMT)", ase_version: "3.29.0", python_version: "3.12.10" },
          input: { source: { filename: "fcc-cu.extxyz", sha256: sourceSha256 } },
          result: { potential_energy_ev: -0.006688768685791047 },
          provenance: { limitations: ["EMT is an approximate interatomic model, not DFT."] },
        },
      },
    };
    const output = await createEngineResultHandoff(
      structureFromEngineInput(input),
      savedRun,
      new Date("2026-11-04T06:40:00.000Z"),
    );
    const entries = unzipSync(output.bytes);
    const manifest = JSON.parse(strFromU8(entries[ENGINE_RESULT_HANDOFF_MANIFEST_FILENAME]!)) as typeof output.manifest;
    const structureBytes = entries[ENGINE_RESULT_STRUCTURE_FILENAME]!;
    const resultBytes = entries[ENGINE_RESULT_FILENAME]!;

    expect(Object.keys(entries).sort()).toEqual([
      ENGINE_RESULT_FILENAME,
      ENGINE_RESULT_HANDOFF_MANIFEST_FILENAME,
      ENGINE_RESULT_RO_CRATE_FILENAME,
      ENGINE_RESULT_STRUCTURE_FILENAME,
    ].sort());
    expect(manifest.run.runId).toBe("f48c246b-f1a0-466c-ab6c-c149a859f142");
    expect(manifest.input.sourceSha256).toBe(sourceSha256);
    expect(manifest.input.sha256).toBe(createHash("sha256").update(structureBytes).digest("hex"));
    expect(manifest.result.sha256).toBe(createHash("sha256").update(resultBytes).digest("hex"));
    expect(strFromU8(structureBytes)).toContain("Cu 0 0 0");
    expect(strFromU8(resultBytes)).toContain('"potential_energy_ev": -0.006688768685791047');
    expect(manifest.target.scientificResultMapping).toBe("pending-consumer-validation");
    expect(manifest.warnings).toContain("The original source file is not included in this package; its filename and SHA-256 are retained in the manifest.");
  });

  it("rejects EOS and unversioned payloads because this package is for structure results", async () => {
    await expect(createEngineResultHandoff(structure, { ...run, schema: "averyn.materials-engine-run/1", request: { operation: "experimental.emt_fcc_cu_eos" } })).rejects.toThrow(/Only registered structure calculations/);
    await expect(createEngineResultHandoff(structure, { ...run, schema: "unknown" })).rejects.toThrow(/versioned saved engine run/);
  });

  it("rejects a result when the open geometry has changed since the run", async () => {
    const changed = { ...structure, sites: [{ ...structure.sites[0]!, position: [0.2, 0, 0] as [number, number, number] }, ...structure.sites.slice(1)] };
    await expect(createEngineResultHandoff(changed, run)).rejects.toThrow(/no longer matches the structure registered/);
  });

  it("rejects a result when isotope identity is not present in the registered engine input", async () => {
    const labeled = { ...structure, sites: [{ ...structure.sites[0]!, isotopeMassNumber: 65 }, ...structure.sites.slice(1)] };
    await expect(createEngineResultHandoff(labeled, run)).rejects.toThrow(/no longer matches the structure registered/);
  });

  it("rejects a run when the request and response source hashes do not match", async () => {
    const mismatched = {
      ...run,
      engine_response: {
        ...run.engine_response,
        result: {
          ...run.engine_response.result,
          input: { source: { filename: "fcc-cu-displaced.extxyz", sha256: "c".repeat(64) } },
        },
      },
    };
    await expect(createEngineResultHandoff(structure, mismatched)).rejects.toThrow(/different source provenance/);
  });
});
