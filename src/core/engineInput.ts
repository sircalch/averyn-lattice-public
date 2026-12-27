import { isPartialSite } from "./occupancy";
import { base64ToBytes } from "./sourceIntegrity";
import { StructureInputError, type Cell, type StructureData, type Vec3 } from "./structure";

export const MAX_ENGINE_ATOMS = 256;

export type EngineStructureInput = {
  name: string;
  filename: string;
  format: StructureData["format"];
  source: {
    filename: string;
    byte_length: number;
    sha256: string;
    hash_basis: "retained-source-bytes" | "source-text-utf8";
  };
  sites: Array<{
    id: string;
    element: string;
    position: Vec3;
  }>;
  cell: {
    vectors: [Vec3, Vec3, Vec3];
    volume: number;
  };
  pbc: [true, true, true];
};

function sha256Hex(bytes: Uint8Array): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new StructureInputError("This runtime cannot calculate a source hash.");
  return globalThis.crypto.subtle.digest("SHA-256", bytes.slice().buffer)
    .then((digest) => [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join(""));
}

function sourceBytes(structure: StructureData): { bytes: Uint8Array; hashBasis: "retained-source-bytes" | "source-text-utf8" } {
  if (structure.sourceBytesBase64 !== undefined) {
    return { bytes: base64ToBytes(structure.sourceBytesBase64), hashBasis: "retained-source-bytes" };
  }
  return { bytes: new TextEncoder().encode(structure.sourceText), hashBasis: "source-text-utf8" };
}

function finiteVector(value: readonly number[], label: string): Vec3 {
  if (value.length !== 3 || value.some((entry) => !Number.isFinite(entry))) {
    throw new StructureInputError(`${label} must contain three finite numbers.`);
  }
  return [value[0]!, value[1]!, value[2]!];
}

function reconstructedCell(input: EngineStructureInput["cell"]): Cell {
  if (!Array.isArray(input.vectors) || input.vectors.length !== 3) {
    throw new StructureInputError("The saved engine cell must contain three lattice vectors.");
  }
  const vectors = input.vectors.map((vector, index) => finiteVector(vector, `Saved cell vector ${index + 1}`)) as [Vec3, Vec3, Vec3];
  const lengths = vectors.map((vector) => Math.hypot(...vector)) as unknown as Vec3;
  if (lengths.some((length) => !Number.isFinite(length) || length <= 0)) {
    throw new StructureInputError("The saved engine cell has an invalid lattice vector.");
  }
  const dot = (left: Vec3, right: Vec3) => left.reduce((sum, value, axis) => sum + value * right[axis]!, 0);
  const angle = (left: Vec3, right: Vec3) => Math.acos(Math.max(-1, Math.min(1, dot(left, right) / (Math.hypot(...left) * Math.hypot(...right))))) * 180 / Math.PI;
  const angles: Vec3 = [angle(vectors[1], vectors[2]), angle(vectors[0], vectors[2]), angle(vectors[0], vectors[1])];
  const [a, b, c] = vectors;
  const determinant = a[0] * (b[1] * c[2] - b[2] * c[1])
    - a[1] * (b[0] * c[2] - b[2] * c[0])
    + a[2] * (b[0] * c[1] - b[1] * c[0]);
  const volume = Math.abs(determinant);
  if (!Number.isFinite(input.volume) || input.volume <= 1e-10 || !Number.isFinite(volume) ||
    Math.abs(volume - input.volume) > Math.max(1e-6, input.volume * 1e-6)) {
    throw new StructureInputError("The saved engine cell volume does not match its lattice vectors.");
  }
  return { vectors, lengths, angles, volume: input.volume };
}

/** Rebuild the engine-registered geometry when a saved run is reopened without its Builder workspace. */
export function structureFromEngineInput(input: EngineStructureInput): StructureData {
  if (!input || typeof input.name !== "string" || input.name.length < 1 || input.name.length > 200 ||
    typeof input.filename !== "string" || input.filename.length < 1 || input.filename.length > 200 || !input.cell ||
    !["cif", "xyz", "extxyz", "poscar", "pdb", "mol", "sdf"].includes(input.format)) {
    throw new StructureInputError("The saved engine structure metadata is invalid.");
  }
  if (!input.source || typeof input.source.filename !== "string" || input.source.filename !== input.filename ||
    !Number.isInteger(input.source.byte_length) || input.source.byte_length < 1 || input.source.byte_length > 4 * 1024 * 1024 ||
    !/^[a-f0-9]{64}$/i.test(input.source.sha256) ||
    (input.source.hash_basis !== "retained-source-bytes" && input.source.hash_basis !== "source-text-utf8")) {
    throw new StructureInputError("The saved engine source provenance is invalid.");
  }
  if (!Array.isArray(input.sites) || input.sites.length < 1 || input.sites.length > MAX_ENGINE_ATOMS ||
    input.sites.some((site) => !site || typeof site.id !== "string" || !site.id || site.id.length > 128 ||
      site.element !== "Cu" || !Array.isArray(site.position) || site.position.length !== 3 ||
      site.position.some((value) => typeof value !== "number" || !Number.isFinite(value)))) {
    throw new StructureInputError("The saved engine sites are outside the supported Cu pilot contract.");
  }
  if (new Set(input.sites.map((site) => site.id)).size !== input.sites.length) {
    throw new StructureInputError("The saved engine sites contain duplicate identifiers.");
  }
  if (!Array.isArray(input.pbc) || input.pbc.length !== 3 || input.pbc.some((flag) => flag !== true)) {
    throw new StructureInputError("The saved engine structure must be periodic on all three axes.");
  }
  const sites = input.sites.map((site) => ({
    id: site.id,
    label: site.id,
    element: site.element,
    position: finiteVector(site.position, `Saved site ${site.id} position`),
  }));
  return {
    name: input.name,
    filename: input.filename,
    format: input.format,
    sourceText: "",
    sites,
    cell: reconstructedCell(input.cell),
    pbc: [true, true, true],
    warnings: [],
    metadata: {},
  };
}

/** Build the bounded, data-only request accepted by the experimental Cu/EMT host. */
export async function createEmtStructureInput(structure: StructureData, options: { anyElement?: boolean } = {}): Promise<EngineStructureInput> {
  if (structure.sites.length < 1 || structure.sites.length > MAX_ENGINE_ATOMS) {
    throw new StructureInputError(`The EMT pilot accepts between 1 and ${MAX_ENGINE_ATOMS} sites.`);
  }
  if (!structure.cell || !structure.pbc.every(Boolean)) {
    throw new StructureInputError("The EMT pilot requires a fully periodic three-dimensional cell.");
  }
  if (structure.sites.some(isPartialSite)) {
    throw new StructureInputError("The current EMT pilot does not accept partial or mixed occupancies: choose one species and full sites first.");
  }
  if (structure.sites.some((site) => site.isotopeMassNumber !== undefined)) {
    throw new StructureInputError("The current EMT pilot does not accept explicit isotope mass numbers because the engine request does not preserve them.");
  }
  // Static and relaxation pilots stay Cu-only. The EOS workflow passes anyElement and
  // lets the host's scientific preflight decide which single metals are accepted.
  if (!options.anyElement && structure.sites.some((site) => site.element !== "Cu")) {
    throw new StructureInputError("The current EMT pilot is restricted to elemental Cu structures.");
  }
  const vectors = structure.cell.vectors.map((vector, index) => finiteVector(vector, `Cell vector ${index + 1}`)) as [Vec3, Vec3, Vec3];
  const determinant = vectors[0][0] * (vectors[1][1] * vectors[2][2] - vectors[1][2] * vectors[2][1])
    - vectors[0][1] * (vectors[1][0] * vectors[2][2] - vectors[1][2] * vectors[2][0])
    + vectors[0][2] * (vectors[1][0] * vectors[2][1] - vectors[1][1] * vectors[2][0]);
  if (!Number.isFinite(determinant) || Math.abs(determinant) <= 1e-10 || Math.abs(Math.abs(determinant) - structure.cell.volume) > Math.max(1e-6, structure.cell.volume * 1e-6)) {
    throw new StructureInputError("The registered cell is singular or internally inconsistent.");
  }
  const sites = structure.sites.map((site, index) => ({
    id: typeof site.id === "string" && site.id.length > 0 && site.id.length <= 128 ? site.id : `site-${index + 1}`,
    element: site.element,
    position: finiteVector(site.position, `Site ${index + 1} position`),
  }));
  const { bytes, hashBasis } = sourceBytes(structure);
  return {
    name: structure.name.slice(0, 200),
    filename: structure.filename.slice(0, 200),
    format: structure.format,
    source: {
      filename: structure.filename.slice(0, 200),
      byte_length: bytes.byteLength,
      sha256: await sha256Hex(bytes),
      hash_basis: hashBasis,
    },
    sites,
    cell: { vectors, volume: structure.cell.volume },
    pbc: [true, true, true],
  };
}
