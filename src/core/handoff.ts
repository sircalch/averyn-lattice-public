import { strToU8, Unzip, UnzipInflate, UnzipPassThrough, zipSync } from "fflate";
import { base64ToBytes, bytesToBase64 } from "./sourceIntegrity";
import { parseXyz } from "./xyz";
import { writeEditedStructure } from "./xyzWriter";
import { MAX_HANDOFF_ARCHIVE_BYTES, MAX_HANDOFF_PAYLOAD_BYTES, StructureInputError, type StructureData, type StructureOperation } from "./structure";

export const HANDOFF_FORMAT = "averyn-lattice-structure-handoff";
export const HANDOFF_SCHEMA_VERSION = 1;
export const RO_CRATE_VERSION = "1.3";
export const HANDOFF_MANIFEST_FILENAME = "materials-handoff.json";

const PRODUCER_VERSION = "0.0.1";
const PAYLOAD_FILENAME = "structure.extxyz";
const RO_CRATE_FILENAME = "ro-crate-metadata.json";
const MAX_HANDOFF_METADATA_BYTES = 256 * 1024;

export interface StructureHandoffManifest {
  readonly format: typeof HANDOFF_FORMAT;
  readonly schemaVersion: typeof HANDOFF_SCHEMA_VERSION;
  readonly createdAt: string;
  readonly producer: { readonly name: string; readonly version: string };
  readonly source: {
    readonly filename: string;
    readonly byteLength: number;
    readonly sha256: string;
    readonly hashBasis: "retained-source-bytes" | "source-text-utf8";
    readonly includedInPackage: false;
  };
  readonly payload: {
    readonly filename: typeof PAYLOAD_FILENAME;
    readonly format: "xyz" | "extxyz";
    readonly byteLength: number;
    readonly sha256: string;
    readonly atomCount: number;
    readonly composition: readonly { readonly element: string; readonly count: number }[];
    readonly coordinateConvention: "cartesian";
    readonly coordinateUnit: "angstrom";
    readonly cellVectorsAngstrom: readonly (readonly number[])[] | null;
    readonly pbc: readonly [boolean, boolean, boolean];
  };
  readonly transformations: {
    readonly operationCount: number;
    readonly operationTypeCounts: Readonly<Record<string, number>>;
    readonly detailedHistoryIncluded: false;
  };
  readonly warnings: readonly string[];
}

export interface StructureHandoffPackage {
  readonly filename: string;
  readonly mimeType: "application/zip";
  readonly bytes: Uint8Array;
  readonly manifest: StructureHandoffManifest;
}

function sha256Hex(bytes: Uint8Array): Promise<string> {
  return crypto.subtle.digest("SHA-256", bytes.slice().buffer)
    .then((digest) => [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join(""));
}

function fileBasename(value: string): string {
  const basename = value.replace(/\\/g, "/").split("/").pop() ?? "structure";
  return [...basename].map((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127 ? "-" : character).join("").slice(0, 240) || "structure";
}

function safeDownloadName(value: string): string {
  return [...value].map((character) => /[<>:"/\\|?*]/.test(character) || character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127 ? "-" : character).join("").trim().slice(0, 80) || "structure";
}

function countOperations(operations: readonly StructureOperation[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const operation of operations) counts[operation.type] = (counts[operation.type] ?? 0) + 1;
  return Object.fromEntries(Object.entries(counts).sort(([left], [right]) => left.localeCompare(right)));
}

function compositionOf(structure: StructureData): { element: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const site of structure.sites) counts.set(site.element, (counts.get(site.element) ?? 0) + 1);
  return [...counts.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([element, count]) => ({ element, count }));
}

function crateMetadata(structure: StructureData, createdAt: string, payloadByteLength: number, manifestByteLength: number): string {
  const displayName = structure.name.slice(0, 256) || "Edited structure";
  const graph = [
    {
      "@id": RO_CRATE_FILENAME,
      "@type": "CreativeWork",
      conformsTo: { "@id": `https://w3id.org/ro/crate/${RO_CRATE_VERSION}` },
      about: { "@id": "./" },
    },
    {
      "@id": "./",
      "@type": "Dataset",
      name: displayName,
      description: "User-exported edited atomistic structure and handoff provenance. The original source file and full edit history are not included.",
      dateCreated: createdAt,
      hasPart: [{ "@id": PAYLOAD_FILENAME }, { "@id": HANDOFF_MANIFEST_FILENAME }],
      mentions: { "@id": "#structure-export-action" },
    },
    {
      "@id": PAYLOAD_FILENAME,
      "@type": "File",
      name: "Edited atomistic structure",
      description: "Cartesian coordinates in Å; cell vectors and periodic boundary flags are present in Extended XYZ when declared.",
      encodingFormat: "text/plain",
      contentSize: String(payloadByteLength),
    },
    {
      "@id": HANDOFF_MANIFEST_FILENAME,
      "@type": "File",
      name: "Materials handoff manifest",
      description: `Version ${HANDOFF_SCHEMA_VERSION} application manifest with payload and source integrity metadata.`,
      encodingFormat: "application/json",
      contentSize: String(manifestByteLength),
    },
    {
      "@id": "#averyn-lattice-software",
      "@type": "SoftwareApplication",
      name: "Averyn Lattice",
      softwareVersion: PRODUCER_VERSION,
    },
    {
      "@id": "#structure-export-action",
      "@type": "CreateAction",
      name: "Export edited structure handoff",
      endTime: createdAt,
      instrument: { "@id": "#averyn-lattice-software" },
      result: { "@id": PAYLOAD_FILENAME },
    },
  ];
  return JSON.stringify({ "@context": `https://w3id.org/ro/crate/${RO_CRATE_VERSION}/context`, "@graph": graph }, null, 2);
}

export async function createStructureHandoff(structure: StructureData, now = new Date()): Promise<StructureHandoffPackage> {
  const output = writeEditedStructure(structure);
  const payloadBytes = strToU8(output.content);
  const sourceBytes = structure.sourceBytesBase64 === undefined
    ? new TextEncoder().encode(structure.sourceText)
    : base64ToBytes(structure.sourceBytesBase64);
  const createdAt = now.toISOString();
  const [payloadSha256, sourceSha256] = await Promise.all([sha256Hex(payloadBytes), sha256Hex(sourceBytes)]);
  const operations = structure.operations ?? [];
  const manifest: StructureHandoffManifest = {
    format: HANDOFF_FORMAT,
    schemaVersion: HANDOFF_SCHEMA_VERSION,
    createdAt,
    producer: { name: "Averyn Lattice", version: PRODUCER_VERSION },
    source: {
      filename: fileBasename(structure.filename),
      byteLength: sourceBytes.byteLength,
      sha256: sourceSha256,
      hashBasis: structure.sourceBytesBase64 === undefined ? "source-text-utf8" : "retained-source-bytes",
      includedInPackage: false,
    },
    payload: {
      filename: PAYLOAD_FILENAME,
      format: output.format,
      byteLength: payloadBytes.byteLength,
      sha256: payloadSha256,
      atomCount: structure.sites.length,
      composition: compositionOf(structure),
      coordinateConvention: "cartesian",
      coordinateUnit: "angstrom",
      cellVectorsAngstrom: structure.cell?.vectors ?? null,
      pbc: structure.pbc,
    },
    transformations: {
      operationCount: operations.length,
      operationTypeCounts: countOperations(operations),
      detailedHistoryIncluded: false,
    },
    warnings: [...new Set([...structure.warnings, ...output.losses, "The original source file is not included; its hash is producer-reported and cannot be verified from this package.", "Edit history is summarized by operation kind and count only."])],
  };
  const manifestText = JSON.stringify(manifest, null, 2);
  const metadataText = crateMetadata(structure, createdAt, payloadBytes.byteLength, new TextEncoder().encode(manifestText).byteLength);
  const bytes = zipSync({
    [RO_CRATE_FILENAME]: strToU8(metadataText),
    [PAYLOAD_FILENAME]: payloadBytes,
    [HANDOFF_MANIFEST_FILENAME]: strToU8(manifestText),
  }, { level: 6 });
  if (bytes.byteLength > MAX_HANDOFF_ARCHIVE_BYTES) {
    throw new StructureInputError("Structure handoff package exceeds the 8 MiB safety limit.");
  }
  return {
    filename: `${safeDownloadName(structure.name)}.handoff.rocrate.zip`,
    mimeType: "application/zip",
    bytes,
    manifest,
  };
}

function failHandoff(message: string): never {
  throw new StructureInputError(`Invalid structure handoff package: ${message}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  return actual.length === wanted.length && actual.every((key, index) => key === wanted[index]);
}

function decodeJson(bytes: Uint8Array, label: string): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  } catch {
    return failHandoff(`${label} is not valid UTF-8 JSON.`);
  }
}

function concatChunks(chunks: readonly Uint8Array[], byteLength: number): Uint8Array {
  const result = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

function extractHandoffEntries(archive: Uint8Array): Map<string, Uint8Array> {
  if (archive.byteLength < 22 || archive.byteLength > MAX_HANDOFF_ARCHIVE_BYTES) {
    return failHandoff("ZIP size is outside the supported 22-byte to 8 MiB range.");
  }
  const expectedNames = new Set([RO_CRATE_FILENAME, PAYLOAD_FILENAME, HANDOFF_MANIFEST_FILENAME]);
  const seen = new Set<string>();
  const entries = new Map<string, Uint8Array>();
  let declaredTotal = 0;
  let actualTotal = 0;
  let failure: Error | undefined;
  const unzipper = new Unzip((file) => {
    if (failure) return;
    try {
      if (!expectedNames.has(file.name) || file.name.includes("/") || file.name.includes("\\")) {
        return failHandoff("ZIP must contain only the three expected root files.");
      }
      if (seen.has(file.name) || seen.size >= expectedNames.size) return failHandoff("ZIP contains duplicate or extra entries.");
      if (file.compression !== 0 && file.compression !== 8) return failHandoff("ZIP uses an unsupported compression method.");
      const perFileLimit = file.name === PAYLOAD_FILENAME ? MAX_HANDOFF_PAYLOAD_BYTES : MAX_HANDOFF_METADATA_BYTES;
      if (!Number.isSafeInteger(file.originalSize) || file.originalSize! < 0 || file.originalSize! > perFileLimit) {
        return failHandoff(`ZIP entry ${file.name} exceeds its expanded-size limit.`);
      }
      if (!Number.isSafeInteger(file.size) || file.size! < 0 || file.size! > archive.byteLength) {
        return failHandoff(`ZIP entry ${file.name} has invalid compressed-size metadata.`);
      }
      declaredTotal += file.originalSize!;
      if (declaredTotal > MAX_HANDOFF_PAYLOAD_BYTES + MAX_HANDOFF_METADATA_BYTES * 2) {
        return failHandoff("ZIP expands beyond the package-wide size limit.");
      }
      seen.add(file.name);
      let fileByteLength = 0;
      const chunks: Uint8Array[] = [];
      file.ondata = (error, chunk, final) => {
        if (failure) return;
        if (error) {
          failure = new StructureInputError(`Invalid structure handoff package: could not decompress ${file.name}.`);
          file.terminate();
          return;
        }
        fileByteLength += chunk.byteLength;
        actualTotal += chunk.byteLength;
        if (fileByteLength > perFileLimit || actualTotal > MAX_HANDOFF_PAYLOAD_BYTES + MAX_HANDOFF_METADATA_BYTES * 2) {
          failure = new StructureInputError(`Invalid structure handoff package: expanded data exceeds the size limit at ${file.name}.`);
          file.terminate();
          return;
        }
        if (chunk.byteLength) chunks.push(chunk.slice());
        if (final) entries.set(file.name, concatChunks(chunks, fileByteLength));
      };
      file.start();
    } catch (caught) {
      failure = caught instanceof Error ? caught : new StructureInputError("Invalid structure handoff package.");
    }
  });
  unzipper.register(UnzipPassThrough);
  unzipper.register(UnzipInflate);
  try {
    unzipper.push(archive, true);
  } catch (caught) {
    failure ??= caught instanceof Error ? caught : new StructureInputError("Invalid ZIP archive.");
  }
  if (failure) return failHandoff(failure.message.replace(/^Invalid structure handoff package: /, ""));
  if (seen.size !== expectedNames.size || entries.size !== expectedNames.size) {
    return failHandoff("ZIP is incomplete or does not contain the expected handoff files.");
  }
  return entries;
}

function validateManifest(value: unknown): StructureHandoffManifest {
  if (!isRecord(value) || !hasExactKeys(value, ["format", "schemaVersion", "createdAt", "producer", "source", "payload", "transformations", "warnings"])) {
    return failHandoff("application manifest does not match the v1 schema.");
  }
  if (value.format !== HANDOFF_FORMAT || value.schemaVersion !== HANDOFF_SCHEMA_VERSION || typeof value.createdAt !== "string" || !Number.isFinite(Date.parse(value.createdAt))) {
    return failHandoff("application manifest format, version, or creation time is invalid.");
  }
  const producer = value.producer;
  const source = value.source;
  const payload = value.payload;
  const transformations = value.transformations;
  if (!isRecord(producer) || !hasExactKeys(producer, ["name", "version"]) || producer.name !== "Averyn Lattice" || typeof producer.version !== "string" || producer.version.length < 1 || producer.version.length > 64) {
    return failHandoff("producer metadata is invalid.");
  }
  if (!isRecord(source) || !hasExactKeys(source, ["filename", "byteLength", "sha256", "hashBasis", "includedInPackage"]) ||
    typeof source.filename !== "string" || source.filename.length < 1 || source.filename.length > 240 ||
    !Number.isSafeInteger(source.byteLength) || (source.byteLength as number) < 0 || (source.byteLength as number) > MAX_HANDOFF_ARCHIVE_BYTES ||
    typeof source.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(source.sha256) ||
    (source.hashBasis !== "retained-source-bytes" && source.hashBasis !== "source-text-utf8") || source.includedInPackage !== false) {
    return failHandoff("source metadata is invalid.");
  }
  if (!isRecord(payload) || !hasExactKeys(payload, ["filename", "format", "byteLength", "sha256", "atomCount", "composition", "coordinateConvention", "coordinateUnit", "cellVectorsAngstrom", "pbc"]) ||
    payload.filename !== PAYLOAD_FILENAME || (payload.format !== "xyz" && payload.format !== "extxyz") ||
    !Number.isSafeInteger(payload.byteLength) || (payload.byteLength as number) < 1 || (payload.byteLength as number) > MAX_HANDOFF_PAYLOAD_BYTES ||
    typeof payload.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(payload.sha256) ||
    !Number.isSafeInteger(payload.atomCount) || (payload.atomCount as number) < 1 || (payload.atomCount as number) > 5_000 ||
    payload.coordinateConvention !== "cartesian" || payload.coordinateUnit !== "angstrom" ||
    !Array.isArray(payload.composition) || payload.composition.length < 1 || payload.composition.length > 118 ||
    !Array.isArray(payload.pbc) || payload.pbc.length !== 3 || payload.pbc.some((flag) => typeof flag !== "boolean")) {
    return failHandoff("payload metadata is invalid.");
  }
  const composition = payload.composition;
  const seenElements = new Set<string>();
  let compositionTotal = 0;
  for (const item of composition) {
    if (!isRecord(item) || !hasExactKeys(item, ["element", "count"]) || typeof item.element !== "string" || !/^[A-Z][a-z]?$/.test(item.element) ||
      seenElements.has(item.element) || !Number.isSafeInteger(item.count) || (item.count as number) < 1 || (item.count as number) > 5_000) {
      return failHandoff("payload composition is invalid.");
    }
    seenElements.add(item.element);
    compositionTotal += item.count as number;
  }
  if (compositionTotal !== payload.atomCount) return failHandoff("composition counts do not match the atom count.");
  const cell = payload.cellVectorsAngstrom;
  if (cell !== null && (!Array.isArray(cell) || cell.length !== 3 || cell.some((vector) => !Array.isArray(vector) || vector.length !== 3 || vector.some((coordinate) => typeof coordinate !== "number" || !Number.isFinite(coordinate))))) {
    return failHandoff("cell vectors are invalid.");
  }
  if ((payload.format === "extxyz") !== (cell !== null) || (cell === null && payload.pbc.some(Boolean))) {
    return failHandoff("payload format, cell, and periodic flags are inconsistent.");
  }
  if (!isRecord(transformations) || !hasExactKeys(transformations, ["operationCount", "operationTypeCounts", "detailedHistoryIncluded"]) ||
    !Number.isSafeInteger(transformations.operationCount) || (transformations.operationCount as number) < 0 || transformations.detailedHistoryIncluded !== false ||
    !isRecord(transformations.operationTypeCounts) || Object.keys(transformations.operationTypeCounts).length > 64 ||
    Object.values(transformations.operationTypeCounts).some((count) => !Number.isSafeInteger(count) || (count as number) < 1) ||
    Object.values(transformations.operationTypeCounts).reduce<number>((total, count) => total + (count as number), 0) !== transformations.operationCount) {
    return failHandoff("transformation summary is invalid.");
  }
  if (!Array.isArray(value.warnings) || value.warnings.some((warning) => typeof warning !== "string" || warning.length > 2_000)) {
    return failHandoff("warning list is invalid.");
  }
  return value as unknown as StructureHandoffManifest;
}

function validateCrate(value: unknown): void {
  if (!isRecord(value) || value["@context"] !== `https://w3id.org/ro/crate/${RO_CRATE_VERSION}/context` || !Array.isArray(value["@graph"])) {
    return failHandoff("RO-Crate metadata must use the supported 1.3 context and graph.");
  }
  const graph = value["@graph"].filter(isRecord);
  const root = graph.find((entity) => entity["@id"] === "./" && entity["@type"] === "Dataset");
  const parts = root?.hasPart;
  if (!Array.isArray(parts) || parts.length !== 2 || !parts.every((part) => isRecord(part) && typeof part["@id"] === "string") ||
    !parts.some((part) => isRecord(part) && part["@id"] === PAYLOAD_FILENAME) ||
    !parts.some((part) => isRecord(part) && part["@id"] === HANDOFF_MANIFEST_FILENAME)) {
    return failHandoff("RO-Crate root dataset does not reference the expected payload and manifest.");
  }
}

export async function importStructureHandoff(archive: Uint8Array): Promise<StructureData> {
  const entries = extractHandoffEntries(archive);
  const manifest = validateManifest(decodeJson(entries.get(HANDOFF_MANIFEST_FILENAME)!, HANDOFF_MANIFEST_FILENAME));
  validateCrate(decodeJson(entries.get(RO_CRATE_FILENAME)!, RO_CRATE_FILENAME));
  const payloadBytes = entries.get(PAYLOAD_FILENAME)!;
  if (payloadBytes.byteLength !== manifest.payload.byteLength || await sha256Hex(payloadBytes) !== manifest.payload.sha256) {
    return failHandoff("ExtXYZ payload length or SHA-256 does not match the application manifest.");
  }
  let payloadText: string;
  try {
    payloadText = new TextDecoder("utf-8", { fatal: true }).decode(payloadBytes);
  } catch {
    return failHandoff("ExtXYZ payload is not valid UTF-8.");
  }
  const parsed = parseXyz(payloadText, PAYLOAD_FILENAME);
  if (parsed.sites.length !== manifest.payload.atomCount || JSON.stringify(compositionOf(parsed)) !== JSON.stringify(manifest.payload.composition) ||
    (parsed.cell ? JSON.stringify(parsed.cell.vectors) : null) !== JSON.stringify(manifest.payload.cellVectorsAngstrom) ||
    JSON.stringify(parsed.pbc) !== JSON.stringify(manifest.payload.pbc)) {
    return failHandoff("ExtXYZ structure semantics do not match the application manifest.");
  }
  return {
    ...parsed,
    sourceBytesBase64: bytesToBase64(payloadBytes),
    warnings: [...new Set([...parsed.warnings, ...manifest.warnings, `Imported from an Averyn Lattice handoff; original source file (${manifest.source.filename}) is not included.`])],
    metadata: {
      ...parsed.metadata,
      handoffFormat: manifest.format,
      handoffSchemaVersion: String(manifest.schemaVersion),
      handoffProducerVersion: manifest.producer.version,
      handoffSourceSha256: manifest.source.sha256,
    },
  };
}
