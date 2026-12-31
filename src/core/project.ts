import { isValidIsotopeMassNumber, normalizeElement } from "./elements";
import { applyStructureOperation, MAX_EDIT_OPERATIONS, normalizeMillerIndices, validateSupercellMatrix } from "./editing";
import { base64ToBytes } from "./sourceIntegrity";
import { cartesianToFractional, ensureInputSize, MAX_COORDINATE_MAGNITUDE_ANGSTROM, MAX_RENDER_SITES, MAX_STRUCTURE_CONNECTIONS, StructureInputError, validateSdfDataProperties, type AtomConnection, type AtomResidueIdentity, type AtomicSite, type Cell, type Mat3, type PolymerResidueIdentity, type StructureData, type StructureOperation, type Vec3 } from "./structure";

const PROJECT_FORMAT = "averyn-lattice-project";
const LEGACY_PROJECT_VERSION = 1;
const PREVIOUS_PROJECT_VERSION = 2;
const SDF_PROPERTIES_PROJECT_VERSION = 3;
const HCOUNT_QUERY_PROJECT_VERSION = 4;
const EXPLICIT_HYDROGEN_PROJECT_VERSION = 5;
const PROJECT_VERSION = 5;
/** Only written when the history needs it, so that other projects still open in earlier releases. */
const ORDERING_PROJECT_VERSION = 6;
const MAX_PROJECT_BYTES = 12 * 1024 * 1024;
const OPERATION_FIELDS: Readonly<Record<string, readonly string[]>> = {
  "set-cartesian-position": ["type", "siteId", "fromAngstrom", "toAngstrom"],
  "set-fractional-position": ["type", "siteId", "fromFractional", "toFractional"],
  "set-element": ["type", "siteId", "fromElement", "toElement", "fromLabel", "toLabel"],
  "add-site": ["type", "site", "index"],
  "remove-site": ["type", "site", "index", "removedConnections"],
  "add-explicit-hydrogens": ["type", "addedSites", "addedConnections", "index", "previousConnections"],
  "set-connection": ["type", "beforeConnection", "afterConnection", "connection", "connectedBefore", "connectedAfter"],
  "set-bond-order": ["type", "beforeConnection", "afterConnection"],
  "set-formal-charge": ["type", "siteId", "fromCharge", "toCharge"],
  "apply-engine-relaxed-geometry": ["type", "runId", "model", "optimizer", "converged", "steps", "finalEnergyEv", "finalMaxForceEvPerAngstrom", "previousSites", "finalSites"],
  "apply-engine-optimized-geometry": ["type", "runId", "model", "optimizer", "mode", "converged", "stopReason", "steps", "finalEnergyEv", "finalMaxGeneralizedForce", "acceptedNonConverged", "previousCell", "finalCell", "previousSites", "finalSites"],
  "translate-sites": ["type", "siteIds", "vectorAngstrom", "previousSites"],
  "rotate-sites": ["type", "siteIds", "axisUnit", "angleDegrees", "pivotAngstrom", "previousSites"],
  "duplicate-sites": ["type", "siteIds", "vectorAngstrom", "startIndex", "previousSites", "duplicatedSites", "previousConnections", "duplicatedConnections"],
  "keep-main-alternative": ["type", "removedIds", "completedIds", "previousSites", "previousConnections"],
  "make-supercell": ["type", "factors", "previousCell", "previousSites", "previousConnections"],
  "make-matrix-supercell": ["type", "matrix", "previousCell", "previousSites", "previousConnections"],
  "make-slab": ["type", "miller", "layers", "vacuumAngstrom", "previousCell", "previousSites", "previousMetadata", "previousConnections"],
  "make-slab-equivalent-layers": ["type", "miller", "layers", "vacuumPerSideAngstrom", "termination", "previousCell", "previousSites", "previousMetadata", "previousConnections"],
};

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new StructureInputError(`${label} must be an object.`);
  return value as Record<string, unknown>;
}

function assertOnlyFields(value: Record<string, unknown>, allowed: readonly string[], label: string): void {
  const unexpected = Object.keys(value).find((key) => !allowed.includes(key));
  if (unexpected !== undefined) throw new StructureInputError(`${label} contains unsupported field "${unexpected}".`);
}

function string(value: unknown, label: string, max = 200): string {
  if (typeof value !== "string" || value.length === 0 || value.length > max) throw new StructureInputError(`${label} must be a non-empty string of at most ${max} characters.`);
  return value;
}

function vec3(value: unknown, label: string): Vec3 {
  if (!Array.isArray(value) || value.length !== 3 || value.some((entry) => typeof entry !== "number" || !Number.isFinite(entry))) {
    throw new StructureInputError(`${label} must contain three finite numbers.`);
  }
  const parsed = value as unknown as Vec3;
  if (parsed.some((entry) => Math.abs(entry) > MAX_COORDINATE_MAGNITUDE_ANGSTROM)) throw new StructureInputError(`${label} exceeds the coordinate magnitude limit.`);
  return parsed;
}

function parseResidueIdentity(value: unknown, index: number): AtomResidueIdentity | undefined {
  if (value === undefined) return undefined;
  const raw = record(value, `Site ${index + 1} biomolecular identity`);
  const fields = [
    "authAtomId", "labelAtomId", "authCompId", "labelCompId", "authAsymId",
    "labelAsymId", "authSeqId", "labelSeqId", "insertionCode",
    "alternateLocation", "modelNumber", "entityId",
  ] as const;
  assertOnlyFields(raw, ["recordType", ...fields], `Site ${index + 1} biomolecular identity`);
  const parsed: { -readonly [Key in keyof AtomResidueIdentity]?: AtomResidueIdentity[Key] } = {};
  if (raw.recordType !== undefined) {
    if (raw.recordType !== "ATOM" && raw.recordType !== "HETATM") {
      throw new StructureInputError(`Site ${index + 1} biomolecular record type is invalid.`);
    }
    parsed.recordType = raw.recordType;
  }
  for (const field of fields) {
    const fieldValue = raw[field];
    if (fieldValue !== undefined) parsed[field] = string(fieldValue, `Site ${index + 1} ${field}`, 200);
  }
  return Object.keys(parsed).length ? parsed : undefined;
}

function parseCell(value: unknown): Cell | undefined {
  if (value === undefined) return undefined;
  const raw = record(value, "Project cell");
  assertOnlyFields(raw, ["vectors", "lengths", "angles", "volume"], "Project cell");
  const vectorsRaw = raw.vectors;
  if (!Array.isArray(vectorsRaw) || vectorsRaw.length !== 3) throw new StructureInputError("Project cell must contain three lattice vectors.");
  const vectors = vectorsRaw.map((vector, index) => vec3(vector, `Cell vector ${index + 1}`)) as unknown as Cell["vectors"];
  const lengths = vec3(raw.lengths, "Cell lengths");
  const angles = vec3(raw.angles, "Cell angles");
  const volume = raw.volume;
  const determinant = vectors[0][0] * (vectors[1][1] * vectors[2][2] - vectors[1][2] * vectors[2][1])
    - vectors[0][1] * (vectors[1][0] * vectors[2][2] - vectors[1][2] * vectors[2][0])
    + vectors[0][2] * (vectors[1][0] * vectors[2][1] - vectors[1][1] * vectors[2][0]);
  if (lengths.some((entry) => entry <= 0 || entry > MAX_COORDINATE_MAGNITUDE_ANGSTROM) || angles.some((entry) => entry <= 0 || entry >= 180)
    || typeof volume !== "number" || !Number.isFinite(volume) || volume <= 0 || Math.abs(Math.abs(determinant) - volume) > Math.max(1e-6, volume * 1e-6)) {
    throw new StructureInputError("Project cell geometry is invalid or internally inconsistent.");
  }
  const magnitude = (vector: Vec3) => Math.hypot(...vector);
  const dot = (left: Vec3, right: Vec3) => left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
  const measuredLengths = vectors.map(magnitude);
  const measuredAngles = [
    [vectors[1], vectors[2]], [vectors[0], vectors[2]], [vectors[0], vectors[1]],
  ].map(([left, right]) => Math.acos(Math.max(-1, Math.min(1, dot(left!, right!) / (magnitude(left!) * magnitude(right!))))) * 180 / Math.PI);
  if (measuredLengths.some((entry, index) => Math.abs(entry - lengths[index]!) > Math.max(1e-7, entry * 1e-7))
    || measuredAngles.some((entry, index) => Math.abs(entry - angles[index]!) > 1e-5)) {
    throw new StructureInputError("Project cell parameters do not match its lattice vectors.");
  }
  return { vectors, lengths, angles, volume };
}

function parseSite(value: unknown, index: number, projectVersion: number): AtomicSite {
  const raw = record(value, `Site ${index + 1}`);
  assertOnlyFields(raw, ["id", "label", "element", "position", "fractional", "occupancy", "formalCharge", "isotopeMassNumber", "hydrogenCountQuery", "residue"], `Site ${index + 1}`);
  const element = normalizeElement(string(raw.element, `Site ${index + 1} element`, 3));
  if (!element) throw new StructureInputError(`Site ${index + 1} has an unsupported element symbol.`);
  const occupancy = raw.occupancy;
  // Not limited to 0–1: some published CIF files go slightly over, and are kept as they are.
  if (occupancy !== undefined && (typeof occupancy !== "number" || !Number.isFinite(occupancy))) {
    throw new StructureInputError(`Site ${index + 1} occupancy must be a finite number.`);
  }
  const formalCharge = raw.formalCharge;
  if (formalCharge !== undefined && (typeof formalCharge !== "number" || !Number.isSafeInteger(formalCharge) || Math.abs(formalCharge) > 15)) {
    throw new StructureInputError(`Site ${index + 1} formal charge is invalid.`);
  }
  const isotopeMassNumber = raw.isotopeMassNumber;
  if (isotopeMassNumber !== undefined && !isValidIsotopeMassNumber(element, isotopeMassNumber)) {
    throw new StructureInputError(`Site ${index + 1} isotope mass number is invalid for element ${element}.`);
  }
  const hydrogenCountQuery = raw.hydrogenCountQuery;
  if (hydrogenCountQuery !== undefined && projectVersion < HCOUNT_QUERY_PROJECT_VERSION) {
    throw new StructureInputError(`Site ${index + 1} hydrogen-count query requires project schema version ${HCOUNT_QUERY_PROJECT_VERSION}.`);
  }
  if (hydrogenCountQuery !== undefined && (typeof hydrogenCountQuery !== "number" || !Number.isSafeInteger(hydrogenCountQuery) || hydrogenCountQuery < 0 || hydrogenCountQuery > 4)) {
    throw new StructureInputError(`Site ${index + 1} hydrogen-count query must be an integer from H0 to H4.`);
  }
  const residue = parseResidueIdentity(raw.residue, index);
  return {
    id: string(raw.id, `Site ${index + 1} id`),
    label: string(raw.label, `Site ${index + 1} label`),
    element,
    position: vec3(raw.position, `Site ${index + 1} position`),
    ...(raw.fractional === undefined ? {} : { fractional: vec3(raw.fractional, `Site ${index + 1} fractional coordinates`) }),
    ...(occupancy === undefined ? {} : { occupancy }),
    ...(formalCharge === undefined || formalCharge === 0 ? {} : { formalCharge }),
    ...(isotopeMassNumber === undefined ? {} : { isotopeMassNumber }),
    ...(hydrogenCountQuery === undefined ? {} : { hydrogenCountQuery: hydrogenCountQuery as 0 | 1 | 2 | 3 | 4 }),
    ...(residue ? { residue } : {}),
  };
}

function parseConnections(value: unknown, description: string): AtomConnection[] {
  if (!Array.isArray(value) || value.length > MAX_STRUCTURE_CONNECTIONS) throw new StructureInputError(`${description} are invalid or exceed the connection limit.`);
  const seen = new Set<string>();
  return value.map((entry, index) => {
    const raw = record(entry, `${description} ${index + 1}`);
    assertOnlyFields(raw, ["atomA", "atomB", "bondOrder"], `${description} ${index + 1}`);
    const atomA = string(raw.atomA, `${description} endpoint`, 200);
    const atomB = string(raw.atomB, `${description} endpoint`, 200);
    const key = `${atomA}\u0000${atomB}`;
    if (atomA >= atomB || seen.has(key)) throw new StructureInputError(`${description} must be unique, canonically ordered pairs of distinct sites.`);
    seen.add(key);
    const bondOrder = raw.bondOrder;
    if (bondOrder !== undefined && (typeof bondOrder !== "number" || !Number.isSafeInteger(bondOrder) || bondOrder < 1 || bondOrder > 4)) throw new StructureInputError(`${description} ${index + 1} has an unsupported explicit bond order.`);
    return { atomA, atomB, ...(bondOrder === undefined ? {} : { bondOrder: bondOrder as 1 | 2 | 3 | 4 }) };
  }).sort((left, right) => left.atomA < right.atomA ? -1 : left.atomA > right.atomA ? 1 : left.atomB < right.atomB ? -1 : left.atomB > right.atomB ? 1 : 0);
}

function parseOperation(value: unknown, index: number, projectVersion: number): StructureOperation {
  const raw = record(value, `Operation ${index + 1}`);
  const legacyConnectionFields = raw.type === "set-connection"
    && ["connection", "connectedBefore", "connectedAfter"].some((key) => Object.hasOwn(raw, key));
  const allowedFields = raw.type === "set-connection" && legacyConnectionFields
    ? ["type", "connection", "connectedBefore", "connectedAfter"]
    : typeof raw.type === "string" ? OPERATION_FIELDS[raw.type] : undefined;
  if (!allowedFields) throw new StructureInputError(`Operation ${index + 1} has an unsupported type.`);
  assertOnlyFields(raw, allowedFields, `Operation ${index + 1}`);
  const parseVersionedSite = (site: unknown, siteIndex: number) => parseSite(site, siteIndex, projectVersion);
  if (raw.type === "set-cartesian-position") return {
    type: raw.type,
    siteId: string(raw.siteId, `Operation ${index + 1} site id`),
    fromAngstrom: vec3(raw.fromAngstrom, `Operation ${index + 1} start position`),
    toAngstrom: vec3(raw.toAngstrom, `Operation ${index + 1} final position`),
  };
  if (raw.type === "set-fractional-position") return {
    type: raw.type,
    siteId: string(raw.siteId, `Operation ${index + 1} site id`),
    fromFractional: vec3(raw.fromFractional, `Operation ${index + 1} start fractional coordinates`),
    toFractional: vec3(raw.toFractional, `Operation ${index + 1} final fractional coordinates`),
  };
  if (raw.type === "set-element") {
    const fromElementRaw = string(raw.fromElement, `Operation ${index + 1} previous element`, 3);
    const toElementRaw = string(raw.toElement, `Operation ${index + 1} new element`, 3);
    const fromElement = normalizeElement(fromElementRaw);
    const toElement = normalizeElement(toElementRaw);
    if (!fromElement || !toElement || fromElement !== fromElementRaw || toElement !== toElementRaw) throw new StructureInputError(`Operation ${index + 1} contains an unsupported element.`);
    return {
      type: raw.type,
      siteId: string(raw.siteId, `Operation ${index + 1} site id`),
      fromElement,
      toElement,
      fromLabel: string(raw.fromLabel, `Operation ${index + 1} previous label`),
      toLabel: string(raw.toLabel, `Operation ${index + 1} new label`),
    };
  }
  if (raw.type === "add-site" || raw.type === "remove-site") {
    const operationSite = parseVersionedSite(raw.site, index);
    const operationIndex = raw.index;
    if (typeof operationIndex !== "number" || !Number.isSafeInteger(operationIndex) || operationIndex < 0 || operationIndex >= MAX_RENDER_SITES) {
      throw new StructureInputError(`Operation ${index + 1} has an invalid site index.`);
    }
    if (raw.type === "add-site") return { type: raw.type, site: operationSite, index: operationIndex };
    const removedConnections = parseConnections(raw.removedConnections ?? [], `Operation ${index + 1} removed connections`);
    return { type: raw.type, site: operationSite, index: operationIndex, removedConnections };
  }
  if (raw.type === "add-explicit-hydrogens") {
    if (projectVersion < EXPLICIT_HYDROGEN_PROJECT_VERSION) {
      throw new StructureInputError(`Operation ${index + 1} requires project schema version ${EXPLICIT_HYDROGEN_PROJECT_VERSION}.`);
    }
    if (!Array.isArray(raw.addedSites) || raw.addedSites.length < 1 || raw.addedSites.length > MAX_RENDER_SITES) {
      throw new StructureInputError(`Operation ${index + 1} has an invalid explicit-hydrogen site list.`);
    }
    const addedSites = raw.addedSites.map((site, siteIndex) => parseVersionedSite(site, siteIndex));
    const addedConnections = parseConnections(raw.addedConnections, `Operation ${index + 1} added hydrogen bonds`);
    const previousConnections = parseConnections(raw.previousConnections, `Operation ${index + 1} previous connections`);
    const operationIndex = raw.index;
    if (typeof operationIndex !== "number" || !Number.isSafeInteger(operationIndex) || operationIndex < 0 || operationIndex > MAX_RENDER_SITES) {
      throw new StructureInputError(`Operation ${index + 1} has an invalid explicit-hydrogen insertion index.`);
    }
    return { type: raw.type, addedSites, addedConnections, index: operationIndex, previousConnections };
  }
  if (raw.type === "set-connection") {
    if (raw.beforeConnection === undefined && raw.afterConnection === undefined && raw.connection !== undefined) {
      const parsed = parseConnections([raw.connection], `Operation ${index + 1} connection`)[0]!;
      if (typeof raw.connectedBefore !== "boolean" || typeof raw.connectedAfter !== "boolean" || raw.connectedBefore === raw.connectedAfter) throw new StructureInputError(`Operation ${index + 1} has invalid connection state.`);
      return { type: raw.type, ...(raw.connectedBefore ? { beforeConnection: parsed } : {}), ...(raw.connectedAfter ? { afterConnection: parsed } : {}) };
    }
    const beforeConnection = raw.beforeConnection === undefined ? undefined : parseConnections([raw.beforeConnection], `Operation ${index + 1} previous connection`)[0]!;
    const afterConnection = raw.afterConnection === undefined ? undefined : parseConnections([raw.afterConnection], `Operation ${index + 1} new connection`)[0]!;
    if ((beforeConnection === undefined) === (afterConnection === undefined) || (beforeConnection && afterConnection && (beforeConnection.atomA !== afterConnection.atomA || beforeConnection.atomB !== afterConnection.atomB))) throw new StructureInputError(`Operation ${index + 1} has invalid connection snapshots.`);
    return { type: raw.type, ...(beforeConnection ? { beforeConnection } : {}), ...(afterConnection ? { afterConnection } : {}) };
  }
  if (raw.type === "set-bond-order") {
    const beforeConnection = parseConnections([raw.beforeConnection], `Operation ${index + 1} previous bond`)[0]!;
    const afterConnection = parseConnections([raw.afterConnection], `Operation ${index + 1} new bond`)[0]!;
    if (beforeConnection.atomA !== afterConnection.atomA || beforeConnection.atomB !== afterConnection.atomB
      || beforeConnection.bondOrder === undefined || afterConnection.bondOrder === undefined || beforeConnection.bondOrder === afterConnection.bondOrder) throw new StructureInputError(`Operation ${index + 1} has invalid bond-order snapshots.`);
    return { type: raw.type, beforeConnection, afterConnection };
  }
  if (raw.type === "set-formal-charge") {
    const siteId = string(raw.siteId, `Operation ${index + 1} site id`);
    const fromCharge = raw.fromCharge;
    const toCharge = raw.toCharge;
    if ([fromCharge, toCharge].some((charge) => charge !== undefined && (typeof charge !== "number" || !Number.isSafeInteger(charge) || Math.abs(charge) > 15))
      || (fromCharge ?? 0) === (toCharge ?? 0)) throw new StructureInputError(`Operation ${index + 1} has invalid formal-charge snapshots.`);
    return { type: raw.type, siteId, ...(fromCharge === undefined || fromCharge === 0 ? {} : { fromCharge: fromCharge as number }), ...(toCharge === undefined || toCharge === 0 ? {} : { toCharge: toCharge as number }) };
  }
  if (raw.type === "apply-engine-relaxed-geometry") {
    const runId = string(raw.runId, `Operation ${index + 1} engine run ID`);
    const model = string(raw.model, `Operation ${index + 1} engine model`);
    const optimizer = string(raw.optimizer, `Operation ${index + 1} optimizer`);
    const converged = raw.converged;
    const steps = raw.steps;
    const finalEnergyEv = raw.finalEnergyEv;
    const finalMaxForceEvPerAngstrom = raw.finalMaxForceEvPerAngstrom;
    if (typeof converged !== "boolean" || typeof steps !== "number" || !Number.isSafeInteger(steps) || steps < 0 || steps > 100
      || typeof finalEnergyEv !== "number" || !Number.isFinite(finalEnergyEv)
      || typeof finalMaxForceEvPerAngstrom !== "number" || !Number.isFinite(finalMaxForceEvPerAngstrom) || finalMaxForceEvPerAngstrom < 0
      || !Array.isArray(raw.previousSites) || !Array.isArray(raw.finalSites) || raw.previousSites.length < 1
      || raw.previousSites.length !== raw.finalSites.length || raw.previousSites.length > MAX_RENDER_SITES) {
      throw new StructureInputError(`Operation ${index + 1} has invalid engine-relaxation metadata or snapshots.`);
    }
    const previousSites = raw.previousSites.map(parseVersionedSite);
    const finalSites = raw.finalSites.map(parseVersionedSite);
    if (previousSites.some((site, siteIndex) => {
      const finalSite = finalSites[siteIndex];
      return !finalSite || site.id !== finalSite.id || site.label !== finalSite.label || site.element !== finalSite.element
        || JSON.stringify(site.occupancy) !== JSON.stringify(finalSite.occupancy)
        || JSON.stringify(site.formalCharge) !== JSON.stringify(finalSite.formalCharge)
        || JSON.stringify(site.isotopeMassNumber) !== JSON.stringify(finalSite.isotopeMassNumber)
        || JSON.stringify(site.residue) !== JSON.stringify(finalSite.residue);
    })) {
      throw new StructureInputError(`Operation ${index + 1} changes atom identity or metadata during engine relaxation.`);
    }
    return { type: raw.type, runId, model, optimizer, converged, steps, finalEnergyEv, finalMaxForceEvPerAngstrom, previousSites, finalSites };
  }
  if (raw.type === "apply-engine-optimized-geometry") {
    const runId = string(raw.runId, `Operation ${index + 1} engine run ID`);
    const model = string(raw.model, `Operation ${index + 1} engine model`);
    const optimizer = string(raw.optimizer, `Operation ${index + 1} optimizer`);
    const mode = raw.mode;
    const stopReason = raw.stopReason;
    const converged = raw.converged;
    const acceptedNonConverged = raw.acceptedNonConverged;
    const steps = raw.steps;
    const finalEnergyEv = raw.finalEnergyEv;
    const finalMaxGeneralizedForce = raw.finalMaxGeneralizedForce;
    if (!["positions", "cell", "joint"].includes(mode as string) || !["fmax_reached", "max_steps_reached"].includes(stopReason as string)
      || typeof converged !== "boolean" || typeof acceptedNonConverged !== "boolean" || converged !== (stopReason === "fmax_reached")
      || (!converged && !acceptedNonConverged)
      || typeof steps !== "number" || !Number.isSafeInteger(steps) || steps < 0 || steps > 100
      || typeof finalEnergyEv !== "number" || !Number.isFinite(finalEnergyEv)
      || typeof finalMaxGeneralizedForce !== "number" || !Number.isFinite(finalMaxGeneralizedForce) || finalMaxGeneralizedForce < 0
      || !Array.isArray(raw.previousSites) || !Array.isArray(raw.finalSites) || raw.previousSites.length < 1
      || raw.previousSites.length !== raw.finalSites.length || raw.previousSites.length > MAX_RENDER_SITES) {
      throw new StructureInputError(`Operation ${index + 1} has invalid engine-optimization metadata or snapshots.`);
    }
    const previousCell = parseCell(raw.previousCell);
    const finalCell = parseCell(raw.finalCell);
    if (!previousCell || !finalCell) throw new StructureInputError(`Operation ${index + 1} is missing its engine-optimization cells.`);
    const previousSites = raw.previousSites.map(parseVersionedSite);
    const finalSites = raw.finalSites.map(parseVersionedSite);
    return {
      type: raw.type,
      runId,
      model,
      optimizer,
      mode: mode as "positions" | "cell" | "joint",
      converged,
      stopReason: stopReason as "fmax_reached" | "max_steps_reached",
      steps,
      finalEnergyEv,
      finalMaxGeneralizedForce,
      acceptedNonConverged,
      previousCell,
      finalCell,
      previousSites,
      finalSites,
    };
  }
  if (raw.type === "translate-sites") {
    if (!Array.isArray(raw.siteIds) || raw.siteIds.length < 1 || raw.siteIds.length > MAX_RENDER_SITES
      || raw.siteIds.some((id) => typeof id !== "string" || id.length < 1 || id.length > 200)) {
      throw new StructureInputError(`Operation ${index + 1} has an invalid group-translation site selection.`);
    }
    const siteIds = raw.siteIds as string[];
    if (new Set(siteIds).size !== siteIds.length || !Array.isArray(raw.previousSites) || raw.previousSites.length !== siteIds.length) {
      throw new StructureInputError(`Operation ${index + 1} has an invalid group-translation snapshot.`);
    }
    const previousSites = raw.previousSites.map(parseVersionedSite);
    if (previousSites.some((site, siteIndex) => site.id !== siteIds[siteIndex])) throw new StructureInputError(`Operation ${index + 1} group-translation IDs do not match their snapshots.`);
    const rawVector = raw.vectorAngstrom;
    if (!Array.isArray(rawVector) || rawVector.length !== 3 || rawVector.some((value) => typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > 2 * MAX_COORDINATE_MAGNITUDE_ANGSTROM)) {
      throw new StructureInputError(`Operation ${index + 1} has an invalid translation vector.`);
    }
    const vectorAngstrom = rawVector as unknown as Vec3;
    if (vectorAngstrom.every((value) => value === 0)) throw new StructureInputError(`Operation ${index + 1} has a zero translation vector.`);
    return { type: raw.type, siteIds, vectorAngstrom, previousSites };
  }
  if (raw.type === "rotate-sites") {
    if (!Array.isArray(raw.siteIds) || raw.siteIds.length < 1 || raw.siteIds.length > MAX_RENDER_SITES
      || raw.siteIds.some((id) => typeof id !== "string" || id.length < 1 || id.length > 200)) {
      throw new StructureInputError(`Operation ${index + 1} has an invalid group-rotation site selection.`);
    }
    const siteIds = raw.siteIds as string[];
    if (new Set(siteIds).size !== siteIds.length || !Array.isArray(raw.previousSites) || raw.previousSites.length !== siteIds.length) {
      throw new StructureInputError(`Operation ${index + 1} has an invalid group-rotation snapshot.`);
    }
    const previousSites = raw.previousSites.map(parseVersionedSite);
    if (previousSites.some((site, siteIndex) => site.id !== siteIds[siteIndex])) throw new StructureInputError(`Operation ${index + 1} group-rotation IDs do not match their snapshots.`);
    const axisUnit = vec3(raw.axisUnit, `Operation ${index + 1} rotation axis`);
    if (axisUnit.some((value) => Math.abs(value) > 1) || Math.abs(Math.hypot(...axisUnit) - 1) > 1e-12) throw new StructureInputError(`Operation ${index + 1} rotation axis must be a unit vector.`);
    const angleDegrees = raw.angleDegrees;
    if (typeof angleDegrees !== "number" || !Number.isFinite(angleDegrees) || angleDegrees === 0 || Math.abs(angleDegrees) > 360) throw new StructureInputError(`Operation ${index + 1} has an invalid rotation angle.`);
    const pivotAngstrom = vec3(raw.pivotAngstrom, `Operation ${index + 1} rotation pivot`);
    if (pivotAngstrom.some((value) => Math.abs(value) > MAX_COORDINATE_MAGNITUDE_ANGSTROM)) throw new StructureInputError(`Operation ${index + 1} rotation pivot is out of bounds.`);
    return { type: raw.type, siteIds, axisUnit, angleDegrees, pivotAngstrom, previousSites };
  }
  if (raw.type === "duplicate-sites") {
    if (!Array.isArray(raw.siteIds) || raw.siteIds.length < 1 || raw.siteIds.length > MAX_RENDER_SITES
      || raw.siteIds.some((id) => typeof id !== "string" || id.length < 1 || id.length > 200)) {
      throw new StructureInputError(`Operation ${index + 1} has an invalid group-duplication site selection.`);
    }
    const siteIds = raw.siteIds as string[];
    const startIndex = raw.startIndex;
    if (new Set(siteIds).size !== siteIds.length || !Number.isSafeInteger(startIndex) || typeof startIndex !== "number" || startIndex < 0 || startIndex > MAX_RENDER_SITES
      || !Array.isArray(raw.previousSites) || raw.previousSites.length !== siteIds.length
      || !Array.isArray(raw.duplicatedSites) || raw.duplicatedSites.length !== siteIds.length) {
      throw new StructureInputError(`Operation ${index + 1} has invalid group-duplication snapshots or insertion index.`);
    }
    const previousSites = raw.previousSites.map(parseVersionedSite);
    const duplicatedSites = raw.duplicatedSites.map(parseVersionedSite);
    if (previousSites.some((site, siteIndex) => site.id !== siteIds[siteIndex])
      || duplicatedSites.some((site) => siteIds.includes(site.id))
      || new Set(duplicatedSites.map((site) => site.id)).size !== duplicatedSites.length) {
      throw new StructureInputError(`Operation ${index + 1} group-duplication IDs do not match their snapshots.`);
    }
    const rawVector = raw.vectorAngstrom;
    if (!Array.isArray(rawVector) || rawVector.length !== 3 || rawVector.some((value) => typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > 2 * MAX_COORDINATE_MAGNITUDE_ANGSTROM)
      || rawVector.every((value) => value === 0)) {
      throw new StructureInputError(`Operation ${index + 1} has an invalid Cartesian duplication offset.`);
    }
    const duplicatedConnections = parseConnections(raw.duplicatedConnections, `Operation ${index + 1} duplicated connections`);
    const previousConnections = raw.previousConnections === undefined ? undefined : parseConnections(raw.previousConnections, `Operation ${index + 1} previous connections`);
    return { type: raw.type, siteIds, vectorAngstrom: rawVector as unknown as Vec3, startIndex, previousSites, duplicatedSites, ...(previousConnections === undefined ? {} : { previousConnections }), duplicatedConnections };
  }
  if (raw.type === "keep-main-alternative") {
    if (projectVersion < ORDERING_PROJECT_VERSION) throw new StructureInputError(`Operation ${index + 1} requires project schema version ${ORDERING_PROJECT_VERSION}.`);
    const ids = (value: unknown, label: string) => {
      if (!Array.isArray(value) || value.length > MAX_RENDER_SITES) throw new StructureInputError(`Operation ${index + 1} has an invalid list of ${label} atoms.`);
      return value.map((id) => string(id, `Operation ${index + 1} ${label} atom`));
    };
    if (!Array.isArray(raw.previousSites) || raw.previousSites.length < 1 || raw.previousSites.length > MAX_RENDER_SITES) throw new StructureInputError(`Operation ${index + 1} has an invalid source snapshot.`);
    const previousSites = raw.previousSites.map(parseVersionedSite);
    if (new Set(previousSites.map((site) => site.id)).size !== previousSites.length) throw new StructureInputError(`Operation ${index + 1} source snapshot contains duplicate site identifiers.`);
    const previousConnections = raw.previousConnections === undefined ? undefined : parseConnections(raw.previousConnections, `Operation ${index + 1} source connections`);
    return { type: raw.type, removedIds: ids(raw.removedIds, "removed"), completedIds: ids(raw.completedIds, "completed"), previousSites, ...(previousConnections === undefined ? {} : { previousConnections }) };
  }
  if (raw.type === "make-supercell") {
    const factors = vec3(raw.factors, `Operation ${index + 1} replication factors`);
    if (factors.some((factor) => !Number.isSafeInteger(factor) || factor < 1) || factors[0] * factors[1] * factors[2] <= 1) {
      throw new StructureInputError(`Operation ${index + 1} has invalid supercell replication factors.`);
    }
    const previousCell = parseCell(raw.previousCell);
    if (!previousCell || !Array.isArray(raw.previousSites) || raw.previousSites.length < 1 || raw.previousSites.length > MAX_RENDER_SITES) {
      throw new StructureInputError(`Operation ${index + 1} has an invalid supercell source snapshot.`);
    }
    const previousSites = raw.previousSites.map(parseVersionedSite);
    if (new Set(previousSites.map((site) => site.id)).size !== previousSites.length) throw new StructureInputError(`Operation ${index + 1} source snapshot contains duplicate site identifiers.`);
    const previousConnections = raw.previousConnections === undefined ? undefined : parseConnections(raw.previousConnections, `Operation ${index + 1} source connections`);
    return { type: raw.type, factors, previousCell, previousSites, ...(previousConnections === undefined ? {} : { previousConnections }) };
  }
  if (raw.type === "make-matrix-supercell") {
    if (!Array.isArray(raw.matrix) || raw.matrix.length !== 3) throw new StructureInputError(`Operation ${index + 1} has an invalid supercell matrix.`);
    const matrix = raw.matrix.map((row, rowIndex) => vec3(row, `Operation ${index + 1} matrix row ${rowIndex + 1}`)) as unknown as Mat3;
    validateSupercellMatrix(matrix);
    const previousCell = parseCell(raw.previousCell);
    if (!previousCell || !Array.isArray(raw.previousSites) || raw.previousSites.length < 1 || raw.previousSites.length > MAX_RENDER_SITES) {
      throw new StructureInputError(`Operation ${index + 1} has an invalid matrix-supercell source snapshot.`);
    }
    const previousSites = raw.previousSites.map(parseVersionedSite);
    if (new Set(previousSites.map((site) => site.id)).size !== previousSites.length) throw new StructureInputError(`Operation ${index + 1} source snapshot contains duplicate site identifiers.`);
    const previousConnections = raw.previousConnections === undefined ? undefined : parseConnections(raw.previousConnections, `Operation ${index + 1} source connections`);
    return { type: raw.type, matrix, previousCell, previousSites, ...(previousConnections === undefined ? {} : { previousConnections }) };
  }
  if (raw.type === "make-slab" || raw.type === "make-slab-equivalent-layers") {
    if (raw.type === "make-slab-equivalent-layers" && projectVersion < PREVIOUS_PROJECT_VERSION) {
      throw new StructureInputError(`Operation ${index + 1} requires project schema version ${PREVIOUS_PROJECT_VERSION}.`);
    }
    const miller = vec3(raw.miller, `Operation ${index + 1} Miller indices`);
    const normalizedMiller = normalizeMillerIndices(miller);
    if (normalizedMiller.some((value, axis) => value !== miller[axis])) throw new StructureInputError(`Operation ${index + 1} Miller indices are not canonical.`);
    const layers = raw.layers;
    const vacuumAngstrom = raw.type === "make-slab" ? raw.vacuumAngstrom : raw.vacuumPerSideAngstrom;
    if (typeof layers !== "number" || !Number.isSafeInteger(layers) || layers < 1 || layers > 128
      || typeof vacuumAngstrom !== "number" || !Number.isFinite(vacuumAngstrom) || vacuumAngstrom < 1 || vacuumAngstrom > 100) {
      throw new StructureInputError(`Operation ${index + 1} has invalid ${raw.type === "make-slab" ? "legacy Miller-cell repeats or total vacuum" : "equivalent layers or per-side vacuum"}.`);
    }
    const termination = raw.type === "make-slab" ? undefined : raw.termination;
    if (termination !== undefined && (typeof termination !== "number" || !Number.isSafeInteger(termination) || termination < 1 || termination >= MAX_RENDER_SITES)) {
      throw new StructureInputError(`Operation ${index + 1} has an invalid slab termination.`);
    }
    const previousCell = parseCell(raw.previousCell);
    if (!previousCell || !Array.isArray(raw.previousSites) || raw.previousSites.length < 1 || raw.previousSites.length > MAX_RENDER_SITES) {
      throw new StructureInputError(`Operation ${index + 1} has an invalid slab source snapshot.`);
    }
    const previousSites = raw.previousSites.map(parseVersionedSite);
    if (new Set(previousSites.map((site) => site.id)).size !== previousSites.length) throw new StructureInputError(`Operation ${index + 1} source snapshot contains duplicate site identifiers.`);
    const previousConnections = raw.previousConnections === undefined ? undefined : parseConnections(raw.previousConnections, `Operation ${index + 1} source connections`);
    const previousMetadata = record(raw.previousMetadata, `Operation ${index + 1} source metadata`);
    if (Object.values(previousMetadata).some((value) => typeof value !== "string" || value.length > 2_000)) throw new StructureInputError(`Operation ${index + 1} source metadata is invalid.`);
    const snapshot = { miller, layers, previousCell, previousSites, previousMetadata: previousMetadata as Record<string, string>, ...(previousConnections === undefined ? {} : { previousConnections }) };
    return raw.type === "make-slab"
      ? { type: "make-slab", ...snapshot, vacuumAngstrom: vacuumAngstrom as number }
      : { type: "make-slab-equivalent-layers", ...snapshot, vacuumPerSideAngstrom: vacuumAngstrom as number, ...(termination === undefined ? {} : { termination }) };
  }
  throw new StructureInputError(`Operation ${index + 1} has an unsupported type.`);
}

export function serializeProject(structure: StructureData): string {
  if ((structure.operations?.length ?? 0) > MAX_EDIT_OPERATIONS) throw new StructureInputError(`Project history is limited to ${MAX_EDIT_OPERATIONS} operations.`);
  const serialized = JSON.stringify({
    format: PROJECT_FORMAT,
    schemaVersion: structure.operations?.some(({ type }) => type === "keep-main-alternative") ? ORDERING_PROJECT_VERSION : PROJECT_VERSION,
    structure: { ...structure, operations: structure.operations ?? [] },
  }, null, 2);
  if (new TextEncoder().encode(serialized).byteLength > MAX_PROJECT_BYTES) throw new StructureInputError("Project exceeds the 12 MiB save limit.");
  return serialized;
}

export function parseProject(text: string): StructureData {
  if (new TextEncoder().encode(text).byteLength > MAX_PROJECT_BYTES) throw new StructureInputError("Project exceeds the 12 MiB safety limit.");
  let rawProject: unknown;
  try { rawProject = JSON.parse(text); }
  catch { throw new StructureInputError("Project file is not valid JSON."); }
  const project = record(rawProject, "Project file");
  assertOnlyFields(project, ["format", "schemaVersion", "structure"], "Project file");
  if (project.format !== PROJECT_FORMAT || ![LEGACY_PROJECT_VERSION, PREVIOUS_PROJECT_VERSION, SDF_PROPERTIES_PROJECT_VERSION, HCOUNT_QUERY_PROJECT_VERSION, PROJECT_VERSION, ORDERING_PROJECT_VERSION].includes(project.schemaVersion as number)) {
    throw new StructureInputError("Project format or schema version is unsupported.");
  }
  const raw = record(project.structure, "Project structure");
  assertOnlyFields(raw, ["name", "filename", "format", "sourceText", "sourceBytesBase64", "sites", "polymerResidues", "connections", "sdProperties", "cell", "pbc", "warnings", "metadata", "operations"], "Project structure");
  if (raw.format !== "cif" && raw.format !== "xyz" && raw.format !== "extxyz" && raw.format !== "poscar" && raw.format !== "pdb" && raw.format !== "mol" && raw.format !== "sdf") throw new StructureInputError("Project source format is unsupported.");
  const sourceText = string(raw.sourceText, "Original source text", MAX_PROJECT_BYTES);
  ensureInputSize(sourceText);
  const sourceBytesBase64 = raw.sourceBytesBase64 === undefined ? undefined : string(raw.sourceBytesBase64, "Original source bytes", 8 * 1024 * 1024);
  if (sourceBytesBase64 !== undefined) {
    const decodedSource = new TextDecoder("utf-8", { fatal: true }).decode(base64ToBytes(sourceBytesBase64));
    if (decodedSource !== sourceText) throw new StructureInputError("Original source bytes do not match the retained UTF-8 source text.");
  }
  if ((project.schemaVersion as number) < SDF_PROPERTIES_PROJECT_VERSION && raw.sdProperties !== undefined) throw new StructureInputError(`SDF data properties require project schema version ${SDF_PROPERTIES_PROJECT_VERSION}.`);
  const sdProperties = validateSdfDataProperties(raw.sdProperties);
  if (sdProperties?.length && raw.format !== "sdf") throw new StructureInputError("SDF data properties are valid only for an SDF source structure.");
  if (!Array.isArray(raw.sites) || raw.sites.length < 1 || raw.sites.length > 5_000) throw new StructureInputError("Project must contain between 1 and 5,000 sites.");
  const sites = raw.sites.map((site, index) => parseSite(site, index, project.schemaVersion as number));
  if (new Set(sites.map((site) => site.id)).size !== sites.length) throw new StructureInputError("Project contains duplicate site identifiers.");
  if (sites.some((site) => site.hydrogenCountQuery !== undefined) && raw.format !== "mol" && raw.format !== "sdf") {
    throw new StructureInputError("CTfile H-count query annotations are valid only on MOL/SDF source structures.");
  }
  const connections = raw.connections === undefined ? undefined : parseConnections(raw.connections, "Project connections");
  let polymerResidues: PolymerResidueIdentity[] | undefined;
  if (raw.polymerResidues !== undefined) {
    if (!Array.isArray(raw.polymerResidues) || raw.polymerResidues.length > 100_000) throw new StructureInputError("Project polymer sequence is invalid or exceeds 100,000 residues.");
    polymerResidues = raw.polymerResidues.map((entry, index) => {
      const identity = record(entry, `Project polymer residue ${index + 1}`);
      assertOnlyFields(identity, ["labelAsymId", "labelSeqId", "componentId", "source", "entityId", "authAsymId", "authSeqId", "insertionCode"], `Project polymer residue ${index + 1}`);
      const labelAsymId = string(identity.labelAsymId, "Polymer label chain", 256);
      const labelSeqId = string(identity.labelSeqId, "Polymer sequence position", 256);
      const componentId = string(identity.componentId, "Polymer component", 32);
      if (identity.source !== undefined && identity.source !== "pdb-seqres") throw new StructureInputError("Polymer sequence source is unsupported.");
      for (const key of ["entityId", "authAsymId", "authSeqId", "insertionCode"] as const) {
        if (identity[key] !== undefined && (typeof identity[key] !== "string" || identity[key].length > 256)) throw new StructureInputError(`Polymer ${key} is invalid.`);
      }
      return { labelAsymId, labelSeqId, componentId,
        ...(identity.source ? { source: "pdb-seqres" as const } : {}),
        ...(identity.entityId ? { entityId: identity.entityId as string } : {}),
        ...(identity.authAsymId ? { authAsymId: identity.authAsymId as string } : {}),
        ...(identity.authSeqId ? { authSeqId: identity.authSeqId as string } : {}),
        ...(identity.insertionCode ? { insertionCode: identity.insertionCode as string } : {}),
      };
    });
  }
  if (connections?.some((connection) => !sites.some((site) => site.id === connection.atomA) || !sites.some((site) => site.id === connection.atomB))) throw new StructureInputError("Project connection refers to a site that does not exist.");
  const cell = parseCell(raw.cell);
  for (const site of sites) {
    if (site.fractional && (!cell || cartesianToFractional(site.position, cell).some((value, axis) => Math.abs(value - site.fractional![axis]!) > 1e-6))) {
      throw new StructureInputError(`Project site ${site.label} has inconsistent Cartesian and fractional coordinates.`);
    }
  }
  const warnings = raw.warnings;
  if (!Array.isArray(warnings) || warnings.some((entry) => typeof entry !== "string" || entry.length > 2_000)) throw new StructureInputError("Project warnings are invalid.");
  const metadata = record(raw.metadata, "Project metadata");
  if (Object.values(metadata).some((entry) => typeof entry !== "string" || entry.length > 2_000)) throw new StructureInputError("Project metadata values must be strings of at most 2,000 characters.");
  const pbc = raw.pbc;
  if (!Array.isArray(pbc) || pbc.length !== 3 || pbc.some((entry) => typeof entry !== "boolean")) throw new StructureInputError("Project periodicity flags must be three booleans.");
  if (!cell && pbc.some(Boolean)) throw new StructureInputError("Periodic project structures require a cell.");
  const operationsRaw = raw.operations ?? [];
  if (!Array.isArray(operationsRaw) || operationsRaw.length > MAX_EDIT_OPERATIONS) throw new StructureInputError(`Project operation history exceeds the ${MAX_EDIT_OPERATIONS}-operation limit.`);
  const operations = operationsRaw.map((operation, index) => parseOperation(operation, index, project.schemaVersion as number));
  const reopened: StructureData = {
    name: string(raw.name === "" ? raw.filename : raw.name, "Project structure name", MAX_PROJECT_BYTES),
    filename: string(raw.filename, "Original filename"),
    format: raw.format,
    sourceText,
    ...(sourceBytesBase64 === undefined ? {} : { sourceBytesBase64 }),
    sites,
    ...(polymerResidues === undefined ? {} : { polymerResidues }),
    ...(connections === undefined ? {} : { connections }),
    ...(sdProperties === undefined ? {} : { sdProperties }),
    ...(cell ? { cell } : {}),
    pbc: pbc as [boolean, boolean, boolean],
    warnings: warnings as string[],
    metadata: metadata as Record<string, string>,
    operations,
  };
  let historyCursor = reopened;
  for (let operationIndex = operations.length - 1; operationIndex >= 0; operationIndex -= 1) {
    try {
      historyCursor = applyStructureOperation(historyCursor, operations[operationIndex]!, "reverse");
      for (const site of historyCursor.sites) {
        if (site.fractional && (!historyCursor.cell || cartesianToFractional(site.position, historyCursor.cell).some((value, axis) => Math.abs(value - site.fractional![axis]!) > 1e-6))) {
          throw new StructureInputError(`Historical site ${site.label} has inconsistent Cartesian and fractional coordinates.`);
        }
      }
    } catch (error) {
      throw new StructureInputError(`Project operation history is discontinuous or inconsistent at operation ${operationIndex + 1}: ${error instanceof Error ? error.message : "state mismatch"}`);
    }
  }
  return reopened;
}
