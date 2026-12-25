import { invoke } from "@tauri-apps/api/core";

// Desktop export of scientific results. Every exported file's SHA-256 is computed over the bytes that are written; the Rust
// side reads each file back and reports the hash of what is on disk, and this module refuses the package if any hash differs.
// Integrity here is cryptographic: it shows the bytes are the ones exported. It does not show the science is right.

export const EXPORT_MANIFEST_SCHEMA = "averyn.export-manifest/1";
export const EXPORT_GENERATOR = "averyn-desktop-export/1";

export type ExportFile = {
  name: string;
  data: Uint8Array;
  /** MIME type and the schema the content follows, when it has one. */
  type: string;
  schema?: string | null;
};

export type ExportManifestEntry = {
  name: string;
  type: string;
  schema: string | null;
  bytes: number;
  sha256: string;
};

/** Base64 of a byte array, built in chunks so a large file never overflows the call stack. */
export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** SHA-256 of the bytes, as lowercase hex. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes.slice().buffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Text as UTF-8 bytes. The exported text is exactly the string given; nothing is re-encoded later. */
export function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  // Twelve significant digits, without trailing zeros: 6 stays "6", and 4.0123456789e-6 keeps every digit it carries.
  if (typeof value === "number") return Number.isFinite(value) ? String(Number(value.toPrecision(12))) : "";
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** CSV with a fixed header order. Numbers keep twelve significant digits so small differences are not lost. */
export function csvOf(columns: string[], rows: Array<Record<string, unknown>>): string {
  const header = columns.join(",");
  const body = rows.map((row) => columns.map((column) => csvCell(row[column])).join(","));
  return [header, ...body].join("\n") + "\n";
}

/** The manifest that travels with a package: every file's type, size and SHA-256, and the scientific context. */
export function buildManifest(args: {
  studyId: string;
  title: string;
  exportedUtc: string;
  files: ExportManifestEntry[];
  parameters: Record<string, string | number | boolean | null>;
  units: Record<string, string>;
  provenance: Array<Record<string, unknown>>;
  validation: Record<string, string>;
}): string {
  const manifest = {
    schema: EXPORT_MANIFEST_SCHEMA,
    generator: EXPORT_GENERATOR,
    study: args.studyId,
    title: args.title,
    exported_utc: args.exportedUtc,
    files: args.files,
    parameters: args.parameters,
    units: args.units,
    provenance: args.provenance,
    validation_state: args.validation,
    integrity_notice:
      "SHA-256 values cover the exported bytes. They show that the files are the ones exported. They do not establish that the science is correct.",
  };
  return JSON.stringify(manifest, null, 2) + "\n";
}

/**
 * Writes a package into a folder the user chooses in the system dialog. The manifest is added as manifest.json and hashed like
 * every other file. Returns the per-file hashes read back from disk; throws when any of them differs from the computed hash.
 */
export async function exportPackage(files: ExportFile[]): Promise<{ status: "saved" | "cancelled"; files: ExportManifestEntry[] }> {
  const computed: ExportManifestEntry[] = [];
  for (const file of files) {
    computed.push({ name: file.name, type: file.type, schema: file.schema ?? null, bytes: file.data.length, sha256: await sha256Hex(file.data) });
  }
  const payload = files.map((file) => ({ name: file.name, content_base64: toBase64(file.data) }));
  const raw = await invoke<unknown>("gpaw_save_package", { files: payload });
  if (typeof raw !== "object" || raw === null || !("status" in raw)) throw new Error("export result has an unexpected shape");
  const status = (raw as { status: unknown }).status;
  if (status === "cancelled") return { status: "cancelled", files: [] };
  if (status !== "saved") throw new Error("export result has an unknown status");
  const reported = (raw as unknown as { files: Array<{ name: string; bytes: number; sha256: string }> }).files;
  if (!Array.isArray(reported)) throw new Error("export result has no list of files");
  for (const entry of computed) {
    const back = reported.find((item) => item.name === entry.name);
    if (!back || back.sha256 !== entry.sha256 || back.bytes !== entry.bytes) {
      throw new Error(`export verification failed for '${entry.name}': the file on disk differs from the bytes exported`);
    }
  }
  return { status: "saved", files: computed };
}
