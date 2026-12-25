import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { createStructureHandoff, HANDOFF_MANIFEST_FILENAME, HANDOFF_SCHEMA_VERSION, importStructureHandoff } from "./handoff";
import { bytesToBase64 } from "./sourceIntegrity";
import { parseCif } from "./cif";

const sourceBytes = new Uint8Array(readFileSync("fixtures/cod-9008678.cif"));
const sourceText = new TextDecoder().decode(sourceBytes);

describe("versioned RO-Crate structure handoff", () => {
  it("packages the edited structure, a versioned hash manifest, and flat RO-Crate metadata", async () => {
    const structure = {
      ...parseCif(sourceText, "nested folder/halite source.cif"),
      sourceBytesBase64: bytesToBase64(sourceBytes),
    };
    const createdAt = new Date("2026-10-25T12:34:56.000Z");
    const handoff = await createStructureHandoff(structure, createdAt);
    const entries = unzipSync(handoff.bytes);
    const entryNames = Object.keys(entries).sort();

    expect(handoff.filename).toBe("Halite.handoff.rocrate.zip");
    expect(handoff.mimeType).toBe("application/zip");
    expect(entryNames).toEqual([HANDOFF_MANIFEST_FILENAME, "ro-crate-metadata.json", "structure.extxyz"]);

    const manifestText = strFromU8(entries[HANDOFF_MANIFEST_FILENAME]!);
    const manifest = JSON.parse(manifestText) as typeof handoff.manifest;
    const payload = entries["structure.extxyz"]!;
    expect(manifest.format).toBe("averyn-lattice-structure-handoff");
    expect(manifest.schemaVersion).toBe(HANDOFF_SCHEMA_VERSION);
    expect(manifest.createdAt).toBe(createdAt.toISOString());
    expect(manifest.source.filename).toBe("halite source.cif");
    expect(manifest.source.includedInPackage).toBe(false);
    expect(manifest.source.hashBasis).toBe("retained-source-bytes");
    expect(manifest.source.sha256).toBe(createHash("sha256").update(sourceBytes).digest("hex"));
    expect(manifest.payload.sha256).toBe(createHash("sha256").update(payload).digest("hex"));
    expect(manifest.payload.byteLength).toBe(payload.byteLength);
    expect(manifest.payload.atomCount).toBe(8);
    expect(manifest.payload.composition).toEqual([{ element: "Cl", count: 4 }, { element: "Na", count: 4 }]);
    expect(manifest.payload.cellVectorsAngstrom).toEqual(structure.cell?.vectors);
    expect(manifest.payload.pbc).toEqual([true, true, true]);
    expect(manifest.transformations.detailedHistoryIncluded).toBe(false);
    expect(manifest.warnings).toContain("The original source file is not included; its hash is producer-reported and cannot be verified from this package.");

    const crate = JSON.parse(strFromU8(entries["ro-crate-metadata.json"]!)) as {
      "@context": string;
      "@graph": { "@id": string; "@type": string | string[]; hasPart?: { "@id": string }[] }[];
    };
    expect(crate["@context"]).toBe("https://w3id.org/ro/crate/1.3/context");
    expect(crate["@graph"].map((entity) => entity["@id"])).toEqual([
      "ro-crate-metadata.json", "./", "structure.extxyz", HANDOFF_MANIFEST_FILENAME, "#averyn-lattice-software", "#structure-export-action",
    ]);
    expect(crate["@graph"].every((entity) => Boolean(entity["@type"]))).toBe(true);
    expect(crate["@graph"][1]?.hasPart).toEqual([{ "@id": "structure.extxyz" }, { "@id": HANDOFF_MANIFEST_FILENAME }]);
    expect(crate["@graph"].map((entity) => entity["@id"]).filter((id) => id === "./")).toHaveLength(1);

    const restored = await importStructureHandoff(handoff.bytes);
    expect(restored.filename).toBe("structure.extxyz");
    expect(restored.sites.map(({ element, position }) => ({ element, position }))).toEqual(structure.sites.map(({ element, position }) => ({ element, position })));
    expect(restored.cell?.vectors).toEqual(structure.cell?.vectors);
    expect(restored.pbc).toEqual(structure.pbc);
    expect(restored.metadata.handoffSourceSha256).toBe(manifest.source.sha256);
    expect(restored.warnings).toContain("Edit history is summarized by operation kind and count only.");
  });

  it("labels the fallback source hash as UTF-8 text when original bytes are unavailable", async () => {
    const structure = parseCif(sourceText, "source.cif");
    const result = await createStructureHandoff(structure, new Date("2026-10-25T00:00:00.000Z"));
    expect(result.manifest.source.hashBasis).toBe("source-text-utf8");
    expect(result.manifest.source.sha256).toBe(createHash("sha256").update(sourceText, "utf8").digest("hex"));
  });

  it("rejects payload tampering and expanded ZIP entries beyond the actual output bound", async () => {
    const structure = {
      ...parseCif(sourceText, "halite.cif"),
      sourceBytesBase64: bytesToBase64(sourceBytes),
    };
    const handoff = await createStructureHandoff(structure, new Date("2026-10-25T00:00:00.000Z"));
    const entries = unzipSync(handoff.bytes);
    const changedPayload = entries["structure.extxyz"]!.slice();
    const changedIndex = changedPayload.length - 2;
    changedPayload[changedIndex] = (changedPayload[changedIndex] ?? 0) ^ 1;
    const tampered = zipSync({ ...entries, "structure.extxyz": changedPayload });
    await expect(importStructureHandoff(tampered)).rejects.toThrow(/SHA-256/);

    const bombPayload = strToU8("x".repeat(4 * 1024 * 1024 + 1));
    const bomb = zipSync({
      "ro-crate-metadata.json": strToU8("{}"),
      "structure.extxyz": bombPayload,
      "materials-handoff.json": strToU8("{}"),
    }, { level: 9 });
    const view = new DataView(bomb.buffer, bomb.byteOffset, bomb.byteLength);
    const findSignature = (signature: number, start = 0, end = bomb.length - 4) => {
      for (let offset = start; offset <= end; offset += 1) if (view.getUint32(offset, true) === signature) return offset;
      return -1;
    };
    const targetName = "structure.extxyz";
    const localHeader = findSignature(0x04034b50);
    let targetLocalHeader = -1;
    for (let offset = localHeader; offset >= 0 && offset < bomb.length;) {
      if (view.getUint32(offset, true) !== 0x04034b50) break;
      const nameLength = view.getUint16(offset + 26, true);
      const extraLength = view.getUint16(offset + 28, true);
      const name = strFromU8(bomb.subarray(offset + 30, offset + 30 + nameLength));
      if (name === targetName) { targetLocalHeader = offset; break; }
      offset += 30 + nameLength + extraLength + view.getUint32(offset + 18, true);
    }
    const endRecord = findSignature(0x06054b50, Math.max(0, bomb.length - 65_557));
    const centralOffset = view.getUint32(endRecord + 16, true);
    const centralSize = view.getUint32(endRecord + 12, true);
    let targetCentralHeader = -1;
    for (let offset = centralOffset; offset < centralOffset + centralSize;) {
      const nameLength = view.getUint16(offset + 28, true);
      const extraLength = view.getUint16(offset + 30, true);
      const commentLength = view.getUint16(offset + 32, true);
      const name = strFromU8(bomb.subarray(offset + 46, offset + 46 + nameLength));
      if (name === targetName) { targetCentralHeader = offset; break; }
      offset += 46 + nameLength + extraLength + commentLength;
    }
    expect(targetLocalHeader).toBeGreaterThanOrEqual(0);
    expect(targetCentralHeader).toBeGreaterThanOrEqual(0);
    view.setUint32(targetLocalHeader + 22, 1, true);
    view.setUint32(targetCentralHeader + 24, 1, true);
    await expect(importStructureHandoff(bomb)).rejects.toThrow(/expanded|size limit/);
  });
});
