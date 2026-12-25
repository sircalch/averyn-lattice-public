import { serializeProject } from "./project";
import type { StructureData } from "./structure";

export const DRAFT_SCHEMA = "averyn-lattice-autosave/1" as const;
const DATABASE_NAME = "averyn-lattice-local";
const DATABASE_VERSION = 1;
const STORE_NAME = "drafts";
const DRAFT_KEY = "current";
const MAX_DRAFT_BYTES = 12 * 1024 * 1024;

export interface DraftRecord {
  readonly schema: typeof DRAFT_SCHEMA;
  readonly savedAt: string;
  readonly filename: string;
  readonly projectText: string;
}

export function isDraftStorageAvailable(): boolean {
  return typeof indexedDB !== "undefined";
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed."));
  });
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) request.result.createObjectStore(STORE_NAME);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not open local draft storage."));
  });
}

function validateStoredDraft(value: unknown): DraftRecord | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (record.schema !== DRAFT_SCHEMA || typeof record.savedAt !== "string" || !Number.isFinite(Date.parse(record.savedAt))
    || typeof record.filename !== "string" || record.filename.length < 1 || record.filename.length > 512
    || typeof record.projectText !== "string") return undefined;
  if (new TextEncoder().encode(record.projectText).byteLength > MAX_DRAFT_BYTES) return undefined;
  return {
    schema: DRAFT_SCHEMA,
    savedAt: record.savedAt,
    filename: record.filename,
    projectText: record.projectText,
  };
}

export async function loadDraft(): Promise<DraftRecord | undefined> {
  if (!isDraftStorageAvailable()) return undefined;
  const database = await openDatabase();
  try {
    const transaction = database.transaction(STORE_NAME, "readonly");
    const stored = validateStoredDraft(await requestResult(transaction.objectStore(STORE_NAME).get(DRAFT_KEY)));
    return stored;
  } finally {
    database.close();
  }
}

export async function saveDraft(structure: StructureData): Promise<void> {
  if (!isDraftStorageAvailable()) return;
  const projectText = serializeProject(structure);
  const record: DraftRecord = {
    schema: DRAFT_SCHEMA,
    savedAt: new Date().toISOString(),
    filename: structure.filename,
    projectText,
  };
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, "readwrite");
      transaction.objectStore(STORE_NAME).put(record, DRAFT_KEY);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error("Could not save the local draft."));
      transaction.onabort = () => reject(transaction.error ?? new Error("Local draft save was aborted."));
    });
  } finally {
    database.close();
  }
}

export async function clearDraft(): Promise<void> {
  if (!isDraftStorageAvailable()) return;
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, "readwrite");
      transaction.objectStore(STORE_NAME).delete(DRAFT_KEY);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error("Could not clear the local draft."));
      transaction.onabort = () => reject(transaction.error ?? new Error("Local draft removal was aborted."));
    });
  } finally {
    database.close();
  }
}
