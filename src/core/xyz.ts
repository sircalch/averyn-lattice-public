import { normalizeElementField } from "./elements";
import {
  cellFromParameters,
  ensureInputSize,
  MAX_RENDER_SITES,
  MAX_COORDINATE_MAGNITUDE_ANGSTROM,
  StructureInputError,
  type AtomicSite,
  type StructureData,
  type Vec3,
} from "./structure";

function parseHeaderFields(header: string): Map<string, string> {
  const fields = new Map<string, string>();
  const expression = /([A-Za-z_][A-Za-z0-9_]*)=(?:"([^"]*)"|'([^']*)'|([^\s]+))/g;
  for (const match of header.matchAll(expression)) fields.set((match[1] ?? "").toLowerCase(), match[2] ?? match[3] ?? match[4] ?? "");
  return fields;
}

/** First line of every complete frame in a concatenated (trajectory) XYZ file. */
function frameStarts(lines: readonly string[]): { starts: number[]; end: number } {
  const starts: number[] = [];
  let index = 0;
  while (index < lines.length) {
    const count = (lines[index] ?? "").trim();
    if (!/^\d+$/.test(count) || Number(count) < 1 || Number(count) > MAX_RENDER_SITES) break;
    const next = index + Number(count) + 2;
    if (next > lines.length) break;
    if (lines.slice(index + 2, next).some((row) => row.trim().split(/\s+/).length < 4)) break;
    starts.push(index);
    index = next;
  }
  return { starts, end: index };
}

/** Reads one frame of an XYZ file; without `frame` the last one, as ASE does. */
export function parseXyz(text: string, filename = "structure.xyz", frame?: number): StructureData {
  ensureInputSize(text);
  const allLines = text.replace(/\r\n?/g, "\n").split("\n");
  const { starts, end } = frameStarts(allLines);
  const frameIndex = frame ?? Math.max(0, starts.length - 1);
  if (frame !== undefined && (!Number.isInteger(frame) || frame < 0 || frame >= Math.max(1, starts.length))) throw new StructureInputError("XYZ frame does not exist.");
  const lines = starts.length > 1 ? allLines.slice(starts[frameIndex]!, starts[frameIndex + 1] ?? end) : allLines;
  const atomCountText = lines[0]?.trim() ?? "";
  if (!/^\d+$/.test(atomCountText)) throw new StructureInputError("XYZ first line must be a positive integer atom count.");
  const atomCount = Number(atomCountText);
  if (atomCount < 1 || atomCount > MAX_RENDER_SITES) throw new StructureInputError("XYZ atom count must be between 1 and 5,000.");
  if (lines.length < atomCount + 2) throw new StructureInputError(`XYZ declares ${atomCount} atoms but has too few atom rows.`);
  const header = lines[1] ?? "";
  const fields = parseHeaderFields(header);
  const properties = fields.get("properties");
  let speciesIndex = 0;
  let positionIndex = 1;
  let propertyWidth = 4;
  const warnings: string[] = [];
  if (properties) {
    const segments = properties.split(":");
    if (segments.length % 3 !== 0) throw new StructureInputError("Extended XYZ Properties must contain name:type:count triplets.");
    let offset = 0;
    let hasSpecies = false;
    let hasPosition = false;
    for (let index = 0; index < segments.length; index += 3) {
      const name = (segments[index] ?? "").toLowerCase();
      const type = segments[index + 1];
      const count = Number(segments[index + 2]);
      if (!Number.isSafeInteger(count) || count < 1) throw new StructureInputError("Extended XYZ property width must be a positive integer.");
      if (name === "species" || name === "element") {
        if (count !== 1 || hasSpecies) throw new StructureInputError("Extended XYZ species must be a single scalar property.");
        speciesIndex = offset;
        hasSpecies = true;
      }
      if (name === "pos" || name === "position") {
        if (count !== 3 || hasPosition || (type !== "R" && type !== "D")) throw new StructureInputError("Extended XYZ position must be a three-value real property.");
        positionIndex = offset;
        hasPosition = true;
      }
      offset += count;
    }
    if (!hasSpecies || !hasPosition) throw new StructureInputError("Extended XYZ Properties must declare scalar species and three-component pos.");
    propertyWidth = offset;
    if (segments.length > 6) warnings.push("Additional per-atom fields are preserved in source text but not interpreted in this view.");
  }

  const latticeText = fields.get("lattice");
  const pbcText = fields.get("pbc");
  let cell: ReturnType<typeof cellFromParameters> | undefined;
  let pbc: [boolean, boolean, boolean] = [false, false, false];
  if (latticeText) {
    const values = latticeText.trim().split(/\s+/).map(Number);
    if (values.length !== 9 || values.some((value) => !Number.isFinite(value))) {
      throw new StructureInputError("Extended XYZ Lattice must contain nine finite row-major values in Å.");
    }
    const vectors: readonly [Vec3, Vec3, Vec3] = [
      [values[0]!, values[1]!, values[2]!], [values[3]!, values[4]!, values[5]!], [values[6]!, values[7]!, values[8]!],
    ];
    const length = (vector: Vec3) => Math.hypot(...vector);
    const dot = (left: Vec3, right: Vec3) => left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
    const lengths: Vec3 = vectors.map(length) as unknown as Vec3;
    if (lengths.some((value) => !Number.isFinite(value) || value < 1e-10 || value > MAX_COORDINATE_MAGNITUDE_ANGSTROM)) throw new StructureInputError("Extended XYZ Lattice contains a zero-length or out-of-range vector.");
    const angle = (left: Vec3, right: Vec3) => Math.acos(Math.min(1, Math.max(-1, dot(left, right) / (length(left) * length(right))))) * 180 / Math.PI;
    const angles: Vec3 = [angle(vectors[1], vectors[2]), angle(vectors[0], vectors[2]), angle(vectors[0], vectors[1])];
    const parsedCell = cellFromParameters(lengths, angles);
    const volume = Math.abs(dot(vectors[0], [
      vectors[1][1] * vectors[2][2] - vectors[1][2] * vectors[2][1],
      vectors[1][2] * vectors[2][0] - vectors[1][0] * vectors[2][2],
      vectors[1][0] * vectors[2][1] - vectors[1][1] * vectors[2][0],
    ]));
    if (!Number.isFinite(volume) || volume < 1e-12) throw new StructureInputError("Extended XYZ Lattice is singular or exceeds finite geometry limits.");
    cell = { ...parsedCell, vectors, volume };
    if (pbcText) {
      const flags = pbcText.trim().split(/\s+/);
      if (flags.length !== 3 || flags.some((flag) => !["t", "f", "true", "false", "1", "0"].includes(flag.toLowerCase()))) {
        throw new StructureInputError("Extended XYZ pbc must contain three boolean flags.");
      }
      pbc = flags.map((flag) => ["t", "true", "1"].includes(flag.toLowerCase())) as [boolean, boolean, boolean];
    } else {
      warnings.push("A lattice was supplied without pbc flags; periodicity is not assumed.");
    }
  } else if (pbcText) {
    throw new StructureInputError("Extended XYZ declares pbc but has no Lattice cell.");
  }

  const sites: AtomicSite[] = [];
  for (let rowIndex = 0; rowIndex < atomCount; rowIndex += 1) {
    const row = (lines[rowIndex + 2] ?? "").trim().split(/\s+/);
    if (row.length < propertyWidth) throw new StructureInputError(`XYZ atom row ${rowIndex + 1} has too few properties.`);
    const element = normalizeElementField(row[speciesIndex] ?? "");
    if (!element) throw new StructureInputError(`XYZ atom row ${rowIndex + 1} has an unsupported element symbol.`);
    const position: Vec3 = [0, 1, 2].map((axis) => {
      const value = Number(row[positionIndex + axis]);
      if (!Number.isFinite(value) || Math.abs(value) > MAX_COORDINATE_MAGNITUDE_ANGSTROM) throw new StructureInputError(`XYZ atom row ${rowIndex + 1} has a non-finite or out-of-range position.`);
      return value;
    }) as unknown as Vec3;
    sites.push({ id: String(rowIndex), label: `${element}${rowIndex + 1}`, element, position });
  }
  const trailing = starts.length > 1 ? allLines.slice(end) : lines.slice(atomCount + 2);
  if (trailing.some((line) => line.trim())) warnings.push("Trailing records are retained in the original source but not interpreted.");
  const name = fields.get("comment") ?? filename;
  return {
    name,
    filename,
    format: properties || latticeText ? "extxyz" : "xyz",
    sourceText: text,
    sites,
    ...(cell ? { cell } : {}),
    pbc,
    warnings,
    metadata: starts.length > 1 ? { xyzFrame: String(frameIndex + 1), xyzFrameCount: String(starts.length) } : {},
  };
}
