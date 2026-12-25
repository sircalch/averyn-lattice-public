// Client side of the partial listing contract (averyn.store-listing/1) returned by the desktop backend for the material, plan and
// performance stores. A listing is either complete, or partial: valid records are shown and every rejected entry is reported
// with its category. A malformed answer is a global error, never an empty list.

export const LISTING_SCHEMA = "averyn.store-listing/1";

export const LISTING_CATEGORIES = [
  "invalid_json",
  "unknown_schema",
  "missing_required_field",
  "structurally_invalid",
  "identifier_mismatch",
  "integrity_mismatch",
  "unreadable_file",
  "unsafe_link",
  "too_large",
  "duplicate_content",
  "unexpected_file_name",
] as const;

export type ListingCategory = (typeof LISTING_CATEGORIES)[number];

export interface RejectedRecord {
  readonly file: string;
  readonly category: ListingCategory;
  readonly reason: string;
}

export interface StoreListing<T> {
  readonly status: "complete" | "partial";
  /** Number of valid records. */
  readonly valid: number;
  readonly rejected: ReadonlyArray<RejectedRecord>;
  readonly records: ReadonlyArray<T>;
}

export class StoreListingError extends Error {}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function parseRejected(raw: unknown): RejectedRecord {
  if (!isRecord(raw) || typeof raw.file !== "string" || typeof raw.reason !== "string") {
    throw new StoreListingError("A rejected entry has an unexpected shape.");
  }
  if (typeof raw.category !== "string" || !(LISTING_CATEGORIES as ReadonlyArray<string>).includes(raw.category)) {
    throw new StoreListingError("A rejected entry has an unknown category.");
  }
  return { file: raw.file, category: raw.category as ListingCategory, reason: raw.reason };
}

/**
 * Validates a listing answer. The counts must agree with the arrays and the status with the rejected entries; otherwise the answer
 * is refused as a whole, so a partial result can never be mistaken for a complete one.
 */
export function parseStoreListing<T>(raw: unknown, parseRecord: (item: unknown) => T): StoreListing<T> {
  if (!isRecord(raw) || raw.schema !== LISTING_SCHEMA) throw new StoreListingError("The store listing has an unexpected shape.");
  if (!Array.isArray(raw.records) || !Array.isArray(raw.rejected)) throw new StoreListingError("The store listing has no record lists.");
  const records = raw.records.map(parseRecord);
  const rejected = raw.rejected.map(parseRejected);
  const counts = isRecord(raw.counts) ? raw.counts : null;
  if (!counts || counts.valid !== records.length || counts.rejected !== rejected.length) {
    throw new StoreListingError("The store listing counts do not match its records.");
  }
  const expected = rejected.length === 0 ? "complete" : "partial";
  if (raw.status !== expected) throw new StoreListingError("The store listing status does not match its rejected entries.");
  return { status: expected, valid: records.length, rejected, records };
}

/** Human texts for each category. The reason returned by the backend is English and fixed; these texts are what the user reads. */
export const CATEGORY_TEXT: Record<ListingCategory, { es: string; en: string }> = {
  invalid_json: { es: "JSON no válido (posiblemente truncado o dañado)", en: "Not valid JSON (possibly truncated or damaged)" },
  unknown_schema: { es: "Esquema que esta versión no reconoce", en: "A schema this version does not recognise" },
  missing_required_field: { es: "Falta un campo obligatorio o tiene otro tipo", en: "A required field is missing or has another type" },
  structurally_invalid: { es: "La estructura no cumple lo que exige el almacén", en: "The structure does not meet what the store requires" },
  identifier_mismatch: { es: "El identificador interno no coincide con el nombre del archivo", en: "The internal identifier does not match the file name" },
  integrity_mismatch: { es: "La información de integridad no coincide con el contenido", en: "The integrity information does not match the content" },
  unreadable_file: { es: "El archivo no se pudo abrir o leer", en: "The file could not be opened or read" },
  unsafe_link: { es: "Enlace o redirección insegura: no se usa", en: "Unsafe link or redirection: not used" },
  too_large: { es: "El archivo supera el límite de tamaño", en: "The file exceeds the size limit" },
  duplicate_content: { es: "El mismo contenido ya figura con otro identificador", en: "The same content is already listed under another identifier" },
  unexpected_file_name: { es: "El nombre del archivo no es un identificador válido", en: "The file name is not a valid identifier" },
};

/** Identifier shown for a rejected entry: already sanitised by the backend, shown as is. */
export function rejectedLabel(entry: RejectedRecord): string {
  return entry.file;
}
