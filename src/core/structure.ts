export type Vec3 = readonly [number, number, number];
export type Mat3 = readonly [Vec3, Vec3, Vec3];

export interface Cell {
  readonly vectors: readonly [Vec3, Vec3, Vec3];
  readonly lengths: Vec3;
  readonly angles: Vec3;
  readonly volume: number;
}

/** Source-level biomolecular identity kept separate from a display label. */
export interface AtomResidueIdentity {
  readonly recordType?: "ATOM" | "HETATM";
  readonly authAtomId?: string;
  readonly labelAtomId?: string;
  readonly authCompId?: string;
  readonly labelCompId?: string;
  readonly authAsymId?: string;
  readonly labelAsymId?: string;
  readonly authSeqId?: string;
  readonly labelSeqId?: string;
  readonly insertionCode?: string;
  readonly alternateLocation?: string;
  readonly modelNumber?: string;
  readonly entityId?: string;
}

export interface AtomicSite {
  readonly id: string;
  readonly label: string;
  readonly element: string;
  readonly fractional?: Vec3;
  readonly position: Vec3;
  readonly occupancy?: number;
  readonly formalCharge?: number;
  /** Explicit integer isotope mass number from a supported source format. */
  readonly isotopeMassNumber?: number;
  /** CTfile V2000 HCOUNT search constraint, H0–H4; not an atom count. */
  readonly hydrogenCountQuery?: 0 | 1 | 2 | 3 | 4;
  readonly residue?: AtomResidueIdentity;
}

/** A residue declared by the mmCIF polymer sequence, whether or not it has atoms. */
export interface PolymerResidueIdentity {
  readonly labelAsymId: string;
  readonly labelSeqId: string;
  readonly componentId: string;
  /** Present when the declaration came from a fixed-column PDB SEQRES record. */
  readonly source?: "pdb-seqres";
  readonly entityId?: string;
  readonly authAsymId?: string;
  readonly authSeqId?: string;
  readonly insertionCode?: string;
}

/** An explicitly declared, untyped connection between two atom sites. */
export interface AtomConnection {
  readonly atomA: string;
  readonly atomB: string;
  /** Explicit CTfile bond type; absent means connectivity only (e.g. PDB CONECT). */
  readonly bondOrder?: 1 | 2 | 3 | 4;
}

/** Ordered molecule-level data items from the supported SDF header subset. */
export interface SdfDataProperty {
  readonly name: string;
  readonly value: string;
}

export type StructureOperation =
  | { readonly type: "set-cartesian-position"; readonly siteId: string; readonly fromAngstrom: Vec3; readonly toAngstrom: Vec3 }
  | { readonly type: "set-fractional-position"; readonly siteId: string; readonly fromFractional: Vec3; readonly toFractional: Vec3 }
  | { readonly type: "add-site"; readonly site: AtomicSite; readonly index: number }
  | { readonly type: "add-explicit-hydrogens"; readonly addedSites: readonly AtomicSite[]; readonly addedConnections: readonly AtomConnection[]; readonly index: number; readonly previousConnections: readonly AtomConnection[] }
  | { readonly type: "remove-site"; readonly site: AtomicSite; readonly index: number; readonly removedConnections: readonly AtomConnection[] }
  | { readonly type: "set-connection"; readonly beforeConnection?: AtomConnection; readonly afterConnection?: AtomConnection }
  | { readonly type: "set-bond-order"; readonly beforeConnection: AtomConnection; readonly afterConnection: AtomConnection }
  | { readonly type: "set-formal-charge"; readonly siteId: string; readonly fromCharge?: number; readonly toCharge?: number }
  | { readonly type: "set-element"; readonly siteId: string; readonly fromElement: string; readonly toElement: string; readonly fromLabel: string; readonly toLabel: string }
  | {
      readonly type: "apply-engine-relaxed-geometry";
      readonly runId: string;
      readonly model: string;
      readonly optimizer: string;
      readonly converged: boolean;
      readonly steps: number;
      readonly finalEnergyEv: number;
      readonly finalMaxForceEvPerAngstrom: number;
      readonly previousSites: readonly AtomicSite[];
      readonly finalSites: readonly AtomicSite[];
    }
  | {
      /** Geometry produced by an EMT optimization of a chosen mode. Cell and positions are replaced together. */
      readonly type: "apply-engine-optimized-geometry";
      readonly runId: string;
      readonly model: string;
      readonly optimizer: string;
      readonly mode: "positions" | "cell" | "joint";
      readonly converged: boolean;
      readonly stopReason: "fmax_reached" | "max_steps_reached";
      readonly steps: number;
      readonly finalEnergyEv: number;
      readonly finalMaxGeneralizedForce: number;
      /** Set only when the user explicitly accepted an intermediate, non-converged geometry. */
      readonly acceptedNonConverged: boolean;
      readonly previousCell: Cell;
      readonly finalCell: Cell;
      readonly previousSites: readonly AtomicSite[];
      readonly finalSites: readonly AtomicSite[];
    }
  | { readonly type: "translate-sites"; readonly siteIds: readonly string[]; readonly vectorAngstrom: Vec3; readonly previousSites: readonly AtomicSite[] }
  | { readonly type: "rotate-sites"; readonly siteIds: readonly string[]; readonly axisUnit: Vec3; readonly angleDegrees: number; readonly pivotAngstrom: Vec3; readonly previousSites: readonly AtomicSite[] }
  | { readonly type: "duplicate-sites"; readonly siteIds: readonly string[]; readonly vectorAngstrom: Vec3; readonly startIndex: number; readonly previousSites: readonly AtomicSite[]; readonly duplicatedSites: readonly AtomicSite[]; readonly previousConnections?: readonly AtomConnection[]; readonly duplicatedConnections: readonly AtomConnection[] }
  /** Project-v6: atoms of the other disorder alternatives are removed, and those of the kept one become fully occupied. */
  | { readonly type: "keep-main-alternative"; readonly removedIds: readonly string[]; readonly completedIds: readonly string[]; readonly previousSites: readonly AtomicSite[]; readonly previousConnections?: readonly AtomConnection[] }
  | { readonly type: "make-supercell"; readonly factors: Vec3; readonly previousCell: Cell; readonly previousSites: readonly AtomicSite[]; readonly previousConnections?: readonly AtomConnection[] }
  | { readonly type: "make-matrix-supercell"; readonly matrix: Mat3; readonly previousCell: Cell; readonly previousSites: readonly AtomicSite[]; readonly previousConnections?: readonly AtomConnection[] }
  /** Project-v1 legacy: `layers` records Miller-basis cell repeats using the original cut convention. */
  | { readonly type: "make-slab"; readonly miller: Vec3; readonly layers: number; readonly vacuumAngstrom: number; readonly previousCell: Cell; readonly previousSites: readonly AtomicSite[]; readonly previousMetadata: Readonly<Record<string, string>>; readonly previousConnections?: readonly AtomConnection[] }
  /** Project-v2: deterministic equivalent-layer surface construction with explicit vacuum per side. */
  | { readonly type: "make-slab-equivalent-layers"; readonly miller: Vec3; readonly layers: number; readonly vacuumPerSideAngstrom: number; readonly termination?: number; readonly previousCell: Cell; readonly previousSites: readonly AtomicSite[]; readonly previousMetadata: Readonly<Record<string, string>>; readonly previousConnections?: readonly AtomConnection[] };

export interface StructureData {
  readonly name: string;
  readonly filename: string;
  readonly format: "cif" | "xyz" | "extxyz" | "poscar" | "pdb" | "mol" | "sdf";
  readonly sourceText: string;
  readonly sourceBytesBase64?: string;
  readonly sites: readonly AtomicSite[];
  readonly polymerResidues?: readonly PolymerResidueIdentity[];
  readonly connections?: readonly AtomConnection[];
  readonly sdProperties?: readonly SdfDataProperty[];
  readonly cell?: Cell;
  readonly pbc: readonly [boolean, boolean, boolean];
  readonly warnings: readonly string[];
  readonly metadata: Readonly<Record<string, string>>;
  readonly operations?: readonly StructureOperation[];
}

export class StructureInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StructureInputError";
  }
}

/** Start of the notice about atoms that a file declares in its formula and does not list. */
export const MISSING_ATOMS_NOTICE = "The cell has fewer atoms than the formula of the file";
export const MAX_INPUT_BYTES = 4 * 1024 * 1024;
export const MAX_HANDOFF_ARCHIVE_BYTES = 8 * 1024 * 1024;
export const MAX_HANDOFF_PAYLOAD_BYTES = MAX_INPUT_BYTES;
export const MAX_RENDER_SITES = 5_000;
export const MAX_STRUCTURE_CONNECTIONS = 50_000;
export const MAX_COORDINATE_MAGNITUDE_ANGSTROM = 1_000_000;
export const MAX_SDF_DATA_PROPERTIES = 256;
export const MAX_SDF_PROPERTY_VALUE_CHARS = 65_536;

function hasDisallowedSdfControl(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 8 || code === 11 || code === 12 || (code >= 14 && code <= 31) || code === 127) return true;
  }
  return false;
}

export function validateSdfDataProperties(value: unknown): readonly SdfDataProperty[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX_SDF_DATA_PROPERTIES) {
    throw new StructureInputError(`SDF data properties must be an array with at most ${MAX_SDF_DATA_PROPERTIES} entries.`);
  }
  let totalBytes = 0;
  const properties = value.map((entry, index): SdfDataProperty => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new StructureInputError(`SDF data property ${index + 1} must be an object.`);
    const raw = entry as Record<string, unknown>;
    if (Object.keys(raw).some((key) => key !== "name" && key !== "value")) throw new StructureInputError(`SDF data property ${index + 1} contains an unsupported field.`);
    if (typeof raw.name !== "string" || !/^[A-Za-z][A-Za-z0-9_]{0,127}$/.test(raw.name)) {
      throw new StructureInputError(`SDF data property ${index + 1} has an unsupported field name.`);
    }
    if (typeof raw.value !== "string" || raw.value.length > MAX_SDF_PROPERTY_VALUE_CHARS
      || raw.value.includes("\r") || hasDisallowedSdfControl(raw.value)
      || raw.value.split("\n").some((line) => line === "$$$$")) {
      throw new StructureInputError(`SDF data property ${index + 1} has an invalid or oversized value.`);
    }
    totalBytes += new TextEncoder().encode(raw.name).byteLength + new TextEncoder().encode(raw.value).byteLength;
    if (totalBytes > MAX_INPUT_BYTES) throw new StructureInputError("SDF data properties exceed the 4 MiB aggregate limit.");
    return { name: raw.name, value: raw.value };
  });
  return properties;
}

export function ensureInputSize(text: string): void {
  if (new TextEncoder().encode(text).byteLength > MAX_INPUT_BYTES) {
    throw new StructureInputError("File is larger than the 4 MiB limit for this version.");
  }
}

export function finiteNumber(text: string, description: string): number {
  const normalized = text.trim().replace(/\(\d+\)$/, "");
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(normalized)) {
    throw new StructureInputError(`${description} is not a supported finite number: ${text}`);
  }
  const value = Number(normalized);
  if (!Number.isFinite(value)) {
    throw new StructureInputError(`${description} must be finite.`);
  }
  return value;
}

export function parseCifNumber(text: string, description: string): number {
  const value = text.trim().replace(/\(\d+\)$/, "");
  const fraction = /^([+-]?\d+)\/(\d+)$/.exec(value);
  if (fraction) {
    const denominator = Number(fraction[2]);
    if (denominator === 0) throw new StructureInputError(`${description} has a zero denominator.`);
    return Number(fraction[1]) / denominator;
  }
  return finiteNumber(value, description);
}

export function cellFromParameters(lengths: Vec3, angles: Vec3): Cell {
  const [a, b, c] = lengths;
  const [alphaDeg, betaDeg, gammaDeg] = angles;
  if (lengths.some((value) => !Number.isFinite(value) || value <= 0 || value > MAX_COORDINATE_MAGNITUDE_ANGSTROM)) {
    throw new StructureInputError("Cell lengths must be greater than zero.");
  }
  if (angles.some((value) => !Number.isFinite(value) || value <= 0 || value >= 180)) {
    throw new StructureInputError("Cell angles must be strictly between 0° and 180°.");
  }
  const rad = Math.PI / 180;
  const alpha = alphaDeg * rad;
  const beta = betaDeg * rad;
  const gamma = gammaDeg * rad;
  const sinGamma = Math.sin(gamma);
  if (Math.abs(sinGamma) < 1e-10) {
    throw new StructureInputError("Cell gamma angle produces a singular cell.");
  }
  const cx = c * Math.cos(beta);
  const cy = (c * (Math.cos(alpha) - Math.cos(beta) * Math.cos(gamma))) / sinGamma;
  const czSquared = c * c - cx * cx - cy * cy;
  if (czSquared <= 1e-12 * c * c) {
    throw new StructureInputError("Cell parameters do not define a positive-volume 3D cell.");
  }
  const vectors: readonly [Vec3, Vec3, Vec3] = [
    [a, 0, 0],
    [b * Math.cos(gamma), b * sinGamma, 0],
    [cx, cy, Math.sqrt(czSquared)],
  ];
  const volume = a * b * sinGamma * Math.sqrt(czSquared);
  if (![...vectors.flat(), volume].every(Number.isFinite) || volume <= 0) {
    throw new StructureInputError("Cell parameters exceed finite geometry limits.");
  }
  return { vectors, lengths, angles, volume };
}

export function fractionalToCartesian(fractional: Vec3, cell: Cell): Vec3 {
  return [0, 1, 2].map((axis) =>
    fractional[0] * cell.vectors[0][axis]! +
    fractional[1] * cell.vectors[1][axis]! +
    fractional[2] * cell.vectors[2][axis]!,
  ) as unknown as Vec3;
}

export function cartesianToFractional(position: Vec3, cell: Cell): Vec3 {
  const [a, b, c] = cell.vectors;
  const determinant =
    a[0] * (b[1] * c[2] - b[2] * c[1]) -
    a[1] * (b[0] * c[2] - b[2] * c[0]) +
    a[2] * (b[0] * c[1] - b[1] * c[0]);
  const crossA: Vec3 = [b[1] * c[2] - b[2] * c[1], b[2] * c[0] - b[0] * c[2], b[0] * c[1] - b[1] * c[0]];
  const crossB: Vec3 = [c[1] * a[2] - c[2] * a[1], c[2] * a[0] - c[0] * a[2], c[0] * a[1] - c[1] * a[0]];
  const crossC: Vec3 = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  if (Math.abs(determinant) < 1e-12) throw new StructureInputError("Cannot invert a singular cell.");
  const dot = (left: Vec3, right: Vec3) => left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
  return [dot(position, crossA) / determinant, dot(position, crossB) / determinant, dot(position, crossC) / determinant];
}
