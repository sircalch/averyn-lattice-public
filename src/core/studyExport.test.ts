import { describe, expect, it, vi, beforeEach } from "vitest";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));

import { buildManifest, csvOf, exportPackage, fromBase64, sha256Hex, toBase64, utf8, type ExportFile } from "./studyExport";

describe("hashing and encoding", () => {
  it("computes the SHA-256 of the bytes (known vector)", async () => {
    expect(await sha256Hex(utf8("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("base64 round-trips every byte value, including large inputs built in chunks", () => {
    const bytes = new Uint8Array(200_000).map((_, i) => (i * 37) % 256);
    expect(Array.from(fromBase64(toBase64(bytes)))).toEqual(Array.from(bytes));
  });
});

describe("csv", () => {
  it("keeps twelve significant digits so small differences are not lost", () => {
    const text = csvOf(["n", "delta"], [{ n: 6, delta: 0.0000040123456789 }]);
    const cell = Number(text.split("\n")[1]?.split(",")[1]);
    expect(cell).toBe(Number((0.0000040123456789).toPrecision(12)));
    expect(cell).toBeGreaterThan(0);
  });

  it("quotes cells that contain separators or quotes", () => {
    const text = csvOf(["label"], [{ label: 'E3-A, "Γ 4"' }]);
    expect(text.split("\n")[1]).toBe('"E3-A, ""Γ 4"""');
  });

  it("writes an empty cell for a missing value, never zero", () => {
    expect(csvOf(["x", "y"], [{ x: 1, y: null }]).split("\n")[1]).toBe("1,");
  });
});

describe("manifest", () => {
  it("records every file's type, size and hash, with the integrity notice", () => {
    const text = buildManifest({
      studyId: "al-fcc-convergence-n4-20", title: "Al", exportedUtc: "2026-11-11T00:00:00Z",
      files: [{ name: "series.csv", type: "text/csv", schema: null, bytes: 10, sha256: "ab" }],
      parameters: { ecut_ev: 600, smearing_ev: 0.1 }, units: { energy: "eV/atom" }, provenance: [], validation: { state: "NOT_CONVERGED" },
    });
    const parsed = JSON.parse(text);
    expect(parsed.schema).toBe("averyn.export-manifest/1");
    expect(parsed.files[0].sha256).toBe("ab");
    expect(parsed.validation_state.state).toBe("NOT_CONVERGED");
    expect(parsed.integrity_notice).toMatch(/do not establish that the science is correct/);
  });
});

describe("exportPackage", () => {
  beforeEach(() => invokeMock.mockReset());

  it("passes base64 content and accepts a package whose files were read back with the same hashes", async () => {
    const files: ExportFile[] = [{ name: "a.csv", data: utf8("n\n6\n"), type: "text/csv" }];
    const expected = utf8("n\n6\n");
    invokeMock.mockResolvedValue({
      status: "saved",
      files: [{ name: "a.csv", bytes: expected.length, sha256: await sha256Hex(expected) }],
    });
    const result = await exportPackage(files);
    expect(result.status).toBe("saved");
    expect(invokeMock).toHaveBeenCalledWith("gpaw_save_package", { files: [{ name: "a.csv", content_base64: toBase64(utf8("n\n6\n")) }] });
  });

  it("refuses the package when a file on disk differs from the bytes exported", async () => {
    const files: ExportFile[] = [{ name: "a.csv", data: utf8("n\n6\n"), type: "text/csv" }];
    invokeMock.mockResolvedValue({ status: "saved", files: [{ name: "a.csv", bytes: 5, sha256: "0".repeat(64) }] });
    await expect(exportPackage(files)).rejects.toThrow(/verification failed/);
  });

  it("reports a cancelled dialog as cancelled and writes nothing", async () => {
    invokeMock.mockResolvedValue({ status: "cancelled" });
    expect((await exportPackage([{ name: "a.csv", data: utf8("x"), type: "text/csv" }])).status).toBe("cancelled");
  });

  it("refuses an unexpected response shape", async () => {
    invokeMock.mockResolvedValue("ok");
    await expect(exportPackage([{ name: "a.csv", data: utf8("x"), type: "text/csv" }])).rejects.toThrow(/unexpected shape/);
  });
});
