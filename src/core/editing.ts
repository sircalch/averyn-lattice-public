import { normalizeElement } from "./elements";
import { planExplicitHydrogenAddition } from "./molecularHydrogens";
import { findMolecularOvercoordination } from "./molecularValence";
import { cartesianToFractional, fractionalToCartesian, MAX_COORDINATE_MAGNITUDE_ANGSTROM, MAX_RENDER_SITES, MAX_STRUCTURE_CONNECTIONS, StructureInputError, type AtomConnection, type AtomicSite, type Cell, type Mat3, type StructureData, type StructureOperation, type Vec3 } from "./structure";

export const MAX_EDIT_OPERATIONS = 10_000;
export const MAX_UNDO_STEPS = 100;

function validatePosition(position: Vec3): void {
  if (position.some((value) => !Number.isFinite(value) || Math.abs(value) > MAX_COORDINATE_MAGNITUDE_ANGSTROM)) {
    throw new StructureInputError("Coordinates must be finite and within ±1,000,000 Å.");
  }
}

function validateMolecularValenceChange(
  structure: StructureData,
  nextSites: readonly AtomicSite[],
  nextConnections: readonly AtomConnection[],
  affectedSiteIds: readonly string[],
): void {
  if (structure.format !== "mol" && structure.format !== "sdf") return;
  const affected = new Set(affectedSiteIds);
  const previousExcess = new Map(findMolecularOvercoordination(structure.sites, structure.connections ?? [], affected)
    .map(({ site, explicitBondOrderSum, supportedMaximum }) => [site.id, explicitBondOrderSum - supportedMaximum]));
  const overcoordination = findMolecularOvercoordination(nextSites, nextConnections, affected)
    .find(({ site, explicitBondOrderSum, supportedMaximum }) => explicitBondOrderSum - supportedMaximum > (previousExcess.get(site.id) ?? 0));
  if (overcoordination) {
    const { siteIndex, site, explicitBondOrderSum, supportedMaximum } = overcoordination;
    throw new StructureInputError(`Molecular edit would over-coordinate atom ${siteIndex + 1} (${site.element}): explicit bond-order sum ${explicitBondOrderSum} exceeds the supported maximum ${supportedMaximum}; edit was rejected.`);
  }
}

function validateTranslation(vector: Vec3): void {
  if (vector.some((value) => !Number.isFinite(value) || Math.abs(value) > 2 * MAX_COORDINATE_MAGNITUDE_ANGSTROM)) {
    throw new StructureInputError("Group translation must contain finite components within ±2,000,000 Å.");
  }
}

function translatedSite(site: AtomicSite, vector: Vec3, structure: StructureData): AtomicSite {
  const position: Vec3 = [0, 1, 2].map((axis) => site.position[axis]! + vector[axis]!) as unknown as Vec3;
  validatePosition(position);
  return {
    ...site,
    position,
    ...(structure.cell ? { fractional: cartesianToFractional(position, structure.cell) } : {}),
  };
}

function validateRotation(axis: Vec3, angleDegrees: number): Vec3 {
  if (!Number.isFinite(angleDegrees) || Math.abs(angleDegrees) > 360 || axis.some((value) => !Number.isFinite(value) || Math.abs(value) > 1_000_000)) {
    throw new StructureInputError("Group rotation requires a finite axis and an angle within ±360°.");
  }
  const magnitude = Math.hypot(...axis);
  if (magnitude < 1e-12) throw new StructureInputError("Group rotation axis must be non-zero.");
  return axis.map((value) => value / magnitude) as unknown as Vec3;
}

function rotatedSite(site: AtomicSite, axis: Vec3, angleDegrees: number, pivot: Vec3, structure: StructureData): AtomicSite {
  const radians = angleDegrees * Math.PI / 180;
  const cosine = Math.cos(radians);
  const sine = Math.sin(radians);
  const [ux, uy, uz] = axis;
  const relative = site.position.map((value, index) => value - pivot[index]!) as unknown as Vec3;
  const [x, y, z] = relative;
  const cross: Vec3 = [uy * z - uz * y, uz * x - ux * z, ux * y - uy * x];
  const dot = ux * x + uy * y + uz * z;
  const position: Vec3 = [0, 1, 2].map((index) => pivot[index]! + relative[index]! * cosine + cross[index]! * sine + axis[index]! * dot * (1 - cosine)) as unknown as Vec3;
  validatePosition(position);
  return { ...site, position, ...(structure.cell ? { fractional: cartesianToFractional(position, structure.cell) } : {}) };
}

function buildDuplicateSites(sourceSites: readonly AtomicSite[], vector: Vec3, reservedIds: Iterable<string>, structure: StructureData): AtomicSite[] {
  const ids = new Set(reservedIds);
  let serial = 1;
  return sourceSites.map((source) => {
    let id: string;
    do {
      id = `copy-${source.id.slice(0, 180)}-${serial}`;
      serial += 1;
    } while (ids.has(id));
    if (id.length > 200) throw new StructureInputError("Duplicated atom identifier exceeds the project limit.");
    ids.add(id);
    return { ...translatedSite(source, vector, structure), id, label: `${source.label} copy` };
  });
}

function equalSite(left: AtomicSite, right: AtomicSite): boolean {
  return left.id === right.id && left.label === right.label && left.element === right.element
    && left.position.every((value, axis) => value === right.position[axis])
    && JSON.stringify(left.fractional) === JSON.stringify(right.fractional)
    && left.occupancy === right.occupancy && (left.formalCharge ?? 0) === (right.formalCharge ?? 0)
    && left.isotopeMassNumber === right.isotopeMassNumber
    && left.hydrogenCountQuery === right.hydrogenCountQuery;
}

function equalSiteIdentity(left: AtomicSite, right: AtomicSite): boolean {
  return left.id === right.id && left.label === right.label && left.element === right.element
    && JSON.stringify(left.occupancy) === JSON.stringify(right.occupancy)
    && JSON.stringify(left.formalCharge) === JSON.stringify(right.formalCharge)
    && JSON.stringify(left.isotopeMassNumber) === JSON.stringify(right.isotopeMassNumber)
    && JSON.stringify(left.hydrogenCountQuery) === JSON.stringify(right.hydrogenCountQuery)
    && JSON.stringify(left.residue) === JSON.stringify(right.residue);
}

function equalCell(left: Cell, right: Cell): boolean {
  return left.vectors.every((vector, index) => vector.every((value, axis) => value === right.vectors[index]![axis]))
    && left.lengths.every((value, axis) => value === right.lengths[axis])
    && left.angles.every((value, axis) => value === right.angles[axis])
    && left.volume === right.volume;
}

function equalMetadata(left: Readonly<Record<string, string>>, right: Readonly<Record<string, string>>): boolean {
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => left[key] === right[key]);
}

function canonicalConnection(atomA: string, atomB: string, bondOrder?: AtomConnection["bondOrder"]): AtomConnection {
  return atomA < atomB ? { atomA, atomB, ...(bondOrder === undefined ? {} : { bondOrder }) } : { atomA: atomB, atomB: atomA, ...(bondOrder === undefined ? {} : { bondOrder }) };
}

function sortConnections(connections: readonly AtomConnection[]): AtomConnection[] {
  return [...connections].sort((left, right) => left.atomA < right.atomA ? -1 : left.atomA > right.atomA ? 1 : left.atomB < right.atomB ? -1 : left.atomB > right.atomB ? 1 : 0);
}

function equalConnections(left: readonly AtomConnection[] | undefined, right: readonly AtomConnection[] | undefined): boolean {
  const a = left ?? [];
  const b = right ?? [];
  return a.length === b.length && a.every((edge, index) => edge.atomA === b[index]!.atomA && edge.atomB === b[index]!.atomB && edge.bondOrder === b[index]!.bondOrder);
}

function equalConnection(left: AtomConnection | undefined, right: AtomConnection | undefined): boolean {
  return left === undefined ? right === undefined : right !== undefined && left.atomA === right.atomA && left.atomB === right.atomB && left.bondOrder === right.bondOrder;
}

function appendUniqueConnections(existing: readonly AtomConnection[], addition: readonly AtomConnection[]): AtomConnection[] {
  const keys = new Set(existing.map((edge) => `${edge.atomA}\u0000${edge.atomB}`));
  const result = [...existing];
  for (const edge of addition) {
    if (edge.atomA >= edge.atomB || keys.has(`${edge.atomA}\u0000${edge.atomB}`) || (edge.bondOrder !== undefined && ![1, 2, 3, 4].includes(edge.bondOrder))) throw new StructureInputError("Atom connections must be distinct, canonical pairs of different sites with supported explicit bond orders.");
    keys.add(`${edge.atomA}\u0000${edge.atomB}`);
    result.push(edge);
  }
  if (result.length > MAX_STRUCTURE_CONNECTIONS) throw new StructureInputError("Structure exceeds the supported connection limit.");
  return sortConnections(result);
}

function validateStructureConnections(connections: readonly AtomConnection[] | undefined, sites: readonly AtomicSite[]): void {
  if (!connections) return;
  if (connections.length > MAX_STRUCTURE_CONNECTIONS) throw new StructureInputError("Structure exceeds the supported connection limit.");
  const siteIds = new Set(sites.map((site) => site.id));
  const keys = new Set<string>();
  for (const edge of connections) {
    const key = `${edge.atomA}\u0000${edge.atomB}`;
    if (edge.atomA >= edge.atomB || !siteIds.has(edge.atomA) || !siteIds.has(edge.atomB) || keys.has(key) || (edge.bondOrder !== undefined && ![1, 2, 3, 4].includes(edge.bondOrder))) {
      throw new StructureInputError("Structure contains a duplicate, non-canonical, or dangling atom connection.");
    }
    keys.add(key);
  }
}

function validateSupercellFactors(factors: Vec3): number {
  if (factors.some((value) => !Number.isSafeInteger(value) || value < 1 || value > MAX_RENDER_SITES)) {
    throw new StructureInputError("Supercell replication factors must be positive integers.");
  }
  const multiplier = factors[0]! * factors[1]! * factors[2]!;
  if (!Number.isSafeInteger(multiplier) || multiplier < 1) throw new StructureInputError("Supercell replication factor product is invalid.");
  return multiplier;
}

export function validateSupercellMatrix(matrix: Mat3): { determinant: number; adjugate: number[][] } {
  if (matrix.length !== 3 || matrix.some((row) => row.length !== 3 || row.some((value) => !Number.isSafeInteger(value) || Math.abs(value) > 32))) {
    throw new StructureInputError("Supercell matrix entries must be integers from −32 to +32.");
  }
  const [[a,b,c],[d,e,f],[g,h,i]] = matrix;
  const determinant = a! * (e! * i! - f! * h!) - b! * (d! * i! - f! * g!) + c! * (d! * h! - e! * g!);
  if (!Number.isSafeInteger(determinant) || determinant < 1 || determinant > MAX_RENDER_SITES) {
    throw new StructureInputError(`Supercell matrix must have a positive determinant from 1 to ${MAX_RENDER_SITES}.`);
  }
  return { determinant, adjugate: [
    [e! * i! - f! * h!, c! * h! - b! * i!, b! * f! - c! * e!],
    [f! * g! - d! * i!, a! * i! - c! * g!, c! * d! - a! * f!],
    [d! * h! - e! * g!, b! * g! - a! * h!, a! * e! - b! * d!],
  ] };
}

function matrixTranslations(matrix: Mat3, determinant: number, adjugate: number[][]): Vec3[] {
  const lower = [0, 1, 2].map((column) => matrix.reduce((sum, row) => sum + Math.min(0, row[column]!), 0));
  const upper = [0, 1, 2].map((column) => matrix.reduce((sum, row) => sum + Math.max(0, row[column]!), 0));
  const candidateCount = lower.reduce((count, value, axis) => count * (upper[axis]! - value + 1), 1);
  if (!Number.isSafeInteger(candidateCount) || candidateCount > 2_000_000) throw new StructureInputError("Supercell matrix search exceeds the bounded candidate limit.");
  const translations: Vec3[] = [];
  for (let x = lower[0]!; x <= upper[0]!; x += 1) for (let y = lower[1]!; y <= upper[1]!; y += 1) for (let z = lower[2]!; z <= upper[2]!; z += 1) {
    const n = [x, y, z];
    const numerator = [0, 1, 2].map((column) => n.reduce((sum, value, row) => sum + value * adjugate[row]![column]!, 0));
    if (numerator.every((value) => value >= 0 && value < determinant)) translations.push([x, y, z]);
  }
  if (translations.length !== determinant) throw new StructureInputError("Could not enumerate the supercell lattice cosets within numerical limits.");
  return translations;
}

function wrapFractional(position: Vec3, cell: Cell): { readonly position: Vec3; readonly fractional: Vec3 } {
  const tolerance = 64 * Number.EPSILON;
  const fractional = cartesianToFractional(position, cell).map((value) => {
    const wrapped = value - Math.floor(value);
    return wrapped < tolerance || 1 - wrapped < tolerance ? 0 : wrapped;
  }) as unknown as Vec3;
  const wrappedPosition = fractionalToCartesian(fractional, cell);
  return { position: wrappedPosition, fractional };
}

function buildMatrixSupercell(structure: StructureData, matrix: Mat3): StructureData {
  const { determinant: multiplier, adjugate } = validateSupercellMatrix(matrix);
  if (!structure.cell) throw new StructureInputError("Supercells require a unit cell.");
  if (!structure.pbc.every(Boolean)) throw new StructureInputError("Supercells require periodic boundary conditions on all three axes.");
  const siteCount = structure.sites.length * multiplier;
  if (!Number.isSafeInteger(siteCount) || siteCount > MAX_RENDER_SITES) throw new StructureInputError(`Supercell would exceed the ${MAX_RENDER_SITES}-site viewport limit.`);
  const previousCell = structure.cell;
  const vectors = matrix.map((row) => [0, 1, 2].map((axis) => row.reduce((sum, factor, basis) => sum + factor * previousCell.vectors[basis]![axis]!, 0)) as unknown as Vec3) as unknown as Cell["vectors"];
  const lengths = vectors.map((vector) => Math.hypot(...vector)) as unknown as Vec3;
  const angle = (first: Vec3, second: Vec3) => Math.acos(Math.max(-1, Math.min(1, first.reduce((sum, value, axis) => sum + value * second[axis]!, 0) / (Math.hypot(...first) * Math.hypot(...second))))) * 180 / Math.PI;
  const angles: Vec3 = [angle(vectors[1], vectors[2]), angle(vectors[0], vectors[2]), angle(vectors[0], vectors[1])];
  const cell: Cell = {
    vectors,
    lengths,
    angles,
    volume: previousCell.volume * multiplier,
  };
  if (!Number.isFinite(cell.volume) || cell.volume <= 0 || cell.lengths.some((value) => !Number.isFinite(value) || value > MAX_COORDINATE_MAGNITUDE_ANGSTROM)) {
    throw new StructureInputError("Supercell dimensions exceed supported finite geometry limits.");
  }

  const sites: AtomicSite[] = [];
  const ids = new Set<string>();
  const imageSiteIds: Map<string, string>[] = [];
  const translations = matrixTranslations(matrix, multiplier, adjugate);
  for (const [i, j, k] of translations) {
        const imageIds = new Map<string, string>();
        for (let sourceIndex = 0; sourceIndex < structure.sites.length; sourceIndex += 1) {
          const source = structure.sites[sourceIndex]!;
          const imageIndex = i === 0 && j === 0 && k === 0;
          const id = imageIndex ? source.id : `${source.id}@sc${i},${j},${k}`;
          if (id.length > 200 || ids.has(id)) throw new StructureInputError("Supercell cannot generate unique site identifiers within the project limit.");
          ids.add(id);
          imageIds.set(source.id, id);
          const unwrappedPosition: Vec3 = [0, 1, 2].map((axis) => source.position[axis]! + i * previousCell.vectors[0][axis]! + j * previousCell.vectors[1][axis]! + k * previousCell.vectors[2][axis]!) as unknown as Vec3;
          validatePosition(unwrappedPosition);
          const { position, fractional } = wrapFractional(unwrappedPosition, cell);
          validatePosition(position);
          sites.push({
            ...source,
            id,
            label: imageIndex ? source.label : `${source.label} [${i},${j},${k}]`,
            position,
            fractional,
          });
        }
        imageSiteIds.push(imageIds);
  }
  let connections: AtomConnection[] | undefined;
  if (structure.connections) {
    connections = [];
    for (const imageIds of imageSiteIds) {
      for (const edge of structure.connections) {
        const atomA = imageIds.get(edge.atomA);
        const atomB = imageIds.get(edge.atomB);
        if (!atomA || !atomB) throw new StructureInputError("Supercell source connectivity refers to a missing site.");
        connections.push(canonicalConnection(atomA, atomB));
      }
    }
    connections = sortConnections(connections);
    if (connections.length > MAX_STRUCTURE_CONNECTIONS) throw new StructureInputError("Supercell connectivity exceeds the supported limit.");
  }
  return { ...structure, sites, cell, ...(connections === undefined ? {} : { connections }) };
}

function buildSupercell(structure: StructureData, factors: Vec3): StructureData {
  validateSupercellFactors(factors);
  return buildMatrixSupercell(structure, [[factors[0], 0, 0], [0, factors[1], 0], [0, 0, factors[2]]]);
}

function positiveGcd(a: number, b: number): number {
  let left = Math.abs(a), right = Math.abs(b);
  while (right !== 0) [left, right] = [right, left % right];
  return left;
}

function bezout(a: number, b: number): readonly [number, number, number] {
  if (b === 0) return [Math.abs(a), a < 0 ? -1 : 1, 0];
  const [gcd, x, y] = bezout(b, a % b);
  return [gcd, y, x - Math.trunc(a / b) * y];
}

export function normalizeMillerIndices(input: Vec3): Vec3 {
  if (input.some((value) => !Number.isSafeInteger(value) || Math.abs(value) > 16) || input.every((value) => value === 0)) {
    throw new StructureInputError("Miller indices must be integers from −16 to +16 and cannot all be zero.");
  }
  const divisor = positiveGcd(positiveGcd(input[0], input[1]), input[2]);
  return input.map((value) => value / divisor) as unknown as Vec3;
}

function millerBasis(input: Vec3): { indices: Vec3; matrix: Mat3 } {
  const [h, k, l] = normalizeMillerIndices(input);
  if (h === 0 && k === 0) return { indices: [h, k, l], matrix: [[1, 0, 0], [0, l, 0], [0, 0, l]] };
  const [g, p, q] = bezout(h, k);
  const [unit, r, s] = bezout(g, l);
  if (unit !== 1) throw new StructureInputError("Miller indices could not be reduced to a primitive plane.");
  return {
    indices: [h, k, l],
    matrix: [[k / g, -h / g, 0], [l * p, l * q, -g], [r * p, r * q, s]],
  };
}

function pythonModulo(dividend: number, divisor: number): number {
  return dividend - Math.floor(dividend / divisor) * divisor;
}

function aseExtendedGcd(left: number, right: number): readonly [number, number] {
  if (right === 0) return [1, 0];
  if (pythonModulo(left, right) === 0) return [0, 1];
  const [x, y] = aseExtendedGcd(right, pythonModulo(left, right));
  return [y, x - y * Math.floor(left / right)];
}

function roundTiesToEven(value: number): number {
  const lower = Math.floor(value);
  const fraction = value - lower;
  if (fraction < 0.5) return lower;
  if (fraction > 0.5) return lower + 1;
  return lower % 2 === 0 ? lower : lower + 1;
}

/** Miller orientation basis for the deterministic equivalent-layer construction. */
function equivalentLayerMillerBasis(input: Vec3, cell: Cell): { indices: Vec3; matrix: Mat3 } {
  const indices = normalizeMillerIndices(input);
  const [h, k, l] = indices;
  const h0 = h === 0, k0 = k === 0, l0 = l === 0;
  if ((h0 && k0) || (h0 && l0) || (k0 && l0)) {
    if (!h0) return { indices, matrix: [[0, 1, 0], [0, 0, 1], [1, 0, 0]] };
    if (!k0) return { indices, matrix: [[0, 0, 1], [1, 0, 0], [0, 1, 0]] };
    return { indices, matrix: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] };
  }

  let [p, q] = aseExtendedGcd(k, l);
  if (Math.abs(p * k + q * l) !== positiveGcd(k, l)) throw new StructureInputError("Miller indices could not define a primitive surface basis.");
  const [a1, a2, a3] = cell.vectors;
  const firstDirection: Vec3 = a1.map((value, axis) => k * value - h * a2[axis]!) as unknown as Vec3;
  const secondDirection: Vec3 = a1.map((value, axis) => l * value - h * a3[axis]!) as unknown as Vec3;
  const thirdDirection: Vec3 = a2.map((value, axis) => l * value - k * a3[axis]!) as unknown as Vec3;
  const dot = (left: Vec3, right: Vec3) => left.reduce((sum, value, axis) => sum + value * right[axis]!, 0);
  const k1 = dot(firstDirection.map((value, axis) => p * value + q * secondDirection[axis]!) as unknown as Vec3, thirdDirection);
  const k2 = dot(firstDirection.map((value, axis) => l * value - k * secondDirection[axis]!) as unknown as Vec3, thirdDirection);
  if (Math.abs(k2) > 1e-10) {
    const shift = -roundTiesToEven(k1 / k2);
    p += shift * l;
    q -= shift * k;
  }

  const [a, b] = aseExtendedGcd(p * k + q * l, h);
  if (Math.abs(a * (p * k + q * l) + b * h) !== 1) throw new StructureInputError("Miller indices could not be reduced to an equivalent-layer surface basis.");
  const divisor = positiveGcd(l, k);
  if (divisor === 0) throw new StructureInputError("Miller indices could not define an in-plane surface basis.");
  const matrix: Mat3 = [
    [p * k + q * l, -p * h, -q * h],
    [0, l / divisor, -k / divisor],
    [b, a * p, a * q],
  ];
  const [r0, r1, r2] = matrix;
  const determinant = r0[0] * (r1[1] * r2[2] - r1[2] * r2[1])
    - r0[1] * (r1[0] * r2[2] - r1[2] * r2[0])
    + r0[2] * (r1[0] * r2[1] - r1[1] * r2[0]);
  if (Math.abs(determinant) !== 1) throw new StructureInputError("Equivalent-layer surface basis is not primitive.");
  return { indices, matrix };
}

function cellFromVectors(vectors: Cell["vectors"], volume: number): Cell {
  const lengths = vectors.map((vector) => Math.hypot(...vector)) as unknown as Vec3;
  const angle = (left: Vec3, right: Vec3) => Math.acos(Math.max(-1, Math.min(1, left.reduce((sum, value, axis) => sum + value * right[axis]!, 0) / (Math.hypot(...left) * Math.hypot(...right))))) * 180 / Math.PI;
  const angles: Vec3 = [angle(vectors[1], vectors[2]), angle(vectors[0], vectors[2]), angle(vectors[0], vectors[1])];
  if (!Number.isFinite(volume) || volume <= 0 || lengths.some((value) => !Number.isFinite(value) || value <= 0 || value > MAX_COORDINATE_MAGNITUDE_ANGSTROM)) {
    throw new StructureInputError("Generated slab cell exceeds supported finite geometry limits.");
  }
  return { vectors, lengths, angles, volume };
}

function buildLegacySlab(structure: StructureData, millerInput: Vec3, cellRepeats: number, vacuumAngstrom: number): StructureData {
  if (!structure.cell || !structure.pbc.every(Boolean)) throw new StructureInputError("Slab generation requires a fully periodic source cell.");
  if (!Number.isSafeInteger(cellRepeats) || cellRepeats < 1 || cellRepeats > 128) throw new StructureInputError("Miller-cell repeats must be an integer from 1 to 128.");
  if (!Number.isFinite(vacuumAngstrom) || vacuumAngstrom < 1 || vacuumAngstrom > 100) throw new StructureInputError("Surface-normal vacuum must be from 1 to 100 Å.");
  if (structure.sites.length * cellRepeats > MAX_RENDER_SITES) throw new StructureInputError(`Slab would exceed the ${MAX_RENDER_SITES}-site viewport limit.`);
  const { indices, matrix } = millerBasis(millerInput);
  const oldCell = structure.cell;
  const surfaceVectors = matrix.slice(0, 2).map((row) => [0, 1, 2].map((axis) => row.reduce((sum, factor, basis) => sum + factor * oldCell.vectors[basis]![axis]!, 0)) as unknown as Vec3) as unknown as readonly [Vec3, Vec3];
  const layerVector = [0, 1, 2].map((axis) => matrix[2].reduce((sum, factor, basis) => sum + factor * oldCell.vectors[basis]![axis]!, 0)) as unknown as Vec3;
  const cross: Vec3 = [surfaceVectors[0][1] * surfaceVectors[1][2] - surfaceVectors[0][2] * surfaceVectors[1][1], surfaceVectors[0][2] * surfaceVectors[1][0] - surfaceVectors[0][0] * surfaceVectors[1][2], surfaceVectors[0][0] * surfaceVectors[1][1] - surfaceVectors[0][1] * surfaceVectors[1][0]];
  const area = Math.hypot(...cross);
  const normal = cross.map((value) => value / area) as unknown as Vec3;
  const interplanarSpacing = oldCell.volume / area;
  const basisCell = cellFromVectors([surfaceVectors[0], surfaceVectors[1], layerVector], oldCell.volume);
  const unshiftedSites: { readonly source: AtomicSite; readonly id: string; readonly label: string; readonly position: Vec3 }[] = [];
  const identifiers = new Set<string>();
  const imageSiteIds: Map<string, string>[] = [];
  for (let layer = 0; layer < cellRepeats; layer += 1) {
    const imageIds = new Map<string, string>();
    for (const source of structure.sites) {
      const fractional = cartesianToFractional(source.position, basisCell).map((value) => value - Math.floor(value)) as unknown as Vec3;
      const basePosition = fractionalToCartesian(fractional, basisCell);
      const id = layer === 0 ? source.id : `${source.id}@slab${layer + 1}`;
      if (id.length > 200 || identifiers.has(id)) throw new StructureInputError("Slab cannot generate unique site identifiers within the project limit.");
      identifiers.add(id);
      imageIds.set(source.id, id);
      const position: Vec3 = [0, 1, 2].map((axis) => basePosition[axis]! + layer * layerVector[axis]!) as unknown as Vec3;
      validatePosition(position);
      unshiftedSites.push({ source, id, label: layer === 0 ? source.label : `${source.label} [Miller-cell repeat ${layer + 1}]`, position });
    }
    imageSiteIds.push(imageIds);
  }
  const normalCoordinates = unshiftedSites.map(({ position }) => position.reduce((sum, value, axis) => sum + value * normal[axis]!, 0));
  const minimumNormal = Math.min(...normalCoordinates), maximumNormal = Math.max(...normalCoordinates);
  const slabThickness = maximumNormal - minimumNormal;
  const normalCellLength = slabThickness + vacuumAngstrom;
  const slabC: Vec3 = normal.map((value) => normalCellLength * value) as unknown as Vec3;
  const cell = cellFromVectors([surfaceVectors[0], surfaceVectors[1], slabC], area * normalCellLength);
  const normalShift = vacuumAngstrom / 2 - minimumNormal;
  const sites = unshiftedSites.map(({ source, id, label, position: unshifted }) => {
    const position: Vec3 = [0, 1, 2].map((axis) => unshifted[axis]! + normalShift * normal[axis]!) as unknown as Vec3;
    validatePosition(position);
    return { ...source, id, label, position, fractional: cartesianToFractional(position, cell) };
  });
  let connections: AtomConnection[] | undefined;
  if (structure.connections) {
    connections = sortConnections(imageSiteIds.flatMap((imageIds) => structure.connections!.flatMap((edge) => {
      const atomA = imageIds.get(edge.atomA), atomB = imageIds.get(edge.atomB);
      return atomA && atomB ? [canonicalConnection(atomA, atomB, edge.bondOrder)] : [];
    })));
    if (connections.length > MAX_STRUCTURE_CONNECTIONS) throw new StructureInputError("Slab connectivity exceeds the supported limit.");
  }
  return { ...structure, sites, cell, pbc: [true, true, true], ...(connections === undefined ? {} : { connections }), metadata: { ...structure.metadata, generatedSurface: `(${indices.join(" ")}) · ${cellRepeats} Miller-cell repeats · ${vacuumAngstrom} Å vacuum`, surfaceInterplanarSpacingAngstrom: String(interplanarSpacing) } };
}

/** Atoms closer than this along the surface normal belong to the same atomic plane. */
const SLAB_PLANE_TOLERANCE_ANGSTROM = 0.05;

/**
 * Distinct atomic planes of one surface repeat, as fractions of its height in ascending order.
 * Cutting below a different plane gives a different termination; index 0 is the default cut.
 */
function surfacePlanes(sites: readonly AtomicSite[], basisCell: Cell, layerHeight: number): { start: number; elements: string[] }[] {
  const tolerance = SLAB_PLANE_TOLERANCE_ANGSTROM / layerHeight;
  const heights = sites.map((site) => {
    const value = cartesianToFractional(site.position, basisCell)[2];
    const wrapped = value - Math.floor(value + 1e-10);
    return { wrapped: Math.abs(wrapped) < 1e-10 ? 0 : wrapped, element: site.element };
  }).sort((left, right) => left.wrapped - right.wrapped);
  const planes: { start: number; end: number; elements: string[] }[] = [];
  for (const { wrapped, element } of heights) {
    const last = planes[planes.length - 1];
    if (last && wrapped - last.end <= tolerance) { last.end = wrapped; last.elements.push(element); }
    else planes.push({ start: wrapped, end: wrapped, elements: [element] });
  }
  // A plane split by the periodic boundary is one plane that starts just below it.
  const first = planes[0]!, last = planes[planes.length - 1]!;
  if (planes.length > 1 && first.start + 1 - last.end <= tolerance) {
    first.elements.push(...last.elements);
    first.start = last.start - 1;
    planes.pop();
  }
  return planes;
}

function planeFormula(elements: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const element of elements) counts.set(element, (counts.get(element) ?? 0) + 1);
  return [...counts].sort(([left], [right]) => left.localeCompare(right)).map(([element, count]) => count === 1 ? element : `${element}${count}`).join("");
}

function equivalentLayerGeometry(structure: StructureData, millerInput: Vec3) {
  if (!structure.cell) throw new StructureInputError("Slab generation requires a fully periodic source cell.");
  const { indices, matrix } = equivalentLayerMillerBasis(millerInput, structure.cell);
  const [surfaceA, surfaceB, sourceLayerVector] = matrix.map((row) => [0, 1, 2].map((axis) => row.reduce((sum, factor, basis) => sum + factor * structure.cell!.vectors[basis]![axis]!, 0)) as unknown as Vec3) as unknown as readonly [Vec3, Vec3, Vec3];
  const cross: Vec3 = [
    surfaceA[1] * surfaceB[2] - surfaceA[2] * surfaceB[1],
    surfaceA[2] * surfaceB[0] - surfaceA[0] * surfaceB[2],
    surfaceA[0] * surfaceB[1] - surfaceA[1] * surfaceB[0],
  ];
  const area = Math.hypot(...cross);
  if (!Number.isFinite(area) || area <= 0) throw new StructureInputError("Miller indices do not define a finite surface cell.");
  const normal = cross.map((value) => value / area) as unknown as Vec3;
  const layerHeight = sourceLayerVector.reduce((sum, value, axis) => sum + value * normal[axis]!, 0);
  const expectedLayerHeight = structure.cell.volume / area;
  if (!Number.isFinite(layerHeight) || layerHeight <= 0 || Math.abs(layerHeight - expectedLayerHeight) > Math.max(1e-8, expectedLayerHeight * 1e-8)) {
    throw new StructureInputError("Miller basis does not produce a positive primitive equivalent-layer height.");
  }
  const basisCell = cellFromVectors([surfaceA, surfaceB, sourceLayerVector], structure.cell.volume);
  return { indices, surfaceA, surfaceB, sourceLayerVector, area, normal, layerHeight, expectedLayerHeight, basisCell };
}

/** The bottom and top atomic planes of every termination the builder offers, the default first. */
export function slabTerminations(structure: StructureData, miller: Vec3): { bottom: string; top: string }[] {
  const { basisCell, layerHeight } = equivalentLayerGeometry(structure, miller);
  const planes = surfacePlanes(structure.sites, basisCell, layerHeight);
  return planes.map((plane, index) => ({ bottom: planeFormula(plane.elements), top: planeFormula(planes[(index + planes.length - 1) % planes.length]!.elements) }));
}

function buildEquivalentLayerSlab(structure: StructureData, millerInput: Vec3, layers: number, vacuumPerSideAngstrom: number, termination = 0): StructureData {
  if (!structure.cell || !structure.pbc.every(Boolean)) throw new StructureInputError("Slab generation requires a fully periodic source cell.");
  if (!Number.isSafeInteger(layers) || layers < 1 || layers > 128) throw new StructureInputError("Equivalent slab layers must be an integer from 1 to 128.");
  if (!Number.isFinite(vacuumPerSideAngstrom) || vacuumPerSideAngstrom < 1 || vacuumPerSideAngstrom > 100) throw new StructureInputError("Vacuum on each surface side must be from 1 to 100 Å.");
  if (structure.sites.length * layers > MAX_RENDER_SITES) throw new StructureInputError(`Slab would exceed the ${MAX_RENDER_SITES}-site viewport limit.`);
  const { indices, surfaceA, surfaceB, sourceLayerVector, area, normal, layerHeight, expectedLayerHeight, basisCell } = equivalentLayerGeometry(structure, millerInput);
  const planes = surfacePlanes(structure.sites, basisCell, layerHeight);
  if (!Number.isSafeInteger(termination) || termination < 0 || termination >= planes.length) throw new StructureInputError(`Slab termination must be from 1 to ${planes.length}.`);
  // Index 0 keeps the default window [0, 1); the others start it at the chosen plane.
  const windowStart = termination === 0 ? 0 : planes[termination]!.start - 1e-10;
  const periodicNormalHeight = layerHeight * layers;
  const periodicCell = cellFromVectors([surfaceA, surfaceB, normal.map((value) => value * periodicNormalHeight) as unknown as Vec3], area * periodicNormalHeight);
  const unshiftedSites: { readonly source: AtomicSite; readonly id: string; readonly label: string; readonly position: Vec3 }[] = [];
  const identifiers = new Set<string>();
  const imageSiteIds: Map<string, string>[] = [];
  for (let layer = 0; layer < layers; layer += 1) {
    const imageIds = new Map<string, string>();
    for (const source of structure.sites) {
      const fractional = cartesianToFractional(source.position, basisCell).map((value) => {
        const wrapped = value - Math.floor(value + 1e-10);
        return Math.abs(wrapped) < 1e-10 ? 0 : wrapped;
      }) as [number, number, number];
      // Atoms below the cut move up one surface repeat, which is a lattice translation.
      if (fractional[2] < windowStart) fractional[2] += 1;
      const id = layer === 0 ? source.id : `${source.id}@surface${layer + 1}`;
      if (id.length > 200 || identifiers.has(id)) throw new StructureInputError("Slab cannot generate unique site identifiers within the project limit.");
      identifiers.add(id);
      imageIds.set(source.id, id);
      const position: Vec3 = [0, 1, 2].map((axis) => fractional[0] * surfaceA[axis]! + fractional[1] * surfaceB[axis]! + (fractional[2] + layer) * sourceLayerVector[axis]!) as unknown as Vec3;
      validatePosition(position);
      unshiftedSites.push({ source, id, label: layer === 0 ? source.label : `${source.label} [Miller layer ${layer + 1}]`, position });
    }
    imageSiteIds.push(imageIds);
  }
  const wrappedSites = unshiftedSites.map((site) => {
    const rawFractional = cartesianToFractional(site.position, periodicCell);
    // Match ASE's surface builder: wrap within the surface cell, but retain
    // normal coordinates outside [0, 1] so both slab terminations survive.
    const fractional: Vec3 = [
      rawFractional[0] - Math.floor(rawFractional[0]),
      rawFractional[1] - Math.floor(rawFractional[1]),
      rawFractional[2],
    ];
    return { ...site, position: fractionalToCartesian(fractional, periodicCell) };
  });
  const dot = (left: Vec3, right: Vec3) => left.reduce((sum, value, axis) => sum + value * right[axis]!, 0);
  const normalCoordinates = wrappedSites.map(({ position }) => dot(position, normal));
  const minimumNormal = Math.min(...normalCoordinates), maximumNormal = Math.max(...normalCoordinates);
  const slabThickness = maximumNormal - minimumNormal;
  const normalCellLength = slabThickness + 2 * vacuumPerSideAngstrom;
  const slabC = normal.map((value) => normalCellLength * value) as unknown as Vec3;
  const cell = cellFromVectors([surfaceA, surfaceB, slabC], area * normalCellLength);
  const normalShift = normalCellLength / 2 - (minimumNormal + maximumNormal) / 2;
  const sites = wrappedSites.map(({ source, id, label, position: unshifted }) => {
    const position: Vec3 = [0, 1, 2].map((axis) => unshifted[axis]! + normalShift * normal[axis]!) as unknown as Vec3;
    validatePosition(position);
    return { ...source, id, label, position, fractional: cartesianToFractional(position, cell) };
  });
  let connections: AtomConnection[] | undefined;
  if (structure.connections) {
    connections = sortConnections(imageSiteIds.flatMap((imageIds) => structure.connections!.flatMap((edge) => {
      const atomA = imageIds.get(edge.atomA), atomB = imageIds.get(edge.atomB);
      return atomA && atomB ? [canonicalConnection(atomA, atomB, edge.bondOrder)] : [];
    })));
    if (connections.length > MAX_STRUCTURE_CONNECTIONS) throw new StructureInputError("Slab connectivity exceeds the supported limit.");
  }
  return {
    ...structure,
    sites,
    cell,
    pbc: [true, true, true],
    ...(connections === undefined ? {} : { connections }),
    metadata: {
      ...structure.metadata,
      generatedSurface: `(${indices.join(" ")}) · ${layers} equivalent layers · ${vacuumPerSideAngstrom} Å vacuum per side${termination ? ` · termination ${termination + 1}` : ""}`,
      surfaceInterplanarSpacingAngstrom: String(expectedLayerHeight),
      surfaceVacuumPerSideAngstrom: String(vacuumPerSideAngstrom),
      surfaceConstruction: "miller-equivalent-layers-v1",
    },
  };
}

type OrderingOperation = Extract<StructureOperation, { type: "keep-main-alternative" }>;

function orderedState({ removedIds, completedIds, previousSites, previousConnections }: OrderingOperation): { sites: AtomicSite[]; connections?: AtomConnection[] } {
  const known = new Set(previousSites.map((site) => site.id));
  const removed = new Set(removedIds), completed = new Set(completedIds);
  if (removed.size !== removedIds.length || completed.size !== completedIds.length || !(removed.size + completed.size)
    || removed.size >= known.size || [...removed, ...completed].some((id) => !known.has(id)) || removedIds.some((id) => completed.has(id))) {
    throw new StructureInputError("Main-alternative operation has inconsistent lists of atoms.");
  }
  const sites = previousSites.filter((site) => !removed.has(site.id)).map((site) => {
    if (!completed.has(site.id)) return site;
    const whole = { ...site };
    delete (whole as { occupancy?: number }).occupancy;
    return whole;
  });
  return { sites, ...(previousConnections ? { connections: previousConnections.filter((edge) => !removed.has(edge.atomA) && !removed.has(edge.atomB)) } : {}) };
}

/** Apply or reverse a recorded event without changing the event log. */
export function applyStructureOperation(
  structure: StructureData,
  operation: StructureOperation,
  direction: "forward" | "reverse",
): StructureData {
  validateStructureConnections(structure.connections, structure.sites);
  const sites = [...structure.sites];
  let connections = structure.connections ? [...structure.connections] : undefined;
  if (operation.type === "set-cartesian-position") {
    const index = sites.findIndex((site) => site.id === operation.siteId);
    if (index < 0) throw new StructureInputError("The selected atom no longer exists in this structure.");
    const current = sites[index]!;
    const expected = direction === "forward" ? operation.fromAngstrom : operation.toAngstrom;
    const position = direction === "forward" ? operation.toAngstrom : operation.fromAngstrom;
    if (current.position.some((value, axis) => Math.abs(value - expected[axis]!) > 1e-9)) throw new StructureInputError("Coordinate operation does not match the current structure state.");
    validatePosition(position);
    sites[index] = { ...current, position, ...(structure.cell ? { fractional: cartesianToFractional(position, structure.cell) } : {}) };
  } else if (operation.type === "set-fractional-position") {
    if (!structure.cell) throw new StructureInputError("Fractional-coordinate edits require a periodic cell.");
    const index = sites.findIndex((site) => site.id === operation.siteId);
    if (index < 0) throw new StructureInputError("The selected atom no longer exists in this structure.");
    const current = sites[index]!;
    const expected = direction === "forward" ? operation.fromFractional : operation.toFractional;
    const fractional = direction === "forward" ? operation.toFractional : operation.fromFractional;
    const actual = cartesianToFractional(current.position, structure.cell);
    if (actual.some((value, axis) => Math.abs(value - expected[axis]!) > 1e-9)) throw new StructureInputError("Fractional-coordinate operation does not match the current structure state.");
    const position = fractionalToCartesian(fractional, structure.cell);
    validatePosition(position);
    sites[index] = { ...current, position, fractional };
  } else if (operation.type === "set-element") {
    const index = sites.findIndex((site) => site.id === operation.siteId);
    if (index < 0) throw new StructureInputError("The selected atom no longer exists in this structure.");
    const current = sites[index]!;
    const expectedElement = direction === "forward" ? operation.fromElement : operation.toElement;
    const expectedLabel = direction === "forward" ? operation.fromLabel : operation.toLabel;
    const nextElement = direction === "forward" ? operation.toElement : operation.fromElement;
    if (current.element !== expectedElement || current.label !== expectedLabel) throw new StructureInputError("Element operation does not match the current structure state.");
    if (current.isotopeMassNumber !== undefined && current.element !== nextElement) throw new StructureInputError("Changing the element of an isotope-labelled site is unsupported; isotope identity cannot be discarded.");
    sites[index] = {
      ...current,
      element: nextElement,
      label: direction === "forward" ? operation.toLabel : operation.fromLabel,
    };
  } else if (operation.type === "add-site") {
    const inserting = direction === "forward";
    if (inserting) {
      if (sites.length >= MAX_RENDER_SITES || !Number.isSafeInteger(operation.index) || operation.index < 0 || operation.index > sites.length || sites.some((site) => site.id === operation.site.id)) {
        throw new StructureInputError("Added-site operation has an invalid position or duplicate identifier.");
      }
      sites.splice(operation.index, 0, operation.site);
    } else {
      const index = sites.findIndex((site) => site.id === operation.site.id);
      if (sites.length <= 1 || index !== operation.index || !equalSite(sites[index]!, operation.site)) throw new StructureInputError("Added-site operation does not match the current structure state.");
      sites.splice(index, 1);
    }
  } else if (operation.type === "add-explicit-hydrogens") {
    const addedIds = new Set(operation.addedSites.map((site) => site.id));
    const validAddition = operation.addedSites.length > 0
      && operation.addedSites.every((site) => site.element === "H" && (site.formalCharge ?? 0) === 0
        && site.isotopeMassNumber === undefined && site.hydrogenCountQuery === undefined)
      && addedIds.size === operation.addedSites.length
      && operation.addedConnections.length === operation.addedSites.length
      && operation.addedConnections.every((edge) => edge.bondOrder === 1
        && (addedIds.has(edge.atomA) !== addedIds.has(edge.atomB))
        && edge.atomA < edge.atomB)
      && operation.addedSites.every((site) => operation.addedConnections.filter((edge) => edge.atomA === site.id || edge.atomB === site.id).length === 1);
    if (!validAddition || operation.addedSites.length + sites.length > MAX_RENDER_SITES
      || operation.addedConnections.length + operation.previousConnections.length > MAX_STRUCTURE_CONNECTIONS) {
      throw new StructureInputError("Explicit-hydrogen operation has invalid atom or bond snapshots.");
    }
    if (direction === "forward") {
      if (operation.index !== sites.length || operation.addedSites.some((site) => sites.some((current) => current.id === site.id))
        || !equalConnections(connections, operation.previousConnections)) {
        throw new StructureInputError("Explicit-hydrogen operation does not match the current structure state.");
      }
      const allIds = new Set([...sites.map((site) => site.id), ...operation.addedSites.map((site) => site.id)]);
      if (operation.addedConnections.some((edge) => !allIds.has(edge.atomA) || !allIds.has(edge.atomB))) {
        throw new StructureInputError("Explicit-hydrogen operation contains a dangling bond.");
      }
      sites.push(...operation.addedSites);
      connections = appendUniqueConnections(connections ?? [], operation.addedConnections);
      validateStructureConnections(connections, sites);
    } else {
      if (operation.index !== sites.length - operation.addedSites.length
        || operation.addedSites.some((site, index) => !equalSite(sites[operation.index + index]!, site))) {
        throw new StructureInputError("Explicit-hydrogen operation does not match the current site state.");
      }
      const expectedConnections = appendUniqueConnections(operation.previousConnections, operation.addedConnections);
      if (!equalConnections(connections, expectedConnections)) throw new StructureInputError("Explicit-hydrogen operation does not match the current bond state.");
      sites.splice(operation.index, operation.addedSites.length);
      connections = [...operation.previousConnections];
      validateStructureConnections(connections, sites);
    }
  } else if (operation.type === "remove-site") {
    const removing = direction === "forward";
    if (removing) {
      const index = sites.findIndex((site) => site.id === operation.site.id);
      if (sites.length <= 1 || index !== operation.index || !equalSite(sites[index]!, operation.site)) throw new StructureInputError("Removed-site operation does not match the current structure state.");
      const incident = (connections ?? []).filter((edge) => edge.atomA === operation.site.id || edge.atomB === operation.site.id);
      if (!equalConnections(incident, operation.removedConnections)) throw new StructureInputError("Removed-site connection snapshot does not match the current structure.");
      if (connections) connections = connections.filter((edge) => edge.atomA !== operation.site.id && edge.atomB !== operation.site.id);
      sites.splice(index, 1);
    } else {
      if (sites.length >= MAX_RENDER_SITES || !Number.isSafeInteger(operation.index) || operation.index < 0 || operation.index > sites.length || sites.some((site) => site.id === operation.site.id)) {
        throw new StructureInputError("Removed-site operation cannot be reversed in the current structure state.");
      }
      sites.splice(operation.index, 0, operation.site);
      if (operation.removedConnections.some((edge) => edge.atomA !== operation.site.id && edge.atomB !== operation.site.id)) throw new StructureInputError("Removed-site connection snapshot contains a non-incident edge.");
      if (connections || operation.removedConnections.length) connections = appendUniqueConnections(connections ?? [], operation.removedConnections);
    }
  } else if (operation.type === "set-connection") {
    const before = direction === "forward" ? operation.beforeConnection : operation.afterConnection;
    const after = direction === "forward" ? operation.afterConnection : operation.beforeConnection;
    const edge = before ?? after!;
    if (edge.atomA >= edge.atomB || !sites.some((site) => site.id === edge.atomA) || !sites.some((site) => site.id === edge.atomB)
      || (operation.beforeConnection === undefined) === (operation.afterConnection === undefined)
      || [operation.beforeConnection, operation.afterConnection].some((item) => item?.bondOrder !== undefined && ![1, 2, 3, 4].includes(item.bondOrder))) throw new StructureInputError("Connection edit must join two distinct existing sites with one valid before/after state.");
    const current = (connections ?? []).find((item) => item.atomA === edge.atomA && item.atomB === edge.atomB);
    if (!equalConnection(current, before)) throw new StructureInputError("Connection edit does not match the current structure state.");
    connections = (connections ?? []).filter((item) => item.atomA !== edge.atomA || item.atomB !== edge.atomB);
    if (after) connections = appendUniqueConnections(connections, [after]);
  } else if (operation.type === "set-bond-order") {
    const before = direction === "forward" ? operation.beforeConnection : operation.afterConnection;
    const after = direction === "forward" ? operation.afterConnection : operation.beforeConnection;
    if (before.atomA >= before.atomB || before.atomA !== after.atomA || before.atomB !== after.atomB
      || before.bondOrder === undefined || after.bondOrder === undefined || before.bondOrder === after.bondOrder
      || ![1, 2, 3, 4].includes(before.bondOrder) || ![1, 2, 3, 4].includes(after.bondOrder)
      || !sites.some((site) => site.id === before.atomA) || !sites.some((site) => site.id === before.atomB)) throw new StructureInputError("Bond-order edit has invalid endpoints or before/after values.");
    const current = (connections ?? []).find((item) => item.atomA === before.atomA && item.atomB === before.atomB);
    if (!equalConnection(current, before)) throw new StructureInputError("Bond-order edit does not match the current structure state.");
    connections = (connections ?? []).filter((item) => item.atomA !== before.atomA || item.atomB !== before.atomB);
    connections = appendUniqueConnections(connections, [after]);
  } else if (operation.type === "set-formal-charge") {
    const before = direction === "forward" ? operation.fromCharge : operation.toCharge;
    const after = direction === "forward" ? operation.toCharge : operation.fromCharge;
    const index = sites.findIndex((site) => site.id === operation.siteId);
    if (index < 0 || operation.fromCharge === operation.toCharge
      || [operation.fromCharge, operation.toCharge].some((charge) => charge !== undefined && (!Number.isSafeInteger(charge) || Math.abs(charge) > 15))) throw new StructureInputError("Formal-charge edit has an invalid site or charge value.");
    if ((sites[index]!.formalCharge ?? 0) !== (before ?? 0)) throw new StructureInputError("Formal-charge edit does not match the current structure state.");
    sites[index] = { ...sites[index]!, ...(after === undefined || after === 0 ? { formalCharge: undefined } : { formalCharge: after }) };
  } else if (operation.type === "apply-engine-relaxed-geometry") {
    if (!operation.runId || operation.runId.length > 200 || !operation.model || operation.model.length > 200 || !operation.optimizer || operation.optimizer.length > 200
      || !Number.isSafeInteger(operation.steps) || operation.steps < 0 || operation.steps > 100
      || !Number.isFinite(operation.finalEnergyEv) || !Number.isFinite(operation.finalMaxForceEvPerAngstrom) || operation.finalMaxForceEvPerAngstrom < 0
      || operation.previousSites.length < 1 || operation.previousSites.length !== operation.finalSites.length
      || operation.previousSites.length !== sites.length) {
      throw new StructureInputError("Engine relaxation geometry metadata or snapshots are invalid.");
    }
    const expectedSites = direction === "forward" ? operation.previousSites : operation.finalSites;
    const replacementSites = direction === "forward" ? operation.finalSites : operation.previousSites;
    if (expectedSites.some((expected, index) => !equalSite(sites[index]!, expected))) {
      throw new StructureInputError("Engine relaxation geometry does not match the current structure state.");
    }
    if (operation.previousSites.some((site, index) => !equalSiteIdentity(site, operation.finalSites[index]!))) {
      throw new StructureInputError("Engine relaxation geometry changes atom identity or metadata.");
    }
    replacementSites.forEach((site) => validatePosition(site.position));
    sites.splice(0, sites.length, ...replacementSites);
  } else if (operation.type === "apply-engine-optimized-geometry") {
    validateOptimizedGeometry(operation);
    const forward = direction === "forward";
    const expectedCell = forward ? operation.previousCell : operation.finalCell;
    const expectedSites = forward ? operation.previousSites : operation.finalSites;
    const replacementCell = forward ? operation.finalCell : operation.previousCell;
    const replacementSites = forward ? operation.finalSites : operation.previousSites;
    if (!structure.cell || !equalCell(structure.cell, expectedCell) || structure.sites.length !== expectedSites.length
      || structure.sites.some((site, index) => !equalSite(site, expectedSites[index]!))) {
      throw new StructureInputError("Engine optimization does not match the current structure state.");
    }
    replacementSites.forEach((site) => validatePosition(site.position));
    return { ...structure, cell: replacementCell, sites: [...replacementSites] };
  } else if (operation.type === "translate-sites") {
    validateTranslation(operation.vectorAngstrom);
    if (operation.siteIds.length < 1 || operation.siteIds.length !== operation.previousSites.length
      || operation.siteIds.length > MAX_RENDER_SITES
      || new Set(operation.siteIds).size !== operation.siteIds.length
      || operation.previousSites.some((site, index) => site.id !== operation.siteIds[index])) {
      throw new StructureInputError("Group-translation operation has an invalid or mismatched site selection.");
    }
    for (const previous of operation.previousSites) {
      const index = sites.findIndex((site) => site.id === previous.id);
      if (index < 0) throw new StructureInputError("A group-translation site no longer exists in this structure.");
      const current = sites[index]!;
      if (direction === "forward") {
        if (!equalSite(current, previous)) throw new StructureInputError("Group-translation source snapshot does not match the current structure.");
        sites[index] = translatedSite(previous, operation.vectorAngstrom, structure);
      } else {
        const expected = translatedSite(previous, operation.vectorAngstrom, structure);
        if (!equalSite(current, expected)) throw new StructureInputError("Group-translation operation does not match the current translated structure.");
        sites[index] = previous;
      }
    }
  } else if (operation.type === "rotate-sites") {
    const axis = validateRotation(operation.axisUnit, operation.angleDegrees);
    if (axis.some((value, index) => Math.abs(value - operation.axisUnit[index]!) > 1e-12)
      || operation.siteIds.length < 1 || operation.siteIds.length !== operation.previousSites.length
      || operation.siteIds.length > MAX_RENDER_SITES || new Set(operation.siteIds).size !== operation.siteIds.length
      || operation.previousSites.some((site, index) => site.id !== operation.siteIds[index])
      || operation.pivotAngstrom.some((value) => !Number.isFinite(value))) {
      throw new StructureInputError("Group-rotation operation has an invalid axis, pivot, or site selection.");
    }
    for (const previous of operation.previousSites) {
      const index = sites.findIndex((site) => site.id === previous.id);
      if (index < 0) throw new StructureInputError("A group-rotation site no longer exists in this structure.");
      const expected = rotatedSite(previous, axis, operation.angleDegrees, operation.pivotAngstrom, structure);
      if (direction === "forward") {
        if (!equalSite(sites[index]!, previous)) throw new StructureInputError("Group-rotation source snapshot does not match the current structure.");
        sites[index] = expected;
      } else {
        if (!equalSite(sites[index]!, expected)) throw new StructureInputError("Group-rotation operation does not match the current rotated structure.");
        sites[index] = previous;
      }
    }
  } else if (operation.type === "duplicate-sites") {
    validateTranslation(operation.vectorAngstrom);
    const count = operation.siteIds.length;
    if (count < 1 || count !== operation.previousSites.length || count !== operation.duplicatedSites.length
      || count > MAX_RENDER_SITES || new Set(operation.siteIds).size !== count
      || operation.previousSites.some((site, index) => site.id !== operation.siteIds[index])
      || new Set(operation.duplicatedSites.map((site) => site.id)).size !== count
      || operation.duplicatedSites.some((site) => operation.siteIds.includes(site.id))
      || operation.duplicatedConnections.length > MAX_STRUCTURE_CONNECTIONS
      || operation.vectorAngstrom.every((value) => value === 0)
      || !Number.isSafeInteger(operation.startIndex) || operation.startIndex < 0 || operation.startIndex > MAX_RENDER_SITES) {
      throw new StructureInputError("Group-duplication operation has invalid IDs, offset, or snapshots.");
    }
    for (const previous of operation.previousSites) {
      const index = sites.findIndex((site) => site.id === previous.id);
      if (index < 0 || !equalSite(sites[index]!, previous)) throw new StructureInputError("Group-duplication source snapshot does not match the current structure.");
    }
    if (direction === "forward") {
      if (operation.startIndex !== sites.length || sites.length + count > MAX_RENDER_SITES
        || operation.duplicatedSites.some((site) => sites.some((current) => current.id === site.id))
        || !equalConnections(connections, operation.previousConnections)) {
        throw new StructureInputError("Group-duplication operation cannot be applied at this structure size or state.");
      }
      const expected = buildDuplicateSites(operation.previousSites, operation.vectorAngstrom, sites.map((site) => site.id), structure);
      if (expected.some((site, index) => !equalSite(site, operation.duplicatedSites[index]!))) throw new StructureInputError("Group-duplication snapshots do not match the recorded sources and offset.");
      const copyIds = new Map(operation.previousSites.map((site, index) => [site.id, operation.duplicatedSites[index]!.id]));
      const expectedConnections = sortConnections((connections ?? []).flatMap((edge) => {
        const atomA = copyIds.get(edge.atomA);
        const atomB = copyIds.get(edge.atomB);
        return atomA && atomB ? [canonicalConnection(atomA, atomB, edge.bondOrder)] : [];
      }));
      if (!equalConnections(expectedConnections, operation.duplicatedConnections)) throw new StructureInputError("Group-duplication connections do not match the selected source group.");
      if (connections || operation.duplicatedConnections.length) connections = appendUniqueConnections(connections ?? [], operation.duplicatedConnections);
      sites.push(...operation.duplicatedSites);
    } else {
      if (sites.length !== operation.startIndex + count
        || sites.slice(operation.startIndex).some((site, index) => !equalSite(site, operation.duplicatedSites[index]!))) {
        throw new StructureInputError("Group-duplication operation does not match the current appended sites.");
      }
      const currentConnections = connections ?? [];
      const expectedConnections = sortConnections([...(operation.previousConnections ?? []), ...operation.duplicatedConnections]);
      if (!equalConnections(currentConnections, expectedConnections)) throw new StructureInputError("Group-duplication connections do not match the current structure.");
      const expected = buildDuplicateSites(operation.previousSites, operation.vectorAngstrom, sites.slice(0, operation.startIndex).map((site) => site.id), structure);
      if (expected.some((site, index) => !equalSite(site, operation.duplicatedSites[index]!))) throw new StructureInputError("Group-duplication snapshots do not match the recorded sources and offset.");
      connections = operation.previousConnections ? [...operation.previousConnections] : undefined;
      sites.splice(operation.startIndex, count);
    }
  } else if (operation.type === "keep-main-alternative") {
    const before = { sites: operation.previousSites, connections: operation.previousConnections };
    const after = orderedState(operation);
    const [expected, next] = direction === "forward" ? [before, after] : [after, before];
    if (sites.length !== expected.sites.length || sites.some((site, index) => !equalSite(site, expected.sites[index]!)) || !equalConnections(connections, expected.connections)) {
      throw new StructureInputError("Main-alternative operation does not match the current structure state.");
    }
    sites.splice(0, sites.length, ...next.sites);
    connections = next.connections ? [...next.connections] : undefined;
  } else if (operation.type === "make-supercell" || operation.type === "make-matrix-supercell" || operation.type === "make-slab" || operation.type === "make-slab-equivalent-layers") {
    const isSlab = operation.type === "make-slab" || operation.type === "make-slab-equivalent-layers";
    const build = (source: StructureData) => {
      if (operation.type === "make-supercell") return buildSupercell(source, operation.factors);
      if (operation.type === "make-matrix-supercell") return buildMatrixSupercell(source, operation.matrix);
      return operation.type === "make-slab"
        ? buildLegacySlab(source, operation.miller, operation.layers, operation.vacuumAngstrom)
        : buildEquivalentLayerSlab(source, operation.miller, operation.layers, operation.vacuumPerSideAngstrom, operation.termination);
    };
    if (direction === "forward") {
      if (!structure.cell || !equalCell(structure.cell, operation.previousCell) || structure.sites.length !== operation.previousSites.length
        || !equalConnections(structure.connections, operation.previousConnections)
        || (isSlab && !equalMetadata(structure.metadata, operation.previousMetadata))) {
        throw new StructureInputError("Supercell operation does not match its recorded source cell or sites.");
      }
      if (structure.sites.some((site, index) => !equalSite(site, operation.previousSites[index]!))) throw new StructureInputError("Supercell operation source sites do not match the current structure.");
      const expanded = build(structure);
      sites.splice(0, sites.length, ...expanded.sites);
      validateStructureConnections(expanded.connections, expanded.sites);
      return { ...expanded, operations: structure.operations };
    }
    const original: StructureData = { ...structure, cell: operation.previousCell, sites: operation.previousSites, ...(operation.previousConnections === undefined ? { connections: undefined } : { connections: operation.previousConnections }) };
    const expected = build(original);
    if (!structure.cell || !equalCell(structure.cell, expected.cell!) || structure.sites.length !== expected.sites.length
      || !equalConnections(structure.connections, expected.connections)
      || (isSlab && !equalMetadata(structure.metadata, expected.metadata))
      || structure.sites.some((site, index) => !equalSite(site, expected.sites[index]!))) {
      throw new StructureInputError("Supercell operation does not match the current expanded structure.");
    }
    validateStructureConnections(operation.previousConnections, operation.previousSites);
    return { ...structure, cell: operation.previousCell, sites: operation.previousSites, ...(operation.previousConnections === undefined ? { connections: undefined } : { connections: operation.previousConnections }), ...(isSlab ? { metadata: operation.previousMetadata } : {}) };
  }
  validateStructureConnections(connections, sites);
  return { ...structure, sites, ...(connections === undefined ? { connections: undefined } : { connections }) };
}

export type EngineOptimizationMode = "positions" | "cell" | "joint";
export type EngineOptimizationOutcome = {
  readonly runId: string;
  readonly model: string;
  readonly optimizer: string;
  readonly mode: EngineOptimizationMode;
  readonly converged: boolean;
  readonly stopReason: "fmax_reached" | "max_steps_reached";
  readonly steps: number;
  readonly finalEnergyEv: number;
  readonly finalMaxGeneralizedForce: number;
  readonly acceptedNonConverged: boolean;
  readonly finalCellVectors: readonly Vec3[];
  readonly finalPositions: readonly Vec3[];
};

const CELL_VECTOR_TOLERANCE_ANGSTROM = 1e-9;
const FRACTIONAL_TOLERANCE = 1e-6;

/** Build a periodic cell from three finite lattice vectors (Å); rejects singular or non-positive volumes. */
export function cellFromLatticeVectors(vectors: readonly Vec3[]): Cell {
  if (vectors.length !== 3 || vectors.some((vector) => vector.length !== 3 || vector.some((value) => !Number.isFinite(value) || Math.abs(value) > MAX_COORDINATE_MAGNITUDE_ANGSTROM))) {
    throw new StructureInputError("Optimized cell must be three finite lattice vectors.");
  }
  const [a, b, c] = vectors as unknown as [Vec3, Vec3, Vec3];
  const determinant = a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  const volume = Math.abs(determinant);
  if (!Number.isFinite(volume) || volume <= 1e-9) throw new StructureInputError("Optimized cell is singular or has non-positive volume.");
  const dot = (u: Vec3, w: Vec3) => u[0] * w[0] + u[1] * w[1] + u[2] * w[2];
  const angle = (u: Vec3, w: Vec3) => Math.acos(Math.max(-1, Math.min(1, dot(u, w) / (Math.hypot(...u) * Math.hypot(...w))))) * 180 / Math.PI;
  return {
    vectors: [a, b, c] as unknown as Cell["vectors"],
    lengths: [Math.hypot(...a), Math.hypot(...b), Math.hypot(...c)] as unknown as Vec3,
    angles: [angle(b, c), angle(a, c), angle(a, b)],
    volume,
  };
}

type OptimizedOperation = Extract<StructureOperation, { type: "apply-engine-optimized-geometry" }>;

/** Checks that do not depend on the current Builder state: metadata, convergence, identity and mode invariants. */
function validateOptimizedGeometry(operation: OptimizedOperation): void {
  if (!operation.runId || operation.runId.length > 200 || !operation.model || operation.model.length > 200 || !operation.optimizer || operation.optimizer.length > 200) {
    throw new StructureInputError("Engine optimization metadata is incomplete.");
  }
  if (!["positions", "cell", "joint"].includes(operation.mode)) throw new StructureInputError("Engine optimization mode is not supported.");
  if (!["fmax_reached", "max_steps_reached"].includes(operation.stopReason)) throw new StructureInputError("Engine optimization stop reason is not supported.");
  if (operation.converged !== (operation.stopReason === "fmax_reached")) {
    throw new StructureInputError("Engine optimization convergence flag does not match its stop reason.");
  }
  if (!operation.converged && !operation.acceptedNonConverged) {
    throw new StructureInputError("A non-converged optimization geometry can only be applied after an explicit acceptance.");
  }
  if (!Number.isSafeInteger(operation.steps) || operation.steps < 0 || operation.steps > 100) throw new StructureInputError("Engine optimization step count is invalid.");
  if (!Number.isFinite(operation.finalEnergyEv) || !Number.isFinite(operation.finalMaxGeneralizedForce) || operation.finalMaxGeneralizedForce < 0) {
    throw new StructureInputError("Engine optimization energy or force is not finite.");
  }
  if (operation.previousSites.length < 1 || operation.previousSites.length !== operation.finalSites.length) {
    throw new StructureInputError("Engine optimization site snapshots do not match.");
  }
  const previousCell = cellFromLatticeVectors(operation.previousCell.vectors);
  const finalCell = cellFromLatticeVectors(operation.finalCell.vectors);
  if (Math.abs(previousCell.volume - operation.previousCell.volume) > 1e-6 * previousCell.volume
    || Math.abs(finalCell.volume - operation.finalCell.volume) > 1e-6 * finalCell.volume) {
    throw new StructureInputError("Engine optimization cell volumes are inconsistent with their vectors.");
  }
  operation.previousSites.forEach((site, index) => {
    if (!equalSiteIdentity(site, operation.finalSites[index]!)) throw new StructureInputError("Engine optimization changes atom identity or metadata.");
  });
  const cellChanged = operation.previousCell.vectors.some((vector, row) => vector.some((value, axis) => Math.abs(value - operation.finalCell.vectors[row]![axis]!) > CELL_VECTOR_TOLERANCE_ANGSTROM));
  if (operation.mode === "positions" && cellChanged) throw new StructureInputError("A positional optimization must keep the cell fixed.");
  if (operation.mode === "cell") {
    const fractionalMoved = operation.previousSites.some((site, index) => {
      const before = cartesianToFractional(site.position, operation.previousCell);
      const after = cartesianToFractional(operation.finalSites[index]!.position, operation.finalCell);
      return before.some((value, axis) => Math.abs(value - after[axis]!) > FRACTIONAL_TOLERANCE);
    });
    if (fractionalMoved) throw new StructureInputError("A cell optimization must keep fractional coordinates fixed.");
  }
  operation.finalSites.forEach((site) => validatePosition(site.position));
}

/** Apply a checked optimized cell and positions as one reversible Builder operation (undo/redo and project save). */
export function applyEngineOptimizedGeometry(structure: StructureData, outcome: EngineOptimizationOutcome): StructureData {
  if (!structure.cell) throw new StructureInputError("Optimized geometry needs a periodic cell in the Builder.");
  if (outcome.finalPositions.length !== structure.sites.length || outcome.finalPositions.some((position) => position.length !== 3)) {
    throw new StructureInputError("Engine optimization returned a geometry with a different site count.");
  }
  const finalCell = cellFromLatticeVectors(outcome.finalCellVectors);
  const finalSites = structure.sites.map((site, index) => {
    const position = outcome.finalPositions[index]!;
    validatePosition(position);
    return { ...site, position, fractional: cartesianToFractional(position, finalCell) };
  });
  const unchanged = finalSites.every((site, index) => equalSite(site, structure.sites[index]!)) && equalCell(finalCell, structure.cell);
  if (unchanged) return structure;
  return commitOperation(structure, {
    type: "apply-engine-optimized-geometry",
    runId: outcome.runId,
    model: outcome.model,
    optimizer: outcome.optimizer,
    mode: outcome.mode,
    converged: outcome.converged,
    stopReason: outcome.stopReason,
    steps: outcome.steps,
    finalEnergyEv: outcome.finalEnergyEv,
    finalMaxGeneralizedForce: outcome.finalMaxGeneralizedForce,
    acceptedNonConverged: outcome.acceptedNonConverged,
    previousCell: structure.cell,
    finalCell,
    previousSites: [...structure.sites],
    finalSites,
  });
}

function commitOperation(structure: StructureData, operation: StructureOperation): StructureData {
  const history = structure.operations ?? [];
  if (history.length >= MAX_EDIT_OPERATIONS) throw new StructureInputError(`Project history is limited to ${MAX_EDIT_OPERATIONS} operations.`);
  return { ...applyStructureOperation(structure, operation, "forward"), operations: [...history, operation] };
}

/** Apply one explicit Cartesian coordinate edit in Å; retain source text as provenance. */
export function setSiteCartesianPosition(structure: StructureData, siteId: string, position: Vec3): StructureData {
  validatePosition(position);
  const target = structure.sites.find((site) => site.id === siteId);
  if (!target) throw new StructureInputError("The selected atom no longer exists in this structure.");
  if (position.every((value, axis) => Math.abs(value - target.position[axis]!) < 1e-12)) return structure;
  return commitOperation(structure, { type: "set-cartesian-position", siteId, fromAngstrom: target.position, toAngstrom: position });
}

/** Set one atom's fractional coordinates without wrapping; periodic-equivalent images remain explicit. */
export function setSiteFractionalPosition(structure: StructureData, siteId: string, fractional: Vec3): StructureData {
  if (!structure.cell) throw new StructureInputError("Fractional-coordinate edits require a periodic cell.");
  if (fractional.some((value) => !Number.isFinite(value))) throw new StructureInputError("Fractional coordinates must be finite.");
  const target = structure.sites.find((site) => site.id === siteId);
  if (!target) throw new StructureInputError("The selected atom no longer exists in this structure.");
  const fromFractional = cartesianToFractional(target.position, structure.cell);
  if (fractional.every((value, axis) => Math.abs(value - fromFractional[axis]!) < 1e-12)) return structure;
  validatePosition(fractionalToCartesian(fractional, structure.cell));
  return commitOperation(structure, { type: "set-fractional-position", siteId, fromFractional, toFractional: fractional });
}

export type EngineRelaxationDetails = {
  readonly runId: string;
  readonly model: string;
  readonly optimizer: string;
  readonly converged: boolean;
  readonly steps: number;
  readonly finalEnergyEv: number;
  readonly finalMaxForceEvPerAngstrom: number;
};

/** Apply a checked engine geometry as one reversible Builder operation. */
export function applyEngineRelaxedGeometry(
  structure: StructureData,
  finalPositions: readonly Vec3[],
  details: EngineRelaxationDetails,
): StructureData {
  if (finalPositions.length !== structure.sites.length || finalPositions.some((position) => position.length !== 3)) {
    throw new StructureInputError("Engine relaxation returned a geometry with a different site count.");
  }
  if (typeof details.converged !== "boolean" || !details.runId || !details.model || !details.optimizer
    || !Number.isSafeInteger(details.steps) || details.steps < 0 || details.steps > 100
    || !Number.isFinite(details.finalEnergyEv) || !Number.isFinite(details.finalMaxForceEvPerAngstrom) || details.finalMaxForceEvPerAngstrom < 0) {
    throw new StructureInputError("Engine relaxation metadata is invalid.");
  }
  const finalSites = structure.sites.map((site, index) => {
    const position = finalPositions[index]!;
    validatePosition(position);
    return { ...site, position, ...(structure.cell ? { fractional: cartesianToFractional(position, structure.cell) } : {}) };
  });
  if (finalSites.every((site, index) => equalSite(site, structure.sites[index]!))) return structure;
  return commitOperation(structure, {
    type: "apply-engine-relaxed-geometry",
    ...details,
    previousSites: [...structure.sites],
    finalSites,
  });
}

export function addAtom(structure: StructureData, elementText: string, position: Vec3): StructureData {
  if (structure.sites.length >= MAX_RENDER_SITES) throw new StructureInputError(`Structures are limited to ${MAX_RENDER_SITES} sites in this version.`);
  validatePosition(position);
  const input = elementText.trim();
  const element = normalizeElement(input);
  if (!element || element !== input) throw new StructureInputError("Enter a valid chemical element symbol, such as C, Na, or Cl.");
  const ids = new Set(structure.sites.map((site) => site.id));
  let serial = 1;
  while (ids.has(`manual-${serial}`)) serial += 1;
  const site: AtomicSite = {
    id: `manual-${serial}`,
    label: `${element}${serial}`,
    element,
    position,
    ...(structure.cell ? { fractional: cartesianToFractional(position, structure.cell) } : {}),
  };
  return commitOperation(structure, { type: "add-site", site, index: structure.sites.length });
}

/** Add all supported implicit hydrogens as one deterministic, reversible edit. */
export function addExplicitHydrogens(structure: StructureData): StructureData {
  const plan = planExplicitHydrogenAddition(structure);
  if (!structure.connections?.length) throw new StructureInputError("Explicit hydrogen generation requires explicit molecular bonds.");
  return commitOperation(structure, {
    type: "add-explicit-hydrogens",
    addedSites: plan.sites,
    addedConnections: plan.connections,
    index: structure.sites.length,
    previousConnections: [...structure.connections],
  });
}

export function removeAtom(structure: StructureData, siteId: string): StructureData {
  if (structure.sites.length <= 1) throw new StructureInputError("This version does not allow an empty structure; at least one atom must remain.");
  const index = structure.sites.findIndex((site) => site.id === siteId);
  if (index < 0) throw new StructureInputError("The selected atom no longer exists in this structure.");
  const site = structure.sites[index]!;
  const removedConnections = (structure.connections ?? []).filter((edge) => edge.atomA === siteId || edge.atomB === siteId);
  return commitOperation(structure, { type: "remove-site", site, index, removedConnections });
}

/** Add/remove one explicitly authored untyped connection; no chemistry is inferred. */
export function setAtomConnection(structure: StructureData, atomA: string, atomB: string, connected: boolean, bondOrder?: AtomConnection["bondOrder"]): StructureData {
  if (bondOrder !== undefined && ![1, 2, 3, 4].includes(bondOrder)) throw new StructureInputError("Choose single, double, triple, or aromatic bond order.");
  const pair = canonicalConnection(atomA, atomB);
  const edge = canonicalConnection(atomA, atomB, bondOrder);
  if (pair.atomA === pair.atomB || !structure.sites.some((site) => site.id === pair.atomA) || !structure.sites.some((site) => site.id === pair.atomB)) throw new StructureInputError("Choose two different existing atom sites.");
  const current = (structure.connections ?? []).find((item) => item.atomA === pair.atomA && item.atomB === pair.atomB);
  const connectedBefore = Boolean(current);
  if (connectedBefore === connected) return structure;
  const beforeConnection = connectedBefore ? current : undefined;
  const afterConnection = connected ? edge : undefined;
  const nextConnections = connected
    ? [...(structure.connections ?? []), edge]
    : (structure.connections ?? []).filter((item) => item.atomA !== pair.atomA || item.atomB !== pair.atomB);
  validateMolecularValenceChange(structure, structure.sites, nextConnections, [pair.atomA, pair.atomB]);
  return commitOperation(structure, { type: "set-connection", ...(beforeConnection ? { beforeConnection } : {}), ...(afterConnection ? { afterConnection } : {}) });
}

/** Change only a previously explicit CTfile bond order; never types generic connectivity. */
export function setAtomBondOrder(structure: StructureData, atomA: string, atomB: string, bondOrder: 1 | 2 | 3 | 4): StructureData {
  const pair = canonicalConnection(atomA, atomB);
  const current = (structure.connections ?? []).find((edge) => edge.atomA === pair.atomA && edge.atomB === pair.atomB);
  if (!current || current.bondOrder === undefined) throw new StructureInputError("Bond order can only be edited when the connection already has an explicit molecular bond type.");
  if (![1, 2, 3, 4].includes(bondOrder)) throw new StructureInputError("Choose single, double, triple, or aromatic bond order.");
  if (current.bondOrder === bondOrder) return structure;
  validateMolecularValenceChange(structure, structure.sites, (structure.connections ?? []).map((edge) => edge === current ? { ...edge, bondOrder } : edge), [pair.atomA, pair.atomB]);
  return commitOperation(structure, { type: "set-bond-order", beforeConnection: current, afterConnection: { ...current, bondOrder } });
}

/** Set an explicitly authored integer formal charge and enforce the bounded MOL/SDF valence guard. */
export function setSiteFormalCharge(structure: StructureData, siteId: string, formalCharge: number): StructureData {
  if (!Number.isSafeInteger(formalCharge) || Math.abs(formalCharge) > 15) throw new StructureInputError("Formal charge must be an integer from −15 to +15.");
  const site = structure.sites.find((candidate) => candidate.id === siteId);
  if (!site) throw new StructureInputError("The selected atom no longer exists in this structure.");
  const before = site.formalCharge ?? 0;
  if (before === formalCharge) return structure;
  validateMolecularValenceChange(structure, structure.sites.map((candidate) => candidate.id === siteId ? { ...candidate, formalCharge } : candidate), structure.connections ?? [], [siteId]);
  return commitOperation(structure, { type: "set-formal-charge", siteId, ...(before === 0 ? {} : { fromCharge: before }), ...(formalCharge === 0 ? {} : { toCharge: formalCharge }) });
}

export function changeAtomElement(structure: StructureData, siteId: string, elementText: string): StructureData {
  const input = elementText.trim();
  const element = normalizeElement(input);
  if (!element || element !== input) throw new StructureInputError("Enter a valid chemical element symbol, such as C, Na, or Cl.");
  const site = structure.sites.find((candidate) => candidate.id === siteId);
  if (!site) throw new StructureInputError("The selected atom no longer exists in this structure.");
  if (element === site.element) return structure;
  if (site.isotopeMassNumber !== undefined) throw new StructureInputError("Changing the element of an isotope-labelled site is unsupported; isotope identity cannot be discarded.");
  validateMolecularValenceChange(structure, structure.sites.map((candidate) => candidate.id === siteId ? { ...candidate, element } : candidate), structure.connections ?? [], [siteId]);
  const prefix = new RegExp(`^${site.element}(?=$|[^A-Za-z])`);
  const label = prefix.test(site.label) ? site.label.replace(prefix, element) : site.label;
  return commitOperation(structure, { type: "set-element", siteId, fromElement: site.element, toElement: element, fromLabel: site.label, toLabel: label });
}

/** Turn a disordered structure into an ordered one: other alternatives are removed and the kept atoms become whole. */
export function keepMainAlternative(structure: StructureData, removedIds: readonly string[], completedIds: readonly string[]): StructureData {
  return commitOperation(structure, {
    type: "keep-main-alternative", removedIds: [...removedIds], completedIds: [...completedIds], previousSites: structure.sites,
    ...(structure.connections === undefined ? {} : { previousConnections: structure.connections }),
  });
}

export function makeSupercell(structure: StructureData, factors: Vec3): StructureData {
  const multiplier = validateSupercellFactors(factors);
  if (multiplier === 1) return structure;
  if (!structure.cell) throw new StructureInputError("Supercells require a unit cell.");
  const operation: StructureOperation = {
    type: "make-supercell",
    factors,
    previousCell: structure.cell,
    previousSites: structure.sites,
    ...(structure.connections === undefined ? {} : { previousConnections: structure.connections }),
  };
  return commitOperation(structure, operation);
}

export function makeSupercellFromMatrix(structure: StructureData, matrix: Mat3): StructureData {
  const { determinant } = validateSupercellMatrix(matrix);
  if (matrix.every((row, i) => row.every((value, j) => value === (i === j ? 1 : 0)))) return structure;
  if (!structure.cell) throw new StructureInputError("Supercells require a unit cell.");
  if (!structure.pbc.every(Boolean)) throw new StructureInputError("Supercells require periodic boundary conditions on all three axes.");
  if (structure.sites.length * determinant > MAX_RENDER_SITES) throw new StructureInputError(`Supercell would exceed the ${MAX_RENDER_SITES}-site viewport limit.`);
  return commitOperation(structure, {
    type: "make-matrix-supercell",
    matrix,
    previousCell: structure.cell,
    previousSites: structure.sites,
    ...(structure.connections === undefined ? {} : { previousConnections: structure.connections }),
  });
}

export function makeSlab(structure: StructureData, miller: Vec3, layers: number, vacuumPerSideAngstrom: number, termination = 0): StructureData {
  if (!structure.cell) throw new StructureInputError("Slab generation requires a fully periodic source cell.");
  const basis = equivalentLayerMillerBasis(miller, structure.cell);
  if (!structure.pbc.every(Boolean)) throw new StructureInputError("Slab generation requires a fully periodic source cell.");
  if (!Number.isSafeInteger(layers) || layers < 1 || layers > 128) throw new StructureInputError("Equivalent slab layers must be an integer from 1 to 128.");
  if (!Number.isFinite(vacuumPerSideAngstrom) || vacuumPerSideAngstrom < 1 || vacuumPerSideAngstrom > 100) throw new StructureInputError("Vacuum on each surface side must be from 1 to 100 Å.");
  if (structure.sites.length * layers > MAX_RENDER_SITES) throw new StructureInputError(`Slab would exceed the ${MAX_RENDER_SITES}-site viewport limit.`);
  return commitOperation(structure, {
    type: "make-slab-equivalent-layers", miller: basis.indices, layers, vacuumPerSideAngstrom, ...(termination ? { termination } : {}),
    previousCell: structure.cell, previousSites: structure.sites, previousMetadata: structure.metadata,
    ...(structure.connections === undefined ? {} : { previousConnections: structure.connections }),
  });
}

/** Translate selected atoms by an explicit Cartesian vector in Å and record their source snapshots. */
export function translateSites(structure: StructureData, siteIds: readonly string[], vectorAngstrom: Vec3): StructureData {
  validateTranslation(vectorAngstrom);
  if (siteIds.length < 1 || siteIds.length > MAX_RENDER_SITES || new Set(siteIds).size !== siteIds.length) {
    throw new StructureInputError("Select one or more distinct atoms for group translation.");
  }
  if (vectorAngstrom.every((value) => value === 0)) return structure;
  const previousSites = siteIds.map((id) => {
    const site = structure.sites.find((candidate) => candidate.id === id);
    if (!site) throw new StructureInputError("A selected group atom no longer exists in this structure.");
    return site;
  });
  return commitOperation(structure, { type: "translate-sites", siteIds: [...siteIds], vectorAngstrom, previousSites });
}

/** Rotate selected sites about their geometric centroid with a right-handed Cartesian axis and angle. */
export function rotateSites(structure: StructureData, siteIds: readonly string[], axisInput: Vec3, angleDegrees: number): StructureData {
  const axisUnit = validateRotation(axisInput, angleDegrees);
  if (siteIds.length < 1 || siteIds.length > MAX_RENDER_SITES || new Set(siteIds).size !== siteIds.length) {
    throw new StructureInputError("Select one or more distinct atoms for group rotation.");
  }
  if (angleDegrees === 0) return structure;
  const previousSites = siteIds.map((id) => {
    const site = structure.sites.find((candidate) => candidate.id === id);
    if (!site) throw new StructureInputError("A selected group atom no longer exists in this structure.");
    return site;
  });
  const pivotAngstrom = [0, 1, 2].map((index) => previousSites.reduce((sum, site) => sum + site.position[index]!, 0) / previousSites.length) as unknown as Vec3;
  const operation: StructureOperation = { type: "rotate-sites", siteIds: [...siteIds], axisUnit, angleDegrees, pivotAngstrom, previousSites };
  return commitOperation(structure, operation);
}

/** Duplicate selected sites by an explicit Cartesian offset in Å, preserving the originals. */
export function duplicateSites(structure: StructureData, siteIds: readonly string[], vectorAngstrom: Vec3): StructureData {
  validateTranslation(vectorAngstrom);
  if (siteIds.length < 1 || siteIds.length > MAX_RENDER_SITES || new Set(siteIds).size !== siteIds.length) {
    throw new StructureInputError("Select one or more distinct atoms to duplicate.");
  }
  if (vectorAngstrom.every((value) => value === 0)) throw new StructureInputError("Group duplication requires a non-zero Cartesian offset.");
  if (structure.sites.length + siteIds.length > MAX_RENDER_SITES) throw new StructureInputError(`Duplicated structure would exceed the ${MAX_RENDER_SITES}-site limit.`);
  const previousSites = siteIds.map((id) => {
    const site = structure.sites.find((candidate) => candidate.id === id);
    if (!site) throw new StructureInputError("A selected group atom no longer exists in this structure.");
    return site;
  });
  const duplicatedSites = buildDuplicateSites(previousSites, vectorAngstrom, structure.sites.map((site) => site.id), structure);
  const selectedIds = new Set(siteIds);
  const copyIds = new Map(previousSites.map((site, index) => [site.id, duplicatedSites[index]!.id]));
  const duplicatedConnections = sortConnections((structure.connections ?? []).flatMap((edge) => {
    if (!selectedIds.has(edge.atomA) || !selectedIds.has(edge.atomB)) return [];
    return [canonicalConnection(copyIds.get(edge.atomA)!, copyIds.get(edge.atomB)!, edge.bondOrder)];
  }));
  const operation: StructureOperation = {
    type: "duplicate-sites", siteIds: [...siteIds], vectorAngstrom, startIndex: structure.sites.length,
    previousSites, duplicatedSites,
    ...(structure.connections === undefined ? {} : { previousConnections: structure.connections }),
    duplicatedConnections,
  };
  return commitOperation(structure, operation);
}
