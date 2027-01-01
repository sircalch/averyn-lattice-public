import type { DisorderPart } from "./disorder";
import type { Displacement, DisplacementTensor } from "./displacements";
import { alternateNotice, mainConformation, unknownElementNotice } from "./conformers";
import { MAX_LISTED_NAME, readRecord, recordMetadata } from "./records";
import { normalizeElement } from "./elements";
import { findSpaceGroup } from "./spaceGroup";
import {
  cellFromParameters,
  cartesianToFractional,
  ensureInputSize,
  fractionalToCartesian,
  MAX_RENDER_SITES,
  MAX_COORDINATE_MAGNITUDE_ANGSTROM,
  parseCifNumber,
  StructureInputError,
  type AtomResidueIdentity,
  type AtomicSite,
  type Cell,
  type PolymerResidueIdentity,
  type StructureData,
  type Vec3,
} from "./structure";

interface Token {
  readonly value: string;
  readonly quoted: boolean;
}

interface LoopTable {
  readonly tags: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

// Keep a hard cap, but allow real macromolecular mmCIFs whose atom and
// anisotropic-displacement tables can exceed the old 200k-token ceiling.
const MAX_TOKENS = 250_000;
const MAX_SYMMETRY_OPERATORS = 384;
const IDENTITY = "x,y,z";
// Symmetry images closer than this are one atom on a special position. Published
// CIFs round coordinates (0.3333 for 1/3), so an exact comparison duplicates atoms.
const SYMMETRY_MERGE_DISTANCE_ANGSTROM = 0.1;
/** Smaller for partial occupancies: disorder across a symmetry element leaves real positions closer than 0.1 Å. */
const PARTIAL_OCCUPANCY_MERGE_DISTANCE_ANGSTROM = 0.05;

function tokenizeLine(line: string, tokens: Token[]): void {
  let index = 0;
  while (index < line.length) {
    while (/\s/.test(line[index] ?? "")) index += 1;
    if (index >= line.length || line[index] === "#") return;
    const first = line[index];
    if (first === "'" || first === '"') {
      const quote = first;
      index += 1;
      const start = index;
      while (index < line.length) {
        if (line[index] === quote && (index + 1 === line.length || /\s|#/.test(line[index + 1] ?? ""))) break;
        index += 1;
      }
      if (index >= line.length) throw new StructureInputError("CIF contains an unterminated quoted value.");
      tokens.push({ value: line.slice(start, index), quoted: true });
      index += 1;
    } else {
      const start = index;
      while (index < line.length && !/\s/.test(line[index] ?? "") && line[index] !== "#") index += 1;
      tokens.push({ value: line.slice(start, index), quoted: false });
      if (line[index] === "#") return;
    }
    if (tokens.length > MAX_TOKENS) throw new StructureInputError("CIF exceeds the token safety limit.");
  }
}

function tokenizeCif(text: string): Token[] {
  const tokens: Token[] = [];
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let multiline: string[] | undefined;
  for (const line of lines) {
    if (multiline) {
      if (line.startsWith(";")) {
        tokens.push({ value: multiline.join("\n"), quoted: true });
        multiline = undefined;
      } else {
        multiline.push(line);
      }
    } else if (line.startsWith(";")) {
      multiline = [line.slice(1)];
    } else {
      tokenizeLine(line, tokens);
    }
    if (tokens.length > MAX_TOKENS) throw new StructureInputError("CIF exceeds the token safety limit.");
  }
  if (multiline) throw new StructureInputError("CIF contains an unterminated semicolon text field.");
  return tokens;
}

function isControl(token: Token | undefined): boolean {
  if (!token || token.quoted) return false;
  const value = token.value.toLowerCase();
  return value === "loop_" || value === "stop_" || value.startsWith("data_") || value.startsWith("save_") || value === "global_" || value.startsWith("_");
}

interface CifBlock { readonly name: string; readonly scalars: Map<string, string>; readonly loops: LoopTable[] }

function parseDocument(tokens: readonly Token[]): readonly CifBlock[] {
  const blocks: CifBlock[] = [];
  let scalars = new Map<string, string>();
  let loops: LoopTable[] = [];
  let dataBlockCount = 0;
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index];
    if (!token) break;
    const lower = token.value.toLowerCase();
    if (!token.quoted && lower.startsWith("data_")) {
      dataBlockCount += 1;
      if (dataBlockCount > 1) { scalars = new Map(); loops = []; }
      blocks.push({ name: token.value.slice(5, 5 + MAX_LISTED_NAME), scalars, loops });
      index += 1;
    } else if (!token.quoted && lower === "loop_") {
      index += 1;
      const tags: string[] = [];
      while (tokens[index] && !tokens[index]?.quoted && tokens[index]?.value.startsWith("_")) {
        tags.push((tokens[index]?.value ?? "").toLowerCase());
        index += 1;
      }
      if (tags.length === 0) throw new StructureInputError("CIF loop_ is missing column names.");
      const values: string[] = [];
      while (index < tokens.length) {
        if (values.length % tags.length === 0 && isControl(tokens[index])) break;
        const value = tokens[index]?.value;
        if (value === undefined) break;
        values.push(value);
        index += 1;
      }
      if (values.length % tags.length !== 0) throw new StructureInputError("CIF loop_ has an incomplete final row.");
      const rows: string[][] = [];
      for (let offset = 0; offset < values.length; offset += tags.length) {
        rows.push(values.slice(offset, offset + tags.length));
      }
      loops.push({ tags, rows });
    } else if (!token.quoted && token.value.startsWith("_")) {
      const name = token.value.toLowerCase();
      const value = tokens[index + 1];
      if (!value || isControl(value)) throw new StructureInputError(`CIF item ${name} has no value.`);
      scalars.set(name, value.value);
      index += 2;
    } else if (!token.quoted && (lower === "stop_" || lower === "global_" || lower.startsWith("save_"))) {
      index += 1;
    } else {
      throw new StructureInputError(`Unexpected CIF token: ${token.value.slice(0, 32)}`);
    }
  }
  if (dataBlockCount === 0) throw new StructureInputError("CIF must contain at least one data_ block.");
  return blocks;
}

function parseAffineTerm(expression: string): { coefficients: [number, number, number]; offset: number } {
  const compact = expression.toLowerCase().replace(/\s+/g, "");
  if (!compact) throw new StructureInputError("CIF symmetry operator has an empty component.");
  const coefficients: [number, number, number] = [0, 0, 0];
  let offset = 0;
  let index = 0;
  while (index < compact.length) {
    let sign = 1;
    if (compact[index] === "+" || compact[index] === "-") {
      sign = compact[index] === "-" ? -1 : 1;
      index += 1;
    }
    const start = index;
    while (index < compact.length && compact[index] !== "+" && compact[index] !== "-") index += 1;
    const term = compact.slice(start, index).replaceAll("*", "");
    if (!term) throw new StructureInputError("CIF symmetry operator contains an empty term.");
    const variable = /^(?:(\d+(?:\.\d+)?(?:\/\d+)?)?)?([xyz])$/.exec(term);
    if (variable) {
      const coefficient = variable[1] ? parseCifNumber(variable[1], "symmetry coefficient") : 1;
      const axis = variable[2] === "x" ? 0 : variable[2] === "y" ? 1 : 2;
      coefficients[axis] += sign * coefficient;
    } else if (/[xyz]/.test(term)) {
      throw new StructureInputError(`Unsupported CIF symmetry term: ${term}`);
    } else {
      offset += sign * parseCifNumber(term, "symmetry translation");
    }
  }
  return { coefficients, offset };
}

interface SymmetryOperation {
  (fractional: Vec3): Vec3;
  /** Rows of the rotation part, which also turns the displacement tensors. */
  readonly rotation: readonly (readonly [number, number, number])[];
}

function parseSymmetryOperator(operator: string): SymmetryOperation {
  const components = operator.split(",");
  if (components.length !== 3) throw new StructureInputError(`Invalid CIF symmetry operator: ${operator}`);
  const affine = components.map(parseAffineTerm);
  const apply = (fractional: Vec3) => affine.map(({ coefficients, offset }) => {
    const value = coefficients[0] * fractional[0] + coefficients[1] * fractional[1] + coefficients[2] * fractional[2] + offset;
    const wrapped = ((value % 1) + 1) % 1;
    return Math.abs(wrapped - 1) < 1e-9 || Math.abs(wrapped) < 1e-9 ? 0 : wrapped;
  }) as unknown as Vec3;
  return Object.assign(apply, { rotation: affine.map(({ coefficients }) => coefficients) });
}

function getNumber(scalars: ReadonlyMap<string, string>, ...tags: string[]): number {
  const tag = tags.find((candidate) => scalars.has(candidate)) ?? tags[0]!;
  const value = scalars.get(tag);
  if (!value || value === "." || value === "?") throw new StructureInputError(`Required CIF cell item ${tag} is missing.`);
  return parseCifNumber(value, tag);
}

function cartesianToCifFractional(
  position: Vec3,
  cell: ReturnType<typeof cellFromParameters>,
  scalars: ReadonlyMap<string, string>,
): Vec3 {
  const matrixTags = Array.from({ length: 3 }, (_, row) =>
    Array.from({ length: 3 }, (_, column) => `_atom_sites.fract_transf_matrix[${row + 1}][${column + 1}]`),
  );
  const vectorTags = Array.from({ length: 3 }, (_, axis) => `_atom_sites.fract_transf_vector[${axis + 1}]`);
  const matrixPresent = matrixTags.flat().filter((tag) => scalars.has(tag)).length;
  const vectorPresent = vectorTags.filter((tag) => scalars.has(tag)).length;
  if (matrixPresent === 0 && vectorPresent === 0) return cartesianToFractional(position, cell);
  // The dictionary does not define a missing translation vector as zero; do not invent it.
  if (matrixPresent !== 9 || vectorPresent !== 3) {
    throw new StructureInputError("CIF provides an incomplete Cartesian-to-fractional coordinate transform.");
  }
  const matrix = matrixTags.map((row) => row.map((tag) => getNumber(scalars, tag)));
  const vector = vectorTags.map((tag) => getNumber(scalars, tag));
  const scale = Math.max(...matrix.flat().map(Math.abs));
  if (!Number.isFinite(scale) || scale === 0) {
    throw new StructureInputError("CIF Cartesian-to-fractional transform is singular.");
  }
  const normalized = matrix.map((row) => row.map((value) => value / scale));
  const determinant =
    normalized[0]![0]! * (normalized[1]![1]! * normalized[2]![2]! - normalized[1]![2]! * normalized[2]![1]!) -
    normalized[0]![1]! * (normalized[1]![0]! * normalized[2]![2]! - normalized[1]![2]! * normalized[2]![0]!) +
    normalized[0]![2]! * (normalized[1]![0]! * normalized[2]![1]! - normalized[1]![1]! * normalized[2]![0]!);
  if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-12) {
    throw new StructureInputError("CIF Cartesian-to-fractional transform is singular.");
  }
  return matrix.map((row, axis) =>
    row.reduce((sum, coefficient, column) => sum + coefficient * position[column]!, vector[axis]!),
  ) as unknown as Vec3;
}

function columnIndex(loop: LoopTable, ...candidates: string[]): number {
  return loop.tags.findIndex((tag) => candidates.includes(tag));
}

/** Å between two fractional positions, taking the nearest periodic image of nearly coincident sites. */
function periodicDistance(left: Vec3, right: Vec3, cell: ReturnType<typeof cellFromParameters>): number {
  const difference = left.map((value, axis) => {
    const delta = value - right[axis]!;
    return delta - Math.round(delta);
  }) as unknown as Vec3;
  return Math.hypot(...fractionalToCartesian(difference, cell));
}

function normalizeCifElement(value: string, isElementField: boolean): string | undefined {
  if (!isElementField) return normalizeElement(value);
  const canonical = value.trim().replace(/^([A-Z]{1,2})(.*)$/, (_, symbol: string, rest: string) =>
    `${symbol[0]}${symbol.slice(1).toLowerCase()}${rest}`,
  );
  return normalizeElement(canonical);
}

/** Positions of one listed site under the operators, counting images on a special position once. */
function equivalentPositions(
  fractional: Vec3,
  operators: readonly SymmetryOperation[],
  mergeDistance: number,
  cell: ReturnType<typeof cellFromParameters>,
): { readonly fractional: Vec3; readonly rotation?: SymmetryOperation["rotation"] }[] {
  const generated: { fractional: Vec3; rotation: SymmetryOperation["rotation"] }[] = [];
  for (const operation of operators) {
    const transformed = operation(fractional);
    if (!generated.some((existing) => periodicDistance(existing.fractional, transformed, cell) < mergeDistance)) generated.push({ fractional: transformed, rotation: operation.rotation });
  }
  return generated;
}

function mergeDistanceFor(occupancy: number | undefined): number {
  return occupancy !== undefined && occupancy < 1 - 1e-6 ? PARTIAL_OCCUPANCY_MERGE_DISTANCE_ANGSTROM : SYMMETRY_MERGE_DISTANCE_ANGSTROM;
}

/** Atoms per cell that the file declares through its formula and Z, or nothing if either is missing or unreadable. */
function declaredCellContents(formula: string, z: string): Map<string, number> | undefined {
  const units = Number(z);
  const parts = formula.trim().split(/\s+/).map((part) => /^([A-Z][a-z]?)(\d*\.?\d*)$/.exec(part));
  if (!(units > 0) || parts.some((part) => !part)) return undefined;
  const contents = new Map<string, number>();
  for (const part of parts) {
    const element = part![1] === "D" || part![1] === "T" ? "H" : part![1]!;
    contents.set(element, (contents.get(element) ?? 0) + (part![2] ? Number(part![2]) : 1) * units);
  }
  return contents;
}

const fractionalTags = [
  ["_atom_site_fract_x", "_atom_site.fract_x"],
  ["_atom_site_fract_y", "_atom_site.fract_y"],
  ["_atom_site_fract_z", "_atom_site.fract_z"],
] as const;
const cartesianTags = [
  ["_atom_site_cartn_x", "_atom_site.cartn_x"],
  ["_atom_site_cartn_y", "_atom_site.cartn_y"],
  ["_atom_site_cartn_z", "_atom_site.cartn_z"],
] as const;
const hasCoordinateColumns = (loop: LoopTable, candidates: readonly (readonly string[])[]) =>
  candidates.every((axis) => columnIndex(loop, ...axis) >= 0);
const atomLoopOf = ({ loops }: CifBlock) => loops.find((loop) => hasCoordinateColumns(loop, fractionalTags) || hasCoordinateColumns(loop, cartesianTags));

/** Blocks with atoms. Files for publication add blocks that only hold text or reflections. */
function structureBlocks(text: string): readonly CifBlock[] {
  const blocks = parseDocument(tokenizeCif(text));
  const withAtoms = blocks.filter((block) => atomLoopOf(block)?.rows.length);
  return withAtoms.length ? withAtoms : blocks.slice(0, 1);
}

/** Name of each structure of a CIF, in the order used by `parseCif`. */
export const cifRecordNames = (text: string): readonly string[] => structureBlocks(text).map((block) => block.name);

/** Items of a structure of a CIF that have one value, by name in lower case. Tables of one row count too. */
export function cifItems(text: string, record = 0): ReadonlyMap<string, string> {
  ensureInputSize(text);
  const block = structureBlocks(text)[record];
  const items = new Map(block?.scalars);
  for (const { tags, rows } of block?.loops ?? []) if (rows.length === 1) tags.forEach((tag, index) => { if (!items.has(tag)) items.set(tag, rows[0]![index]!); });
  for (const [tag, value] of items) if (/^[?.]?$/.test(value.trim())) items.delete(tag);
  return items;
}

/** Read one structure of a CIF: `record`, or the first that can be read. */
export function parseCif(text: string, filename = "structure.cif", record?: number): StructureData {
  ensureInputSize(text);
  const blocks = structureBlocks(text);
  return readRecord(blocks.length, record, (index) => parseBlock(text, filename, blocks, index));
}

/** What only the views use, by the id of each site that `parseCif` gives for the same text and record. */
interface SiteDetails { readonly displacements: Map<string, Displacement>; readonly disorder: Map<string, DisorderPart>; precision?: ListedPrecision }

/** Listed atoms of a CIF with their standard uncertainties, and the symmetry that places their images. */
export interface ListedPrecision {
  readonly cell: Cell;
  /** Å for a, b, c and degrees for α, β, γ; 0 if the file gives none. */
  readonly cellSu: readonly number[];
  readonly rotations: readonly SymmetryOperation["rotation"][];
  readonly sites: ReadonlyMap<string, {
    /** The listed atom, shared by all its images. */
    readonly row: number;
    /** Fractional coordinates written in the file. */
    readonly listed: Vec3;
    readonly su: readonly (number | undefined)[];
    /** Placed by geometry in the refinement: on its parent atom (riding), or as part of a rigid group. */
    readonly placed?: "riding" | "group";
    /** Rotation that gives this image from the listed atom. */
    readonly rotation: SymmetryOperation["rotation"];
    /** Rotations that leave the listed atom where it is. */
    readonly siteRotations: readonly SymmetryOperation["rotation"][];
  }>;
}
/** 0.0012 for "0.1234(12)", or nothing if the value has no uncertainty. */
function listedUncertainty(text: string | undefined): number | undefined {
  const parts = /^[+-]?\d*(?:\.(\d*))?\((\d+)\)$/.exec(text?.trim() ?? "");
  return parts ? Number(parts[2]) / 10 ** (parts[1]?.length ?? 0) : undefined;
}

function siteDetails(text: string, record?: number): SiteDetails {
  ensureInputSize(text);
  const blocks = structureBlocks(text);
  let found: SiteDetails = { displacements: new Map(), disorder: new Map() };
  readRecord(blocks.length, record, (index) => {
    found = { displacements: new Map(), disorder: new Map() };
    return parseBlock(text, "", blocks, index, found);
  });
  return found;
}
export const cifDisplacements = (text: string, record?: number): Map<string, Displacement> => siteDetails(text, record).displacements;
export const cifPrecision = (text: string, record?: number): ListedPrecision | undefined => siteDetails(text, record).precision;
export const cifDisorder = (text: string, record?: number): Map<string, DisorderPart> => siteDetails(text, record).disorder;

const TENSOR_ORDER = [[1, 1], [2, 2], [3, 3], [2, 3], [1, 3], [1, 2]] as const;

/** A value that is absent or unreadable leaves the atom without ellipsoid; it never prevents opening the file. */
function optionalNumber(value: string | undefined): number | undefined {
  if (!value || value === "." || value === "?") return undefined;
  try { return parseCifNumber(value, "displacement"); } catch { return undefined; }
}

/** Reads the displacement of each row of the atom loop, as a function of the rotation that generated the image. */
function displacementReader(loops: readonly LoopTable[], atomLoop: LoopTable, cell: ReturnType<typeof cellFromParameters> | undefined) {
  const tensorTags = {
    u: TENSOR_ORDER.map(([i, j]) => `_atom_site_aniso_u_${i}${j}`),
    b: TENSOR_ORDER.map(([i, j]) => `_atom_site_aniso_b_${i}${j}`),
    beta: TENSOR_ORDER.map(([i, j]) => `_atom_site_aniso_beta_${i}${j}`),
    cartesianU: TENSOR_ORDER.map(([i, j]) => `_atom_site_anisotrop.u[${i}][${j}]`),
    cartesianB: TENSOR_ORDER.map(([i, j]) => `_atom_site_anisotrop.b[${i}][${j}]`),
  };
  const tensors = new Map<string, { kind: keyof typeof tensorTags; values: DisplacementTensor }>();
  for (const loop of loops) for (const kind of ["u", "b", "beta", "cartesianU", "cartesianB"] as const) {
    const columns = tensorTags[kind].map((tag) => loop.tags.indexOf(tag));
    const key = columnIndex(loop, "_atom_site_aniso_label", "_atom_site_anisotrop.id");
    if (key < 0 || columns.some((column) => column < 0)) continue;
    for (const row of loop.rows) {
      const values = columns.map((column) => optionalNumber(row[column]));
      if (values.every((value) => value !== undefined) && !tensors.has(row[key]!)) tensors.set(row[key]!, { kind, values: values as unknown as DisplacementTensor });
    }
  }
  const labelColumn = columnIndex(atomLoop, "_atom_site_label");
  const idColumn = columnIndex(atomLoop, "_atom_site.id");
  const uColumn = columnIndex(atomLoop, "_atom_site_u_iso_or_equiv", "_atom_site.u_iso_or_equiv");
  const bColumn = columnIndex(atomLoop, "_atom_site_b_iso_or_equiv", "_atom_site.b_iso_or_equiv");
  const perU = 8 * Math.PI ** 2;
  // The columns of the inverse cell matrix are the reciprocal vectors; only their lengths are needed.
  const reciprocal = cell && [0, 1, 2].map((axis) => {
    const [p, q] = [cell.vectors[(axis + 1) % 3]!, cell.vectors[(axis + 2) % 3]!];
    return Math.hypot(p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]) / cell.volume;
  });
  return (row: readonly string[], rotation: SymmetryOperation["rotation"] | undefined, sameAxes: boolean): Displacement | undefined => {
    const found = tensors.get((idColumn >= 0 ? row[idColumn] : row[labelColumn]) ?? "");
    if (found?.kind.startsWith("cartesian")) {
      if (!sameAxes) return undefined;
      return { tensor: found.values.map((value) => (found.kind === "cartesianB" ? value / perU : value)) as unknown as DisplacementTensor, isotropic: false };
    }
    if (found && cell && reciprocal) {
      // Contravariant components on the cell axes: X = R (N U N) Rᵀ, and on Cartesian axes A X Aᵀ.
      const fractional = [[0, 5, 4], [5, 1, 3], [4, 3, 2]].map((line, i) => line.map((place, j) => {
        const value = found.values[place]!;
        return found.kind === "beta" ? value / (2 * Math.PI ** 2) : (found.kind === "b" ? value / perU : value) * reciprocal[i]! * reciprocal[j]!;
      }));
      const turn = rotation ?? [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
      // Cartesian component `axis` of the cell vector that each original axis turns into.
      const basis = [0, 1, 2].map((axis) => [0, 1, 2].map((k) => [0, 1, 2].reduce((sum, i) => sum + cell.vectors[i]![axis]! * turn[i]![k]!, 0)));
      const component = (p: number, q: number) => {
        let sum = 0;
        for (let i = 0; i < 3; i += 1) for (let j = 0; j < 3; j += 1) sum += basis[p]![i]! * fractional[i]![j]! * basis[q]![j]!;
        return sum;
      };
      return { tensor: TENSOR_ORDER.map(([p, q]) => component(p - 1, q - 1)) as unknown as DisplacementTensor, isotropic: false };
    }
    const b = optionalNumber(row[bColumn]);
    const u = optionalNumber(row[uColumn]) ?? (b === undefined ? undefined : b / perU);
    return u !== undefined && u > 0 ? { tensor: [u, u, u, 0, 0, 0], isotropic: true } : undefined;
  };
}

function parseBlock(text: string, filename: string, blocks: readonly CifBlock[], record: number, details?: SiteDetails): StructureData {
  const block = blocks[record];
  if (!block) throw new StructureInputError("That structure does not exist in the CIF.");
  const { scalars, loops } = block;
  const atomLoop = atomLoopOf(block);
  if (!atomLoop) {
    throw new StructureInputError("CIF has no atom-site loop with a complete fractional or Cartesian x/y/z coordinate set.");
  }
  const polymerLoop = loops.find((loop) => loop.tags.includes("_pdbx_poly_seq_scheme.asym_id"));
  const polymerResidues: PolymerResidueIdentity[] = [];
  if (polymerLoop) {
    const polymerColumn = (tag: string) => columnIndex(polymerLoop, tag);
    const asymIndex = polymerColumn("_pdbx_poly_seq_scheme.asym_id");
    const seqIndex = polymerColumn("_pdbx_poly_seq_scheme.seq_id");
    const componentIndex = polymerColumn("_pdbx_poly_seq_scheme.mon_id");
    const entityPolyIndex = polymerColumn("_pdbx_poly_seq_scheme.entity_id");
    const authChainPolyIndex = polymerColumn("_pdbx_poly_seq_scheme.pdb_strand_id");
    const authSeqPolyIndex = polymerColumn("_pdbx_poly_seq_scheme.auth_seq_num");
    const insertionPolyIndex = polymerColumn("_pdbx_poly_seq_scheme.pdb_ins_code");
    if ([asymIndex, seqIndex, componentIndex].some((index) => index < 0)) {
      throw new StructureInputError("CIF polymer sequence scheme is missing required identity columns.");
    }
    if (polymerLoop.rows.length > 100_000) throw new StructureInputError("CIF polymer sequence exceeds the 100,000-residue safety limit.");
    const value = (row: readonly string[], index: number) => {
      const entry = index >= 0 ? row[index] : undefined;
      return entry && entry !== "." && entry !== "?" ? entry : undefined;
    };
    for (const row of polymerLoop.rows) {
      const labelAsymId = value(row, asymIndex);
      const labelSeqId = value(row, seqIndex);
      const componentId = value(row, componentIndex);
      if (!labelAsymId || !labelSeqId || !componentId) continue;
      polymerResidues.push({
        labelAsymId, labelSeqId, componentId,
        ...(value(row, entityPolyIndex) ? { entityId: value(row, entityPolyIndex)! } : {}),
        ...(value(row, authChainPolyIndex) ? { authAsymId: value(row, authChainPolyIndex)! } : {}),
        ...(value(row, authSeqPolyIndex) ? { authSeqId: value(row, authSeqPolyIndex)! } : {}),
        ...(value(row, insertionPolyIndex) ? { insertionCode: value(row, insertionPolyIndex)! } : {}),
      });
    }
  }
  if (atomLoop.rows.length === 0) throw new StructureInputError("CIF atom-site loop contains no sites.");
  const hasFractionalCoordinates = hasCoordinateColumns(atomLoop, fractionalTags);
  // NMR models in mmCIF declare no cell at all; they are read as non-periodic molecules.
  const declaresCell = ["a", "b", "c"].some((axis) => scalars.has(`_cell_length_${axis}`) || scalars.has(`_cell.length_${axis}`));
  const cell = !declaresCell && !hasFractionalCoordinates ? undefined : cellFromParameters(
    [
      getNumber(scalars, "_cell_length_a", "_cell.length_a"),
      getNumber(scalars, "_cell_length_b", "_cell.length_b"),
      getNumber(scalars, "_cell_length_c", "_cell.length_c"),
    ],
    [
      getNumber(scalars, "_cell_angle_alpha", "_cell.angle_alpha"),
      getNumber(scalars, "_cell_angle_beta", "_cell.angle_beta"),
      getNumber(scalars, "_cell_angle_gamma", "_cell.angle_gamma"),
    ],
  );

  const coordinateTags = hasFractionalCoordinates ? fractionalTags : cartesianTags;
  const coordinateIndices = coordinateTags.map((axis) => columnIndex(atomLoop, ...axis));
  const labelIndex = columnIndex(atomLoop, "_atom_site_label", "_atom_site.label_atom_id");
  const typeIndex = columnIndex(atomLoop, "_atom_site_type_symbol", "_atom_site.type_symbol");
  const occupancyIndex = columnIndex(atomLoop, "_atom_site_occupancy", "_atom_site.occupancy");
  const authAtomIndex = columnIndex(atomLoop, "_atom_site.auth_atom_id");
  const labelAtomIndex = columnIndex(atomLoop, "_atom_site.label_atom_id");
  const authComponentIndex = columnIndex(atomLoop, "_atom_site.auth_comp_id");
  const labelComponentIndex = columnIndex(atomLoop, "_atom_site.label_comp_id");
  const authChainIndex = columnIndex(atomLoop, "_atom_site.auth_asym_id");
  const labelChainIndex = columnIndex(atomLoop, "_atom_site.label_asym_id");
  const authSequenceIndex = columnIndex(atomLoop, "_atom_site.auth_seq_id");
  const labelSequenceIndex = columnIndex(atomLoop, "_atom_site.label_seq_id");
  const insertionIndex = columnIndex(atomLoop, "_atom_site.pdbx_pdb_ins_code", "_atom_site_pdbx_pdb_ins_code");
  const alternateIndex = columnIndex(atomLoop, "_atom_site_label_alt_id", "_atom_site.label_alt_id");
  const modelIndex = columnIndex(atomLoop, "_atom_site_pdbx_pdb_model_num", "_atom_site.pdbx_pdb_model_num");
  const recordTypeIndex = columnIndex(atomLoop, "_atom_site.group_pdb", "_atom_site_group_pdb");
  const entityIndex = columnIndex(atomLoop, "_atom_site.label_entity_id");
  const modelNumbers = modelIndex >= 0
    ? [...new Set(atomLoop.rows.map((row) => row[modelIndex]).filter((value) => value && value !== "." && value !== "?"))]
    : [];
  const selectedModel = modelNumbers[0];
  const modelRows = selectedModel && modelIndex >= 0
    ? atomLoop.rows.filter((row) => row[modelIndex] === selectedModel)
    : atomLoop.rows;
  const kept = alternateIndex < 0 ? undefined : mainConformation(modelRows.map((row) => {
    const field = (...indices: number[]) => indices.map((index) => (index >= 0 ? row[index] : undefined)).find((value) => value && value !== "." && value !== "?") ?? "";
    const occupancy = Number(field(occupancyIndex).replace(/\(\d+\)$/, "") || 1);
    return {
      residue: [field(authChainIndex, labelChainIndex), field(authSequenceIndex, labelSequenceIndex), field(insertionIndex)].join(" "),
      component: field(authComponentIndex, labelComponentIndex),
      atom: field(authAtomIndex, labelAtomIndex, labelIndex),
      hydrogen: /^[HDT]$/.test(field(typeIndex)),
      alternate: field(alternateIndex),
      occupancy: Number.isFinite(occupancy) ? occupancy : 0,
    };
  }));
  const conformerRows = kept ? modelRows.filter((_, index) => kept[index]) : modelRows;
  const atomRows = typeIndex < 0 ? conformerRows : conformerRows.filter((row) => row[typeIndex] !== "X");
  if (atomRows.length === 0) throw new StructureInputError("CIF atom-site loop contains no sites.");
  if (atomRows.length > MAX_RENDER_SITES) throw new StructureInputError(`CIF atom-site count exceeds the ${MAX_RENDER_SITES}-site limit.`);
  const symmetryLoop = loops.find((loop) => columnIndex(
    loop,
    "_space_group_symop_operation_xyz",
    "_space_group_symop.operation_xyz",
    "_symmetry_equiv_pos_as_xyz",
  ) >= 0);
  const symmetryIndex = symmetryLoop
    ? columnIndex(
      symmetryLoop,
      "_space_group_symop_operation_xyz",
      "_space_group_symop.operation_xyz",
      "_symmetry_equiv_pos_as_xyz",
    )
    : -1;
  const isDeclared = (value: string | undefined): value is string => Boolean(value?.trim() && value.trim() !== "." && value.trim() !== "?");
  const scalar = (...tags: string[]) => tags.map((tag) => scalars.get(tag)).find(isDeclared)?.trim();
  const singleOperator = scalar("_space_group_symop_operation_xyz", "_space_group_symop.operation_xyz", "_symmetry_equiv_pos_as_xyz");
  const listedOperators = symmetryLoop && symmetryIndex >= 0
    ? symmetryLoop.rows.map((row) => row[symmetryIndex]).filter(isDeclared)
    : singleOperator ? [singleOperator] : [];
  const listsOperators = listedOperators.length > 0;
  const rawOperators = listsOperators ? listedOperators : [IDENTITY];
  if (rawOperators.length > MAX_SYMMETRY_OPERATORS) {
    throw new StructureInputError("CIF symmetry-operation count exceeds the 384-operation safety limit.");
  }
  let operators = [...new Set(rawOperators.map((operator) => operator.replaceAll("'", "").replaceAll('"', "").trim()))]
    .map(parseSymmetryOperator);
  if (operators.length === 0) throw new StructureInputError("CIF provides no usable symmetry operations.");

  const warnings: string[] = [];
  if (blocks.length > 1) warnings.push(`The file has ${blocks.length} structures; number ${record + 1} is shown.`);
  if (conformerRows.length < modelRows.length) warnings.push(alternateNotice(modelRows.length - conformerRows.length));
  if (atomRows.length < conformerRows.length) warnings.push(unknownElementNotice(conformerRows.length - atomRows.length));
  const spaceGroup = scalar(
    "_space_group_name_h-m_alt", "_symmetry_space_group_name_h-m", "_symmetry.space_group_name_h-m",
    "_space_group.name_h-m_alt", "_space_group_name_h-m_full", "_space_group.name_h-m_full",
  ) ?? "";
  const hallSymbol = scalar("_space_group_name_hall", "_symmetry_space_group_name_hall", "_space_group.name_hall", "_symmetry.space_group_name_hall");
  const groupNumberText = scalar("_space_group_it_number", "_symmetry_int_tables_number", "_space_group.it_number", "_symmetry.int_tables_number");
  const groupNumber = groupNumberText && /^\d{1,3}$/.test(groupNumberText) ? Number(groupNumberText) : undefined;
  if (modelNumbers.length > 1) {
    warnings.push(`Multiple coordinate models are present; only model ${selectedModel} is displayed.`);
  }
  if (!cell) {
    warnings.push("No unit cell is declared; the model is shown as a non-periodic molecule.");
  } else if (!hasFractionalCoordinates) {
    warnings.push("Cartesian CIF coordinates were converted to fractional coordinates using the declared transform or unit cell.");
  }
  let symmetryFromName = false;
  const groupLabel = spaceGroup || hallSymbol || (groupNumber === undefined ? "" : `No. ${groupNumber}`);
  if (!listsOperators && groupLabel && !/^p\s*1$/i.test(spaceGroup) && !(groupNumber === 1 && !spaceGroup && !hallSymbol)) {
    // Cartesian mmCIF files list a deposited model, whose asymmetric unit is shown as it is.
    const lookup = cell && hasFractionalCoordinates
      ? findSpaceGroup({ ...(spaceGroup ? { name: spaceGroup } : {}), ...(hallSymbol ? { hall: hallSymbol } : {}), ...(groupNumber === undefined ? {} : { number: groupNumber }) }, cell)
      : undefined;
    const onlyListed = "Only the listed atoms are shown, so the cell may be incomplete.";
    if (!lookup) {
      warnings.push("No symmetry operators were supplied; only listed atom sites are displayed (the asymmetric unit may be incomplete).");
    } else if ("problem" in lookup) {
      if (lookup.problem === "unknown") warnings.push(`The file lists no symmetry operators and its space group (${groupLabel}) was not recognized. ${onlyListed}`);
      else if (lookup.problem === "cell") warnings.push(`The file lists no symmetry operators and its cell does not have the symmetry of its space group (${groupLabel}). ${onlyListed}`);
      else warnings.push(`The file lists no symmetry operators and its space-group name (${groupLabel}) and number (${groupNumber}) disagree. ${onlyListed}`);
    } else {
      let candidates = lookup.candidates.map((candidate) => ({ ...candidate, operations: candidate.operators.map(parseSymmetryOperator) }));
      const contents = candidates.length > 1 && cell
        ? declaredCellContents(scalar("_chemical_formula_sum", "_chemical_formula.sum") ?? "", scalar("_cell_formula_units_z", "_cell.formula_units_z") ?? "")
        : undefined;
      if (contents && cell) {
        // Origins put different numbers of atoms on special positions: keep those that give the declared contents.
        candidates = candidates.filter(({ operations }) => {
          const counts = new Map<string, number>();
          for (const row of atomRows) {
            const rawElement = (typeIndex >= 0 ? row[typeIndex] : undefined) || row[labelIndex] || "";
            const element = /^\s*[DT](?![A-Za-z])/.test(rawElement) ? "H" : normalizeCifElement(rawElement, typeIndex >= 0);
            if (!element) return false;
            const occupancyText = occupancyIndex >= 0 ? row[occupancyIndex] : undefined;
            const occupancy = isDeclared(occupancyText) ? parseCifNumber(occupancyText, "occupancy") : undefined;
            const position = coordinateIndices.map((index) => parseCifNumber(row[index] ?? "", "coordinate")) as unknown as Vec3;
            counts.set(element, (counts.get(element) ?? 0) + equivalentPositions(position, operations, mergeDistanceFor(occupancy), cell).length * (occupancy ?? 1));
          }
          return counts.size === contents.size && [...contents].every(([element, count]) => Math.abs((counts.get(element) ?? 0) - count) <= 0.02 * count + 1e-6);
        });
      }
      if (candidates.length === 1) {
        operators = candidates[0]!.operations;
        symmetryFromName = true;
        warnings.push(`The file lists no symmetry operators; the ${operators.length} operations of its space group (${groupLabel}) were used to complete the cell.`);
      } else {
        warnings.push(`The file lists no symmetry operators and its space group (${groupLabel}) has several origins or settings; the file does not say which one it uses. ${onlyListed}`);
      }
    }
  }
  if (occupancyIndex >= 0 && atomRows.some((row) => {
    const value = row[occupancyIndex];
    return value !== undefined && value !== "." && value !== "?" && Math.abs(parseCifNumber(value, "occupancy") - 1) > 1e-6;
  })) {
    warnings.push("Some sites are partially occupied; every listed species is shown at its position.");
  }
  if (loops.some((loop) => loop.tags.some((tag) => tag.startsWith("_struct_conn.")))) {
    warnings.push("Explicit CIF connection records are preserved in the source but are not represented as bonds in this view.");
  }

  const disorderGroupIndex = columnIndex(atomLoop, "_atom_site_disorder_group");
  const disorderAssemblyIndex = columnIndex(atomLoop, "_atom_site_disorder_assembly");
  const positionFlagsIndex = [columnIndex(atomLoop, "_atom_site_refinement_flags_posn"), columnIndex(atomLoop, "_atom_site_refinement_flags")].find((index) => index >= 0) ?? -1;
  const displacementOf = details && displacementReader(loops, atomLoop, cell);
  const precise = new Map<string, NonNullable<ReturnType<ListedPrecision["sites"]["get"]>>>();
  const sites: AtomicSite[] = [];
  for (const [siteIndex, row] of atomRows.entries()) {
    const isValue = (value: string | undefined) => Boolean(value && value !== "." && value !== "?");
    const field = (index: number) => index < 0 ? undefined : row[index];
    const authAtom = field(authAtomIndex);
    const labelAtom = field(labelAtomIndex);
    const authComponent = field(authComponentIndex);
    const labelComponent = field(labelComponentIndex);
    const authChain = field(authChainIndex);
    const labelChain = field(labelChainIndex);
    const authSequence = field(authSequenceIndex);
    const labelSequence = field(labelSequenceIndex);
    const insertion = field(insertionIndex);
    const alternate = field(alternateIndex);
    const model = field(modelIndex);
    const recordType = field(recordTypeIndex)?.toUpperCase();
    const entity = field(entityIndex);
    const atomName = isValue(authAtom) ? authAtom : labelAtom;
    const chain = isValue(authChain) ? authChain : labelChain;
    const sequence = isValue(authSequence) ? authSequence : labelSequence;
    const component = isValue(authComponent) ? authComponent : labelComponent;
    const residueLabel = `${isValue(component) ? component : ""}${isValue(sequence) ? sequence : ""}${isValue(insertion) ? insertion : ""}`;
    const mmcifLabel = isValue(chain) && isValue(atomName) && residueLabel
      ? `${chain}:${residueLabel}:${atomName}`
      : undefined;
    const label = mmcifLabel || (labelIndex >= 0 ? row[labelIndex] : undefined) || `site-${siteIndex + 1}`;
    const rawElement = (typeIndex >= 0 ? row[typeIndex] : undefined) || label;
    const hydrogenIsotope = /^\s*([DT])(?![A-Za-z])/.exec(rawElement)?.[1];
    const element = hydrogenIsotope ? "H" : normalizeCifElement(rawElement, typeIndex >= 0);
    if (!element) throw new StructureInputError(`CIF atom site ${label} has an unsupported element symbol.`);
    const coordinates: Vec3 = [
      parseCifNumber(row[coordinateIndices[0]!] ?? "", `${label} coordinate x`),
      parseCifNumber(row[coordinateIndices[1]!] ?? "", `${label} coordinate y`),
      parseCifNumber(row[coordinateIndices[2]!] ?? "", `${label} coordinate z`),
    ];
    if (coordinates.some((value) => !Number.isFinite(value) || Math.abs(value) > MAX_COORDINATE_MAGNITUDE_ANGSTROM)) throw new StructureInputError(`CIF atom site ${label} has non-finite or out-of-range coordinates.`);
    const fractional = hasFractionalCoordinates || !cell ? coordinates : cartesianToCifFractional(coordinates, cell, scalars);
    if (fractional.some((value) => !Number.isFinite(value) || Math.abs(value) > MAX_COORDINATE_MAGNITUDE_ANGSTROM)) throw new StructureInputError(`CIF atom site ${label} has non-finite or out-of-range fractional coordinates.`);
    const residue: AtomResidueIdentity = {
      ...(recordType === "ATOM" || recordType === "HETATM" ? { recordType: recordType as "ATOM" | "HETATM" } : {}),
      ...(isValue(authAtom) ? { authAtomId: authAtom } : {}),
      ...(isValue(labelAtom) ? { labelAtomId: labelAtom } : {}),
      ...(isValue(authComponent) ? { authCompId: authComponent } : {}),
      ...(isValue(labelComponent) ? { labelCompId: labelComponent } : {}),
      ...(isValue(authChain) ? { authAsymId: authChain } : {}),
      ...(isValue(labelChain) ? { labelAsymId: labelChain } : {}),
      ...(isValue(authSequence) ? { authSeqId: authSequence } : {}),
      ...(isValue(labelSequence) ? { labelSeqId: labelSequence } : {}),
      ...(isValue(insertion) ? { insertionCode: insertion } : {}),
      ...(isValue(alternate) ? { alternateLocation: alternate } : {}),
      ...(isValue(model) ? { modelNumber: model } : {}),
      ...(isValue(entity) ? { entityId: entity } : {}),
    };
    const occupancyValue = occupancyIndex >= 0 ? row[occupancyIndex] : undefined;
    const occupancy = isValue(occupancyValue) ? parseCifNumber(occupancyValue!, `${label} occupancy`) : undefined;
    const mergeDistance = mergeDistanceFor(occupancy);
    const generated: { readonly fractional: Vec3; readonly rotation?: SymmetryOperation["rotation"] }[] = [];
    if (!cell) {
      // Non-periodic: the Cartesian coordinates are the positions.
    } else if (!hasFractionalCoordinates && !listsOperators) {
      // Preserve the protein's declared asymmetric-unit image; wrapping each
      // Cartesian atom independently can split bonded chains at cell edges.
      generated.push({ fractional });
    } else {
      // A file without operators may already list the whole cell: skip an atom that symmetry generated from an
      // earlier one. Species and disordered halves that share a site up to full occupancy are all kept.
      const alreadyPresent = symmetryFromName && sites.some((site) => site.element === element && !site.id.endsWith(":0")
        && (site.occupancy ?? 1) + (occupancy ?? 1) > 1.001 && periodicDistance(site.fractional!, fractional, cell) < mergeDistance);
      if (!alreadyPresent) generated.push(...equivalentPositions(fractional, operators, mergeDistance, cell));
    }
    const su = coordinateIndices.map((index) => listedUncertainty(row[index]));
    const flags = field(positionFlagsIndex) ?? "";
    const placedAs = flags.includes("R") ? "riding" as const : flags.includes("G") ? "group" as const : undefined;
    const siteRotations = details && cell && hasFractionalCoordinates
      ? operators.filter((operation) => periodicDistance(operation(fractional), fractional, cell) < mergeDistance).map((operation) => operation.rotation) : [];
    if (!cell) {
      if (sites.length >= MAX_RENDER_SITES) throw new StructureInputError("Structures are limited to 5,000 sites in this version.");
      sites.push({
        id: `${siteIndex}:0`,
        label,
        element,
        ...(hydrogenIsotope ? { isotopeMassNumber: hydrogenIsotope === "D" ? 2 : 3 } : {}),
        position: coordinates,
        ...(Object.keys(residue).length ? { residue } : {}),
        ...(occupancy === undefined ? {} : { occupancy }),
      });
      const displacement = displacementOf?.(row, undefined, true);
      if (displacement) details!.displacements.set(`${siteIndex}:0`, displacement);
    }
    for (const [imageIndex, { fractional: siteFractional, rotation }] of generated.entries()) {
      if (sites.length >= MAX_RENDER_SITES) throw new StructureInputError("Symmetry expansion exceeds the 5,000-rendered-site limit for this version.");
      sites.push({
        id: `${siteIndex}:${imageIndex}`,
        label: generated.length > 1 ? `${label}@${imageIndex + 1}` : label,
        element,
        ...(hydrogenIsotope ? { isotopeMassNumber: hydrogenIsotope === "D" ? 2 : 3 } : {}),
        fractional: siteFractional,
        position: fractionalToCartesian(siteFractional, cell!),
        ...(Object.keys(residue).length ? { residue } : {}),
        ...(occupancy === undefined ? {} : { occupancy }),
      });
      if (details && hasFractionalCoordinates && rotation) precise.set(`${siteIndex}:${imageIndex}`, { row: siteIndex, listed: fractional, su, rotation, siteRotations, ...(placedAs ? { placed: placedAs } : {}) });
      if (displacementOf) {
        // Cartesian tensors can be used only if the atom is where the file puts it.
        const placed = sites[sites.length - 1]!.position;
        const sameAxes = !hasFractionalCoordinates && !rotation && placed.every((value, axis) => Math.abs(value - coordinates[axis]!) < 0.01);
        const displacement = displacementOf(row, rotation, sameAxes);
        if (displacement) details!.displacements.set(`${siteIndex}:${imageIndex}`, displacement);
        const group = Number(optionalNumber(field(disorderGroupIndex)) ?? 0);
        const assembly = field(disorderAssemblyIndex);
        if (group) details!.disorder.set(`${siteIndex}:${imageIndex}`, { assembly: isValue(assembly) ? assembly! : ".", group, listed: fractionalToCartesian(fractional, cell!) });
      }
    }
  }

  if (details && cell && precise.size) {
    const cellSu = ["_cell_length_a", "_cell_length_b", "_cell_length_c", "_cell_angle_alpha", "_cell_angle_beta", "_cell_angle_gamma"]
      .map((tag) => listedUncertainty(scalars.get(tag) ?? scalars.get(tag.replace("_cell_", "_cell."))) ?? 0);
    details.precision = { cell, cellSu, rotations: operators.map((operation) => operation.rotation), sites: precise };
  }

  const formula = scalars.get("_chemical_formula_sum") ?? scalars.get("_chemical_formula.sum") ?? "";
  // If only the listed atoms are shown, the notices above already say that the cell may be incomplete.
  const declared = cell && !warnings.some((warning) => /only listed atom sites|Only the listed atoms/.test(warning))
    ? declaredCellContents(formula, scalar("_cell_formula_units_z", "_cell.formula_units_z") ?? "") : undefined;
  if (declared) {
    const present = new Map<string, number>();
    for (const site of sites) present.set(site.element, (present.get(site.element) ?? 0) + (site.occupancy ?? 1));
    const missing = [...declared].filter(([element, count]) => count - (present.get(element) ?? 0) > Math.max(0.5, 0.02 * count));
    const list = missing.map(([element, count]) => `${element} ${Number((present.get(element) ?? 0).toFixed(2))}/${Number(count.toFixed(2))}`).join(", ");
    // Every element short by the same factor is a different count of formula units, not missing atoms.
    const factors = [...declared].map(([element, count]) => (present.get(element) ?? 0) / count);
    if (missing.length && Math.max(...factors) - Math.min(...factors) > 0.02) warnings.push(`The cell has fewer atoms than the formula of the file: ${list}. Add those that matter before calculating.`);
  }
  const code = scalars.get("_cod_database_code") ?? "";
  const metadataScalar = (...keys: string[]) => keys.map((key) => scalars.get(key)).find((value) => Boolean(value && value !== "." && value !== "?")) ?? "";
  const entryId = metadataScalar("_entry.id");
  const title = metadataScalar("_struct.title");
  const experimentalMethod = metadataScalar("_exptl.method");
  const resolutionAngstrom = metadataScalar("_refine.ls_d_res_high", "_reflns.d_resolution_high");
  const name = scalars.get("_chemical_name_mineral") ?? scalars.get("_chemical_name_systematic") ?? (blocks.length > 1 && block.name ? block.name : filename);
  if (atomLoop.tags.some((tag) => ![
    "_atom_site_label", "_atom_site.label_atom_id",
    "_atom_site_type_symbol", "_atom_site.type_symbol",
    ...fractionalTags.flat(), ...cartesianTags.flat(),
    "_atom_site_occupancy", "_atom_site.occupancy",
    "_atom_site_u_iso_or_equiv", "_atom_site_b_iso_or_equiv", "_atom_site_adp_type",
    "_atom_site_disorder_group", "_atom_site_disorder_assembly",
  ].includes(tag))) {
    warnings.push("Additional atom-site fields are preserved in the source file but are not interpreted in this view.");
  }
  return {
    name,
    filename,
    format: "cif",
    sourceText: text,
    sites,
    ...(polymerResidues.length ? { polymerResidues } : {}),
    ...(cell ? { cell } : {}),
    pbc: cell ? [true, true, true] : [false, false, false],
    warnings,
    metadata: {
      ...(formula ? { formula } : {}),
      ...(spaceGroup ? { spaceGroup } : {}),
      ...(code ? { codId: code } : {}),
      ...(entryId ? { entryId } : {}),
      ...(title ? { title } : {}),
      ...(experimentalMethod ? { experimentalMethod } : {}),
      ...(resolutionAngstrom ? { resolutionAngstrom } : {}),
      ...recordMetadata(record, blocks.length),
    },
  };
}
