import { normalizeElement } from "./elements";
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

function parseDocument(tokens: readonly Token[]): { scalars: Map<string, string>; loops: LoopTable[] } {
  const scalars = new Map<string, string>();
  const loops: LoopTable[] = [];
  let dataBlockCount = 0;
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index];
    if (!token) break;
    const lower = token.value.toLowerCase();
    if (!token.quoted && lower.startsWith("data_")) {
      dataBlockCount += 1;
      if (dataBlockCount > 1) throw new StructureInputError("Only one CIF data block is supported.");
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
  if (dataBlockCount !== 1) throw new StructureInputError("CIF must contain exactly one data_ block.");
  return { scalars, loops };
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

function parseSymmetryOperator(operator: string): (fractional: Vec3) => Vec3 {
  const components = operator.split(",");
  if (components.length !== 3) throw new StructureInputError(`Invalid CIF symmetry operator: ${operator}`);
  const affine = components.map(parseAffineTerm);
  return (fractional) => affine.map(({ coefficients, offset }) => {
    const value = coefficients[0] * fractional[0] + coefficients[1] * fractional[1] + coefficients[2] * fractional[2] + offset;
    const wrapped = ((value % 1) + 1) % 1;
    return Math.abs(wrapped - 1) < 1e-9 || Math.abs(wrapped) < 1e-9 ? 0 : wrapped;
  }) as unknown as Vec3;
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

export function parseCif(text: string, filename = "structure.cif"): StructureData {
  ensureInputSize(text);
  const { scalars, loops } = parseDocument(tokenizeCif(text));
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
  const atomLoop = loops.find((loop) =>
    hasCoordinateColumns(loop, fractionalTags) || hasCoordinateColumns(loop, cartesianTags),
  );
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
  const atomRows = selectedModel && modelIndex >= 0
    ? atomLoop.rows.filter((row) => row[modelIndex] === selectedModel)
    : atomLoop.rows;
  if (atomRows.length > MAX_RENDER_SITES) throw new StructureInputError(`CIF atom-site count exceeds the ${MAX_RENDER_SITES}-site limit.`);
  if (alternateIndex >= 0 && atomRows.some((row) => {
    const value = row[alternateIndex];
    return value !== undefined && value !== "." && value !== "?" && value !== "";
  })) {
    throw new StructureInputError("CIF contains alternate atom conformations, which this viewer does not yet resolve.");
  }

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
  const rawOperators = symmetryLoop && symmetryIndex >= 0
    ? symmetryLoop.rows.map((row) => row[symmetryIndex] ?? "")
    : [IDENTITY];
  if (rawOperators.length > MAX_SYMMETRY_OPERATORS) {
    throw new StructureInputError("CIF symmetry-operation count exceeds the 384-operation safety limit.");
  }
  const operators = [...new Set(rawOperators.map((operator) => operator.replaceAll("'", "").replaceAll('"', "").trim()))]
    .map(parseSymmetryOperator);
  if (operators.length === 0) throw new StructureInputError("CIF provides no usable symmetry operations.");

  const warnings: string[] = [];
  const spaceGroup = scalars.get("_space_group_name_h-m_alt")
    ?? scalars.get("_symmetry_space_group_name_h-m")
    ?? scalars.get("_symmetry.space_group_name_h-m")
    ?? scalars.get("_space_group.name_h-m_alt")
    ?? "";
  if (modelNumbers.length > 1) {
    warnings.push(`Multiple coordinate models are present; only model ${selectedModel} is displayed.`);
  }
  if (!cell) {
    warnings.push("No unit cell is declared; the model is shown as a non-periodic molecule.");
  } else if (!hasFractionalCoordinates) {
    warnings.push("Cartesian CIF coordinates were converted to fractional coordinates using the declared transform or unit cell.");
  }
  if (!symmetryLoop && spaceGroup && !/^p\s*1$/i.test(spaceGroup.trim().replaceAll("'", ""))) {
    warnings.push("No symmetry operators were supplied; only listed atom sites are displayed (the asymmetric unit may be incomplete).");
  }
  if (occupancyIndex >= 0 && atomRows.some((row) => {
    const value = row[occupancyIndex];
    return value !== undefined && value !== "." && value !== "?" && Math.abs(parseCifNumber(value, "occupancy") - 1) > 1e-6;
  })) {
    warnings.push("Partial occupancies are retained only in source text and are not represented as probabilistic atoms.");
  }
  if (loops.some((loop) => loop.tags.some((tag) => tag.startsWith("_atom_site_anisotrop.")))) {
    warnings.push("Anisotropic displacement parameters are preserved in the source but are not represented in this view.");
  }
  if (loops.some((loop) => loop.tags.some((tag) => tag.startsWith("_struct_conn.")))) {
    warnings.push("Explicit CIF connection records are preserved in the source but are not represented as bonds in this view.");
  }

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
    const mergeDistance = occupancy !== undefined && occupancy < 1 - 1e-6 ? PARTIAL_OCCUPANCY_MERGE_DISTANCE_ANGSTROM : SYMMETRY_MERGE_DISTANCE_ANGSTROM;
    const generated: Vec3[] = [];
    if (!cell) {
      // Non-periodic: the Cartesian coordinates are the positions.
    } else if (!hasFractionalCoordinates && !symmetryLoop) {
      // Preserve the protein's declared asymmetric-unit image; wrapping each
      // Cartesian atom independently can split bonded chains at cell edges.
      generated.push(fractional);
    } else {
      for (const operation of operators) {
        const transformed = operation(fractional);
        if (!generated.some((existing) => periodicDistance(existing, transformed, cell!) < mergeDistance)) generated.push(transformed);
      }
    }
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
    }
    for (const [imageIndex, siteFractional] of generated.entries()) {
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
    }
  }

  const formula = scalars.get("_chemical_formula_sum") ?? scalars.get("_chemical_formula.sum") ?? "";
  const code = scalars.get("_cod_database_code") ?? "";
  const metadataScalar = (...keys: string[]) => keys.map((key) => scalars.get(key)).find((value) => Boolean(value && value !== "." && value !== "?")) ?? "";
  const entryId = metadataScalar("_entry.id");
  const title = metadataScalar("_struct.title");
  const experimentalMethod = metadataScalar("_exptl.method");
  const resolutionAngstrom = metadataScalar("_refine.ls_d_res_high", "_reflns.d_resolution_high");
  const name = scalars.get("_chemical_name_mineral") ?? scalars.get("_chemical_name_systematic") ?? filename;
  if (atomLoop.tags.some((tag) => ![
    "_atom_site_label", "_atom_site.label_atom_id",
    "_atom_site_type_symbol", "_atom_site.type_symbol",
    ...fractionalTags.flat(), ...cartesianTags.flat(),
    "_atom_site_occupancy", "_atom_site.occupancy",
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
    },
  };
}
