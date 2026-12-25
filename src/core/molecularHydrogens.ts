import { cartesianToFractional, MAX_RENDER_SITES, MAX_STRUCTURE_CONNECTIONS, StructureInputError, type AtomConnection, type AtomicSite, type StructureData, type Vec3 } from "./structure";

const neutralClosedShellValence: Readonly<Record<string, number>> = {
  H: 1,
  C: 4,
  N: 3,
  O: 2,
  F: 1,
};

/**
 * Estimate unrepresented hydrogens for one neutral atom in a typed MOL/SDF
 * graph. This deliberately supports only ordinary H/C/N/O/F valences and
 * single, double, or triple bonds. It is display-only and is not a chemical
 * sanitizer, a formula calculation, or an instruction to add atom sites.
 */
export function estimateImplicitHydrogenCounts(structure: StructureData): ReadonlyMap<string, number> {
  const estimates = new Map<string, number>();
  if (structure.format !== "mol" && structure.format !== "sdf") return estimates;
  if (structure.sites.some((site) => site.hydrogenCountQuery !== undefined)) return estimates;

  const siteIds = new Set(structure.sites.map((site) => site.id));
  const explicitBondOrderSums = new Map(structure.sites.map((site) => [site.id, 0]));
  const connectedSiteIds = new Set<string>();
  const unsupportedSiteIds = new Set<string>();
  for (const connection of structure.connections ?? []) {
    const hasAtomA = siteIds.has(connection.atomA);
    const hasAtomB = siteIds.has(connection.atomB);
    if (hasAtomA) connectedSiteIds.add(connection.atomA);
    if (hasAtomB) connectedSiteIds.add(connection.atomB);
    if (!hasAtomA || !hasAtomB || connection.atomA === connection.atomB
      || connection.bondOrder === undefined || connection.bondOrder === 4) {
      if (hasAtomA) unsupportedSiteIds.add(connection.atomA);
      if (hasAtomB) unsupportedSiteIds.add(connection.atomB);
      continue;
    }
    explicitBondOrderSums.set(connection.atomA, explicitBondOrderSums.get(connection.atomA)! + connection.bondOrder);
    explicitBondOrderSums.set(connection.atomB, explicitBondOrderSums.get(connection.atomB)! + connection.bondOrder);
  }

  for (const site of structure.sites) {
    if ((site.formalCharge ?? 0) !== 0 || unsupportedSiteIds.has(site.id) || !connectedSiteIds.has(site.id)) continue;
    const maximumValence = neutralClosedShellValence[site.element];
    if (maximumValence === undefined) continue;
    const explicitBondOrderSum = explicitBondOrderSums.get(site.id)!;
    if (explicitBondOrderSum <= maximumValence) estimates.set(site.id, maximumValence - explicitBondOrderSum);
  }
  return estimates;
}

export interface ExplicitHydrogenPlan {
  readonly sites: readonly AtomicSite[];
  readonly connections: readonly AtomConnection[];
}

const TETRAHEDRAL_COSINE = -1 / 3;
const NITROGEN_BOND_ANGLE_COSINE = Math.cos(107 * Math.PI / 180);
const OXYGEN_BOND_ANGLE_COSINE = Math.cos(104.5 * Math.PI / 180);
const MINIMUM_NONBONDED_DISTANCE = 0.65;

function dot(left: Vec3, right: Vec3): number {
  return left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
}

function cross(left: Vec3, right: Vec3): Vec3 {
  return [left[1] * right[2] - left[2] * right[1], left[2] * right[0] - left[0] * right[2], left[0] * right[1] - left[1] * right[0]];
}

function unit(vector: Vec3, context: string): Vec3 {
  const magnitude = Math.hypot(...vector);
  if (!Number.isFinite(magnitude) || magnitude < 1e-8) throw new StructureInputError(`${context} does not define a stable direction for hydrogen placement.`);
  return [vector[0] / magnitude, vector[1] / magnitude, vector[2] / magnitude];
}

function perpendicular(axis: Vec3): Vec3 {
  const reference: Vec3 = Math.abs(axis[0]) <= Math.abs(axis[1]) && Math.abs(axis[0]) <= Math.abs(axis[2])
    ? [1, 0, 0]
    : Math.abs(axis[1]) <= Math.abs(axis[2]) ? [0, 1, 0] : [0, 0, 1];
  return unit(cross(axis, reference), "The local bond axis");
}

function addScaled(base: Vec3, direction: Vec3, distance: number): Vec3 {
  return [base[0] + direction[0] * distance, base[1] + direction[1] * distance, base[2] + direction[2] * distance];
}

function tetrahedralDirections(neighbors: readonly Vec3[], count: number, label: string): readonly Vec3[] {
  if (neighbors.length === 1 && count === 3) {
    const axis = neighbors[0]!;
    const first = perpendicular(axis);
    const second = cross(axis, first);
    const transverse = Math.sqrt(1 - TETRAHEDRAL_COSINE ** 2);
    return [0, 1, 2].map((index) => {
      const angle = index * 2 * Math.PI / 3;
      return unit([
        TETRAHEDRAL_COSINE * axis[0] + transverse * (Math.cos(angle) * first[0] + Math.sin(angle) * second[0]),
        TETRAHEDRAL_COSINE * axis[1] + transverse * (Math.cos(angle) * first[1] + Math.sin(angle) * second[1]),
        TETRAHEDRAL_COSINE * axis[2] + transverse * (Math.cos(angle) * first[2] + Math.sin(angle) * second[2]),
      ], label);
    });
  }
  if (neighbors.length === 2 && count === 2) {
    const bisector = unit([
      neighbors[0]![0] + neighbors[1]![0],
      neighbors[0]![1] + neighbors[1]![1],
      neighbors[0]![2] + neighbors[1]![2],
    ], label);
    const normal = unit(cross(neighbors[0]!, neighbors[1]!), label);
    return [-1, 1].map((sign) => unit([
      -bisector[0] / Math.sqrt(3) + sign * normal[0] * Math.sqrt(2 / 3),
      -bisector[1] / Math.sqrt(3) + sign * normal[1] * Math.sqrt(2 / 3),
      -bisector[2] / Math.sqrt(3) + sign * normal[2] * Math.sqrt(2 / 3),
    ], label));
  }
  if (neighbors.length === 3 && count === 1) {
    return [unit([
      -(neighbors[0]![0] + neighbors[1]![0] + neighbors[2]![0]),
      -(neighbors[0]![1] + neighbors[1]![1] + neighbors[2]![1]),
      -(neighbors[0]![2] + neighbors[1]![2] + neighbors[2]![2]),
    ], label)];
  }
  throw new StructureInputError(`${label} has no supported deterministic tetrahedral placement for its missing hydrogen sites.`);
}

function localHydrogenDirections(site: AtomicSite, neighbors: readonly { readonly vector: Vec3; readonly bondOrder: 1 | 2 | 3 }[], count: number): readonly Vec3[] {
  const label = `Atom ${site.label}`;
  const vectors = neighbors.map((neighbor) => unit(neighbor.vector, label));
  const hasTriple = neighbors.some((neighbor) => neighbor.bondOrder === 3);
  const hasDouble = neighbors.some((neighbor) => neighbor.bondOrder === 2);
  if (hasTriple) {
    if (vectors.length === 1 && count === 1) return [[-vectors[0]![0], -vectors[0]![1], -vectors[0]![2]]];
    throw new StructureInputError(`${label} has no supported deterministic linear placement for its missing hydrogen sites.`);
  }
  if (hasDouble) {
    if (vectors.length === 1 && (count === 1 || count === 2)) {
      const axis = vectors[0]!;
      const side = perpendicular(axis);
      const transverse = Math.sqrt(3) / 2;
      const make = (sign: number): Vec3 => unit([
        -axis[0] / 2 + sign * transverse * side[0],
        -axis[1] / 2 + sign * transverse * side[1],
        -axis[2] / 2 + sign * transverse * side[2],
      ], label);
      return count === 1 ? [make(1)] : [make(1), make(-1)];
    }
    if (vectors.length === 2 && count === 1) {
      return [unit([
        -(vectors[0]![0] + vectors[1]![0]),
        -(vectors[0]![1] + vectors[1]![1]),
        -(vectors[0]![2] + vectors[1]![2]),
      ], label)];
    }
    throw new StructureInputError(`${label} has no supported deterministic trigonal placement for its missing hydrogen sites.`);
  }

  if (site.element === "C") return tetrahedralDirections(vectors, count, label);
  if (site.element === "N") {
    if (vectors.length === 1 && count === 2) {
      const axis = vectors[0]!;
      const side = perpendicular(axis);
      const secondSide = cross(axis, side);
      const cosineAzimuth = (NITROGEN_BOND_ANGLE_COSINE - NITROGEN_BOND_ANGLE_COSINE ** 2)
        / (1 - NITROGEN_BOND_ANGLE_COSINE ** 2);
      const halfAzimuth = Math.acos(Math.max(-1, Math.min(1, cosineAzimuth))) / 2;
      return [-1, 1].map((sign) => {
        const azimuth = sign * halfAzimuth;
        const transverse = Math.sqrt(1 - NITROGEN_BOND_ANGLE_COSINE ** 2);
        return unit([
          NITROGEN_BOND_ANGLE_COSINE * axis[0] + transverse * (Math.cos(azimuth) * side[0] + Math.sin(azimuth) * secondSide[0]),
          NITROGEN_BOND_ANGLE_COSINE * axis[1] + transverse * (Math.cos(azimuth) * side[1] + Math.sin(azimuth) * secondSide[1]),
          NITROGEN_BOND_ANGLE_COSINE * axis[2] + transverse * (Math.cos(azimuth) * side[2] + Math.sin(azimuth) * secondSide[2]),
        ], label);
      });
    }
    if (vectors.length === 2 && count === 1) {
      const bisector = unit([
        vectors[0]![0] + vectors[1]![0],
        vectors[0]![1] + vectors[1]![1],
        vectors[0]![2] + vectors[1]![2],
      ], label);
      const normal = unit(cross(vectors[0]!, vectors[1]!), label);
      const cosineHalfAngle = Math.sqrt(Math.max(0, (1 + dot(vectors[0]!, vectors[1]!)) / 2));
      if (cosineHalfAngle < 1e-6) throw new StructureInputError(`${label} has an unsupported linear neighbor arrangement for trigonal placement.`);
      const along = NITROGEN_BOND_ANGLE_COSINE / cosineHalfAngle;
      if (Math.abs(along) > 1) throw new StructureInputError(`${label} has a neighbor angle incompatible with deterministic trigonal placement.`);
      const normalComponent = Math.sqrt(1 - along * along);
      return [unit([
        along * bisector[0] + normalComponent * normal[0],
        along * bisector[1] + normalComponent * normal[1],
        along * bisector[2] + normalComponent * normal[2],
      ], label)];
    }
    throw new StructureInputError(`${label} has no supported deterministic trigonal placement for its missing hydrogen sites.`);
  }
  if (site.element === "O" && vectors.length === 1 && count === 1) {
    const axis = vectors[0]!;
    const side = perpendicular(axis);
    const transverse = Math.sqrt(1 - OXYGEN_BOND_ANGLE_COSINE ** 2);
    return [unit([
      OXYGEN_BOND_ANGLE_COSINE * axis[0] + transverse * side[0],
      OXYGEN_BOND_ANGLE_COSINE * axis[1] + transverse * side[1],
      OXYGEN_BOND_ANGLE_COSINE * axis[2] + transverse * side[2],
    ], label)];
  }
  throw new StructureInputError(`${label} has no supported deterministic placement for its missing hydrogen sites.`);
}

function stableSiteHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** Build deterministic idealized H coordinates for a neutral, explicitly bonded MOL/SDF graph. */
export function planExplicitHydrogenAddition(structure: StructureData): ExplicitHydrogenPlan {
  if (structure.format !== "mol" && structure.format !== "sdf") throw new StructureInputError("Explicit hydrogen generation is available only for MOL/SDF molecules.");
  if (!structure.sites.length || structure.sites.some((site) => site.hydrogenCountQuery !== undefined)) throw new StructureInputError("Resolve CTfile H-count query annotations before generating explicit hydrogen atoms.");
  const siteById = new Map(structure.sites.map((site) => [site.id, site]));
  const neighborRecords = new Map(structure.sites.map((site) => [site.id, [] as { site: AtomicSite; bondOrder: 1 | 2 | 3 }[]]));
  for (const connection of structure.connections ?? []) {
    const left = siteById.get(connection.atomA);
    const right = siteById.get(connection.atomB);
    if (!left || !right || left.id === right.id || (connection.bondOrder !== 1 && connection.bondOrder !== 2 && connection.bondOrder !== 3)) {
      throw new StructureInputError("Explicit hydrogen generation requires valid, typed single, double, or triple bonds only.");
    }
    neighborRecords.get(left.id)!.push({ site: right, bondOrder: connection.bondOrder });
    neighborRecords.get(right.id)!.push({ site: left, bondOrder: connection.bondOrder });
  }
  if (neighborRecords.size !== structure.sites.length || [...neighborRecords.values()].some((neighbors) => neighbors.length === 0)) {
    throw new StructureInputError("Explicit hydrogen generation requires every molecule site to belong to an explicitly connected component.");
  }
  const estimates = estimateImplicitHydrogenCounts(structure);
  if (estimates.size !== structure.sites.length) throw new StructureInputError("Explicit hydrogen generation supports only connected, neutral H/C/N/O/F sites without unsupported valence states.");

  const additions: AtomicSite[] = [];
  const newConnections: AtomConnection[] = [];
  const reservedIds = new Set(siteById.keys());
  const reservedLabels = new Set(structure.sites.map((site) => site.label));
  let serial = 1;
  for (const center of structure.sites) {
    const count = estimates.get(center.id)!;
    if (count === 0) continue;
    const bonded = neighborRecords.get(center.id)!.sort((left, right) => left.site.id.localeCompare(right.site.id));
    const vectors = bonded.map(({ site, bondOrder }) => ({
      vector: [site.position[0] - center.position[0], site.position[1] - center.position[1], site.position[2] - center.position[2]] as Vec3,
      bondOrder,
    }));
    const directions = localHydrogenDirections(center, vectors, count);
    if (directions.length !== count) throw new StructureInputError(`Atom ${center.label} produced an inconsistent number of hydrogen coordinates.`);
    const bondOrder = Math.max(...bonded.map((neighbor) => neighbor.bondOrder));
    const bondLength = center.element === "C" ? (bondOrder === 3 ? 1.06 : bondOrder === 2 ? 1.08 : 1.09)
      : center.element === "N" ? 1.01 : center.element === "O" ? 0.96 : 0.92;
    directions.forEach((direction, index) => {
      const id = `genH-${stableSiteHash(center.id)}-${index + 1}`;
      if (id.length > 200 || reservedIds.has(id)) throw new StructureInputError("Generated hydrogen identifiers collide with an existing atom identifier.");
      reservedIds.add(id);
      const position = addScaled(center.position, direction, bondLength);
      if (position.some((value) => !Number.isFinite(value) || Math.abs(value) > 1_000_000)) throw new StructureInputError("Generated hydrogen coordinates are outside the supported coordinate range.");
      let label = `H${serial}`;
      while (reservedLabels.has(label)) {
        serial += 1;
        label = `H${serial}`;
      }
      reservedLabels.add(label);
      serial += 1;
      const site: AtomicSite = {
        id,
        label,
        element: "H",
        position,
        ...(structure.cell ? { fractional: cartesianToFractional(position, structure.cell) } : {}),
      };
      additions.push(site);
      const [atomA, atomB] = center.id < id ? [center.id, id] : [id, center.id];
      newConnections.push({ atomA, atomB, bondOrder: 1 });
    });
  }
  if (!additions.length) throw new StructureInputError("This molecule has no implicit hydrogen sites to add.");
  if (structure.sites.length + additions.length > MAX_RENDER_SITES || (structure.connections?.length ?? 0) + newConnections.length > MAX_STRUCTURE_CONNECTIONS) {
    throw new StructureInputError("Explicit hydrogen generation would exceed the supported atom or connection limit.");
  }
  for (const generated of additions) {
    for (const existing of structure.sites) {
      if (Math.hypot(...generated.position.map((value, axis) => value - existing.position[axis]!) as unknown as Vec3) < MINIMUM_NONBONDED_DISTANCE) {
        throw new StructureInputError("Generated hydrogen coordinates overlap an existing atom; no atoms were added.");
      }
    }
  }
  for (let left = 0; left < additions.length; left += 1) {
    for (let right = left + 1; right < additions.length; right += 1) {
      if (Math.hypot(...additions[left]!.position.map((value, axis) => value - additions[right]!.position[axis]!) as unknown as Vec3) < MINIMUM_NONBONDED_DISTANCE) {
        throw new StructureInputError("Generated hydrogen coordinates overlap each other; no atoms were added.");
      }
    }
  }
  newConnections.sort((left, right) => left.atomA < right.atomA ? -1 : left.atomA > right.atomA ? 1 : left.atomB < right.atomB ? -1 : left.atomB > right.atomB ? 1 : 0);
  return { sites: additions, connections: newConnections };
}
