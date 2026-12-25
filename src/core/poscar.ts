import { normalizeElement } from "./elements";
import {
  cartesianToFractional,
  ensureInputSize,
  fractionalToCartesian,
  MAX_COORDINATE_MAGNITUDE_ANGSTROM,
  MAX_RENDER_SITES,
  StructureInputError,
  type AtomicSite,
  type Cell,
  type StructureData,
  type Vec3,
} from "./structure";

function numbers(line: string, description: string): number[] {
  const values = line.trim().split(/\s+/).map((value) => {
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)) return Number.NaN;
    return Number(value);
  });
  if (values.length === 0 || values.some((value) => !Number.isFinite(value))) {
    throw new StructureInputError(`${description} must contain finite numbers.`);
  }
  return values;
}

function makeCell(vectors: readonly [Vec3, Vec3, Vec3]): Cell {
  const length = (vector: Vec3) => Math.hypot(...vector);
  const dot = (left: Vec3, right: Vec3) => left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
  const lengths = vectors.map(length) as unknown as Vec3;
  if (lengths.some((value) => value < 1e-10 || value > MAX_COORDINATE_MAGNITUDE_ANGSTROM)) {
    throw new StructureInputError("POSCAR lattice contains a zero-length or out-of-range vector.");
  }
  const angle = (left: Vec3, right: Vec3) => Math.acos(Math.max(-1, Math.min(1, dot(left, right) / (length(left) * length(right))))) * 180 / Math.PI;
  const angles: Vec3 = [angle(vectors[1], vectors[2]), angle(vectors[0], vectors[2]), angle(vectors[0], vectors[1])];
  const [a, b, c] = vectors;
  const volume = Math.abs(a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]));
  if (!Number.isFinite(volume) || volume < 1e-12) throw new StructureInputError("POSCAR lattice is singular or has invalid volume.");
  return { vectors, lengths, angles, volume };
}

/** Read the named-species POSCAR subset. Source bytes remain separately available for exact export. */
export function parsePoscar(text: string, filename = "POSCAR"): StructureData {
  ensureInputSize(text);
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  if (lines.length < 8 || !lines[0]?.trim()) throw new StructureInputError("POSCAR is incomplete: expected a comment, scale, lattice, species, counts, and coordinates.");
  const scaleValues = numbers(lines[1] ?? "", "POSCAR scale line");
  if (scaleValues.length !== 1 && scaleValues.length !== 3) throw new StructureInputError("POSCAR scale line must have one or three values.");
  const rawVectors = [2, 3, 4].map((lineIndex) => {
    const values = numbers(lines[lineIndex] ?? "", `POSCAR lattice vector ${lineIndex - 1}`);
    if (values.length !== 3) throw new StructureInputError("Each POSCAR lattice vector must have exactly three components.");
    return values as unknown as Vec3;
  }) as unknown as [Vec3, Vec3, Vec3];
  const rawVolume = Math.abs(rawVectors[0][0] * (rawVectors[1][1] * rawVectors[2][2] - rawVectors[1][2] * rawVectors[2][1]) - rawVectors[0][1] * (rawVectors[1][0] * rawVectors[2][2] - rawVectors[1][2] * rawVectors[2][0]) + rawVectors[0][2] * (rawVectors[1][0] * rawVectors[2][1] - rawVectors[1][1] * rawVectors[2][0]));
  if (!Number.isFinite(rawVolume) || rawVolume < 1e-12) throw new StructureInputError("POSCAR lattice vectors are singular or invalid.");
  let factors: Vec3;
  if (scaleValues.length === 3) {
    if (scaleValues.some((value) => value <= 0)) throw new StructureInputError("Three POSCAR scale factors must all be positive.");
    factors = scaleValues as unknown as Vec3;
  } else {
    const scale = scaleValues[0]!;
    if (scale === 0) throw new StructureInputError("POSCAR scale factor cannot be zero.");
    const factor = scale > 0 ? scale : (Math.abs(scale) / rawVolume) ** (1 / 3);
    factors = [factor, factor, factor];
  }
  if (factors.some((value) => !Number.isFinite(value) || value <= 0)) throw new StructureInputError("POSCAR scale factor produces invalid lattice dimensions.");
  const vectors = rawVectors.map((vector) => [vector[0] * factors[0], vector[1] * factors[1], vector[2] * factors[2]] as Vec3) as unknown as [Vec3, Vec3, Vec3];
  const cell = makeCell(vectors);

  const speciesLine = lines[5]?.trim() ?? "";
  const countLineIndex = 6;
  const countsLine = lines[countLineIndex]?.trim() ?? "";
  if (!speciesLine || speciesLine.split(/\s+/).every((token) => /^\d+$/.test(token))) {
    throw new StructureInputError("POSCAR uses the legacy counts-only header; element names are required because species cannot be inferred safely.");
  }
  const species = speciesLine.split(/\s+/).map((token) => {
    const element = normalizeElement(token);
    return element === token ? element : undefined;
  });
  if (species.some((element) => !element)) throw new StructureInputError("POSCAR species line must use exact element symbols; legacy/pseudopotential labels are not inferred.");
  const counts = numbers(countsLine, "POSCAR species counts");
  if (counts.length !== species.length || counts.some((count) => !Number.isSafeInteger(count) || count < 1)) {
    throw new StructureInputError("POSCAR must declare one positive integer atom count for each named species.");
  }
  const atomCount = counts.reduce((total, count) => total + count, 0);
  if (!Number.isSafeInteger(atomCount) || atomCount < 1 || atomCount > MAX_RENDER_SITES) throw new StructureInputError("POSCAR atom count must be between 1 and 5,000.");

  let cursor = countLineIndex + 1;
  let selectiveDynamics = false;
  if (/^s/i.test(lines[cursor]?.trim() ?? "")) {
    selectiveDynamics = true;
    cursor += 1;
  }
  const modeLine = lines[cursor]?.trim() ?? "";
  const mode = modeLine[0]?.toLowerCase();
  if (mode !== "d" && mode !== "c" && mode !== "k") throw new StructureInputError("POSCAR coordinate mode must be Direct, Cartesian, or K-point-style Cartesian.");
  const direct = mode === "d";
  cursor += 1;
  if (lines.length < cursor + atomCount) throw new StructureInputError(`POSCAR declares ${atomCount} atoms but has too few coordinate rows.`);

  const warnings: string[] = [];
  if (selectiveDynamics) warnings.push("Selective-dynamics flags are retained in the original source but are not represented in the editable structure model.");
  const sites: AtomicSite[] = [];
  let speciesIndex = 0;
  let remainingInSpecies = counts[0] ?? 0;
  const scaleCartesian = (value: Vec3): Vec3 => [value[0] * factors[0], value[1] * factors[1], value[2] * factors[2]];
  for (let atomIndex = 0; atomIndex < atomCount; atomIndex += 1) {
    while (remainingInSpecies === 0) {
      speciesIndex += 1;
      remainingInSpecies = counts[speciesIndex] ?? 0;
    }
    const row = (lines[cursor + atomIndex] ?? "").trim().split(/\s+/);
    if (row.length < 3) throw new StructureInputError(`POSCAR coordinate row ${atomIndex + 1} must contain three values.`);
    const raw = numbers(row.slice(0, 3).join(" "), `POSCAR coordinate row ${atomIndex + 1}`) as unknown as Vec3;
    if (raw.some((value) => Math.abs(value) > MAX_COORDINATE_MAGNITUDE_ANGSTROM)) throw new StructureInputError(`POSCAR coordinate row ${atomIndex + 1} exceeds the coordinate magnitude limit.`);
    if (selectiveDynamics) {
      if (row.length < 6 || row.slice(3, 6).some((flag) => !/^[tTfF]$/.test(flag))) throw new StructureInputError(`POSCAR selective-dynamics row ${atomIndex + 1} must have three T/F flags.`);
    }
    const fractional = direct ? raw : cartesianToFractional(scaleCartesian(raw), cell);
    const position = fractionalToCartesian(fractional, cell);
    if ([...fractional, ...position].some((value) => !Number.isFinite(value) || Math.abs(value) > MAX_COORDINATE_MAGNITUDE_ANGSTROM)) throw new StructureInputError(`POSCAR coordinate row ${atomIndex + 1} is out of range after scaling.`);
    const element = species[speciesIndex]!;
    sites.push({ id: String(atomIndex), label: `${element}${atomIndex + 1}`, element, fractional, position });
    remainingInSpecies -= 1;
  }
  if (lines.slice(cursor + atomCount).some((line) => line.trim())) warnings.push("Trailing POSCAR records (such as velocities) are retained only in the original source and are not interpreted.");
  return {
    name: lines[0]!.trim().slice(0, 160) || filename,
    filename,
    format: "poscar",
    sourceText: text,
    sites,
    cell,
    pbc: [true, true, true],
    warnings,
    metadata: {},
  };
}
