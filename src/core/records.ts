import type { StructureData } from "./structure";

/**
 * Files that hold several structures (SDF molecules, CIF data blocks) are shown one at a time. Without a chosen one, the
 * first that can be read is opened, so that one unsupported entry does not close the whole file.
 */
export function readRecord(count: number, chosen: number | undefined, read: (record: number) => StructureData): StructureData {
  if (chosen !== undefined) return read(chosen);
  let first: unknown;
  for (let record = 0; record < count; record += 1) {
    try { return read(record); } catch (error) { first ??= error; }
  }
  throw first;
}

export const recordMetadata = (record: number, count: number): Record<string, string> => (count > 1 ? { record: String(record + 1), recordCount: String(count) } : {});

export const MAX_LISTED_NAME = 60;
