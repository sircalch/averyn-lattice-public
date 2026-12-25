// Frontend side of the persistent material store (Rust: src-tauri/src/scientific_materials.rs). It builds records in the
// versioned schema averyn.material/1, sends them through Tauri commands, and reads back what the backend holds. It never
// supplies a file path. Records are created, listed, loaded and deleted; nothing is overwritten.

import { invoke } from "@tauri-apps/api/core";
import { parseStoreListing, type StoreListing } from "./storeListing";
import { exactIdentityKey, type MaterialRecord } from "./materialModel";
import { sha256Hex, utf8 } from "./studyExport";

export const STORED_MATERIAL_SCHEMA = "averyn.material/1";

export interface StoredMaterial {
  readonly schema: typeof STORED_MATERIAL_SCHEMA;
  readonly id: string;
  readonly formula: string;
  readonly reduced_formula: string;
  readonly atom_count: number;
  readonly composition: ReadonlyArray<{ element: string; count: number; fraction: number }>;
  readonly sites: ReadonlyArray<{ element: string; cartesian: readonly [number, number, number] }>;
  readonly lattice_vectors: ReadonlyArray<readonly [number, number, number]> | null;
  readonly periodicity: readonly [boolean, boolean, boolean];
  readonly units: { length: "angstrom"; volume: "angstrom^3" };
  readonly identity: { exact_key: string; exact_key_sha256: string };
  readonly provenance: { source_filename: string; source_format: string; registered_utc: string };
}

export class MaterialStoreError extends Error {}

/** Identifier allowed by the backend: "mat-" then lowercase letters, digits or hyphens, at most 64 characters. */
export function newMaterialId(now: Date = new Date(), random: () => number = Math.random): string {
  const stamp = now.getTime().toString(36);
  const suffix = Math.floor(random() * 36 ** 4).toString(36).padStart(4, "0");
  return `mat-${stamp}-${suffix}`;
}

/** Builds a record that the backend will accept. Throws when the structure has no identity (nothing to compare). */
export async function toStoredMaterial(args: {
  id: string;
  record: MaterialRecord;
  registeredUtc: string;
}): Promise<StoredMaterial> {
  const key = exactIdentityKey(args.record);
  if (key === null) throw new MaterialStoreError("The structure has no coordinates from which an identity can be computed.");
  const digest = await sha256Hex(utf8(key));
  return {
    schema: STORED_MATERIAL_SCHEMA,
    id: args.id,
    formula: args.record.formula,
    reduced_formula: args.record.reducedFormula,
    atom_count: args.record.atomCount,
    composition: args.record.composition.map((entry) => ({ element: entry.element, count: entry.count, fraction: entry.fraction })),
    sites: args.record.sites.map((site) => ({ element: site.element, cartesian: [site.cartesian[0], site.cartesian[1], site.cartesian[2]] as const })),
    lattice_vectors: args.record.latticeVectors
      ? (args.record.latticeVectors.map((vector) => [vector[0], vector[1], vector[2]] as const) as ReadonlyArray<readonly [number, number, number]>)
      : null,
    periodicity: [args.record.periodicity[0], args.record.periodicity[1], args.record.periodicity[2]],
    units: { length: "angstrom", volume: "angstrom^3" },
    identity: { exact_key: key, exact_key_sha256: digest },
    provenance: {
      source_filename: args.record.source.filename,
      source_format: args.record.source.format,
      registered_utc: args.registeredUtc,
    },
  };
}

function isStoredShape(value: unknown): value is StoredMaterial {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Partial<StoredMaterial>;
  return record.schema === STORED_MATERIAL_SCHEMA && typeof record.id === "string" && typeof record.formula === "string" && Array.isArray(record.sites) && typeof record.identity === "object" && record.identity !== null;
}

/** Interprets a stored record returned by the backend. Anything with an unexpected shape is an error, not a guess. */
export function parseStoredMaterial(raw: unknown): StoredMaterial {
  if (!isStoredShape(raw)) throw new MaterialStoreError("A stored material has an unexpected shape.");
  return raw;
}

/** Valid materials plus the entries the backend rejected, with their categories. A global failure rejects the promise. */
export async function listStoredMaterials(): Promise<StoreListing<StoredMaterial>> {
  const raw = await invoke<unknown>("list_scientific_materials");
  try {
    return parseStoreListing(raw, parseStoredMaterial);
  } catch (error) {
    throw new MaterialStoreError(error instanceof Error ? error.message : "The material list has an unexpected shape.");
  }
}

export async function createStoredMaterial(record: StoredMaterial): Promise<string> {
  const id = await invoke<unknown>("create_scientific_material", { record });
  if (typeof id !== "string" || id !== record.id) throw new MaterialStoreError("The backend did not confirm the material identifier.");
  return id;
}

export async function deleteStoredMaterial(id: string): Promise<boolean> {
  const removed = await invoke<unknown>("delete_scientific_material", { id });
  if (typeof removed !== "boolean") throw new MaterialStoreError("The backend did not confirm the deletion.");
  return removed;
}

/** Rebuilds the comparison record from a stored one, so the existing equivalence functions can run on it. */
export function materialRecordFromStored(stored: StoredMaterial): MaterialRecord {
  const vectors = stored.lattice_vectors;
  const volume = vectors ? Math.abs(determinant3(vectors)) : null;
  return {
    schema: "averyn.material/1",
    name: stored.provenance.source_filename,
    source: { filename: stored.provenance.source_filename, format: stored.provenance.source_format as MaterialRecord["source"]["format"] },
    formula: stored.formula,
    reducedFormula: stored.reduced_formula,
    composition: stored.composition.map((entry) => ({ element: entry.element, count: entry.count, fraction: entry.fraction })),
    atomCount: stored.atom_count,
    volumeAngstrom3: volume,
    volumePerAtomAngstrom3: volume === null ? null : volume / stored.atom_count,
    latticeVectors: vectors ? (vectors.map((vector) => [vector[0], vector[1], vector[2]] as const) as unknown as MaterialRecord["latticeVectors"]) : null,
    periodicity: [stored.periodicity[0], stored.periodicity[1], stored.periodicity[2]],
    sites: stored.sites.map((site) => ({ element: site.element, fractional: null, cartesian: [site.cartesian[0], site.cartesian[1], site.cartesian[2]] as const })),
    warnings: [],
  };
}

function determinant3(vectors: ReadonlyArray<readonly [number, number, number]>): number {
  const [a, b, c] = vectors as unknown as [number[], number[], number[]];
  return a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) - a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!);
}
