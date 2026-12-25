// Frontend side of the persistent performance-record store (Rust: src-tauri/src/performance_records.rs). The frontend never
// supplies a path or a hash: the backend chooses the file, reads it, computes its SHA-256 and validates the source schema.
// This module only calls the commands and checks the shape of what comes back.

import { invoke } from "@tauri-apps/api/core";
import { parseStoreListing, type StoreListing } from "./storeListing";
import { PERFORMANCE_RECORD_SCHEMA, type PerformanceRecord } from "./performanceRecords";

export const PERFORMANCE_IMPORT_SCHEMA = "averyn.performance-import/1";

export class PerformanceStoreError extends Error {}

export interface PerformanceImportSummary {
  readonly id: string;
  readonly file_name: string;
  readonly file_sha256: string;
  readonly source_schema: string;
  readonly records: number;
  readonly refused: number;
}

export interface StoredPerformanceImport {
  readonly id: string;
  readonly schema: typeof PERFORMANCE_IMPORT_SCHEMA;
  readonly source: { readonly file_name: string; readonly file_sha256: string; readonly bytes: number; readonly source_schema: string; readonly adapter: string; readonly imported_unix_seconds: number };
  readonly verification: { readonly sha256_computed_by: "backend"; readonly bytes_read: number };
  readonly records: readonly PerformanceRecord[];
  readonly refused: ReadonlyArray<{ readonly location: string; readonly reason: string }>;
  readonly notice: string;
}

export type ImportOutcome =
  | { readonly status: "imported"; readonly id: string; readonly records: number }
  | { readonly status: "already_imported"; readonly id: string }
  | { readonly status: "cancelled" };

function isSummary(value: unknown): value is PerformanceImportSummary {
  if (typeof value !== "object" || value === null) return false;
  const item = value as Partial<PerformanceImportSummary>;
  return typeof item.id === "string" && item.id.startsWith("perf-src-") && typeof item.file_sha256 === "string" && typeof item.records === "number";
}

export async function importPerformanceSource(): Promise<ImportOutcome> {
  const raw = await invoke<unknown>("performance_import");
  if (typeof raw !== "object" || raw === null || !("status" in raw)) throw new PerformanceStoreError("The import result has an unexpected shape.");
  const status = (raw as { status: unknown }).status;
  if (status === "cancelled") return { status: "cancelled" };
  const id = (raw as { id?: unknown }).id;
  if (typeof id !== "string") throw new PerformanceStoreError("The import result has no identifier.");
  if (status === "imported") return { status: "imported", id, records: Number((raw as { records?: unknown }).records ?? 0) };
  if (status === "already_imported") return { status: "already_imported", id };
  throw new PerformanceStoreError("The import result has an unknown status.");
}

/** Valid imports (as summaries) plus the entries the backend rejected. A global failure rejects the promise. */
export async function listPerformanceImports(): Promise<StoreListing<PerformanceImportSummary>> {
  const raw = await invoke<unknown>("performance_list");
  try {
    return parseStoreListing(raw, (item) => {
      if (!isSummary(item)) throw new PerformanceStoreError("A stored import has an unexpected shape.");
      return item;
    });
  } catch (error) {
    throw new PerformanceStoreError(error instanceof Error ? error.message : "The import list has an unexpected shape.");
  }
}

export async function loadPerformanceImport(id: string): Promise<StoredPerformanceImport> {
  const raw = await invoke<unknown>("performance_load", { id });
  if (typeof raw !== "object" || raw === null || (raw as { schema?: unknown }).schema !== PERFORMANCE_IMPORT_SCHEMA) {
    throw new PerformanceStoreError("The stored import has an unexpected schema.");
  }
  const document = raw as StoredPerformanceImport;
  const records = Array.isArray(document.records) ? document.records : [];
  if (records.some((record) => record.schema !== PERFORMANCE_RECORD_SCHEMA)) throw new PerformanceStoreError("A stored record has an unexpected schema.");
  return document;
}

export async function discardPerformanceImport(id: string): Promise<boolean> {
  const removed = await invoke<unknown>("performance_discard", { id });
  if (typeof removed !== "boolean") throw new PerformanceStoreError("The backend did not confirm the discard.");
  return removed;
}
