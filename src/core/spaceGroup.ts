import { SPACE_GROUP_TABLE } from "./spaceGroupTable";
import { StructureInputError, type Cell } from "./structure";

/** Rotation by rows followed by the translation in twenty-fourths of a cell edge. */
export type SymmetryOperation = readonly number[];

export interface SpaceGroupSetting {
  readonly number: number;
  /** Hermann–Mauguin names of this setting, written without spaces. */
  readonly names: readonly string[];
  readonly hall: string;
  /** Unique axis, origin or axes, as International Tables label them. */
  readonly choice: string;
}

const MAX_GROUP_ORDER = 192;
/** Lines of the table that International Tables define; the rest are other settings found in files. */
const TABULATED_SETTINGS = 530;
const IDENTITY: SymmetryOperation = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];

const LATTICE_CENTRINGS: Readonly<Record<string, readonly (readonly [number, number, number])[]>> = {
  P: [], A: [[0, 12, 12]], B: [[12, 0, 12]], C: [[12, 12, 0]], I: [[12, 12, 12]],
  R: [[16, 8, 8], [8, 16, 16]], H: [[16, 8, 0], [8, 16, 0]],
  S: [[8, 8, 16], [16, 16, 8]], T: [[8, 16, 8], [16, 8, 16]],
  F: [[0, 12, 12], [12, 0, 12], [12, 12, 0]],
};

/** Right-handed rotations of International Tables B, tables A1.4.2.4 to A1.4.2.6. */
const ROTATIONS: Readonly<Record<string, readonly number[]>> = {
  "1x": [1, 0, 0, 0, 1, 0, 0, 0, 1], "1y": [1, 0, 0, 0, 1, 0, 0, 0, 1], "1z": [1, 0, 0, 0, 1, 0, 0, 0, 1],
  "2x": [1, 0, 0, 0, -1, 0, 0, 0, -1], "2y": [-1, 0, 0, 0, 1, 0, 0, 0, -1], "2z": [-1, 0, 0, 0, -1, 0, 0, 0, 1],
  "3x": [1, 0, 0, 0, 0, -1, 0, 1, -1], "3y": [-1, 0, 1, 0, 1, 0, -1, 0, 0], "3z": [0, -1, 0, 1, -1, 0, 0, 0, 1],
  "4x": [1, 0, 0, 0, 0, -1, 0, 1, 0], "4y": [0, 0, 1, 0, 1, 0, -1, 0, 0], "4z": [0, -1, 0, 1, 0, 0, 0, 0, 1],
  "6x": [1, 0, 0, 0, 1, -1, 0, 1, 0], "6y": [0, 0, 1, 0, 1, 0, -1, 0, 1], "6z": [1, -1, 0, 1, 0, 0, 0, 0, 1],
  "2'x": [-1, 0, 0, 0, 0, -1, 0, -1, 0], "2'y": [0, 0, -1, 0, -1, 0, -1, 0, 0], "2'z": [0, -1, 0, -1, 0, 0, 0, 0, -1],
  "2\"x": [-1, 0, 0, 0, 0, 1, 0, 1, 0], "2\"y": [0, 0, 1, 0, -1, 0, 1, 0, 0], "2\"z": [0, 1, 0, 1, 0, 0, 0, 0, -1],
  "3*": [0, 0, 1, 1, 0, 0, 0, 1, 0],
};

const GLIDES: Readonly<Record<string, readonly [number, number, number]>> = {
  a: [12, 0, 0], b: [0, 12, 0], c: [0, 0, 12], n: [12, 12, 12],
  u: [6, 0, 0], v: [0, 6, 0], w: [0, 0, 6], d: [6, 6, 6],
};

const modulo24 = (value: number) => ((value % 24) + 24) % 24;

function multiply(left: SymmetryOperation, right: SymmetryOperation): SymmetryOperation {
  const result: number[] = [];
  for (let row = 0; row < 3; row += 1) for (let column = 0; column < 3; column += 1) {
    result.push(left[row * 3]! * right[column]! + left[row * 3 + 1]! * right[3 + column]! + left[row * 3 + 2]! * right[6 + column]!);
  }
  for (let row = 0; row < 3; row += 1) {
    result.push(modulo24(left[row * 3]! * right[9]! + left[row * 3 + 1]! * right[10]! + left[row * 3 + 2]! * right[11]! + left[9 + row]!));
  }
  return result;
}

const invalidHall = (hall: string) => new StructureInputError(`Hall symbol is not valid: ${hall.slice(0, 40)}`);

/** All operations of the group a Hall symbol describes (International Tables B, section A1.4.2.3), identity first. */
export function operationsFromHall(hall: string): readonly SymmetryOperation[] {
  const shiftMatch = /\(\s*(-?\d+)\s+(-?\d+)\s+(-?\d+)\s*\)\s*$/.exec(hall);
  const shift = shiftMatch ? shiftMatch.slice(1).map((value) => Number(value) * 2) : [0, 0, 0];
  const parts = (shiftMatch ? hall.slice(0, shiftMatch.index) : hall).trim().replaceAll("_", " ").split(/\s+/);
  const lattice = /^(-?)([PABCIRHSTF])$/i.exec(parts[0] ?? "");
  if (!lattice || parts.length < 2 || parts.length > 5) throw invalidHall(hall);

  const generators: SymmetryOperation[] = LATTICE_CENTRINGS[lattice[2]!.toUpperCase()]!.map((vector) => [...IDENTITY.slice(0, 9), ...vector]);
  if (lattice[1]) generators.push([-1, 0, 0, 0, -1, 0, 0, 0, -1, 0, 0, 0]);

  let firstOrder = 0;
  let previousAxis = "z";
  for (const [index, part] of parts.slice(1).entries()) {
    const match = /^(-?)([12346])([xyz'"*=]*)([1-5abcnuvwd]*)$/.exec(part.replace(/^(-?[12346])([1-5abcnuvwd]+)([xyz'"*]+)/, "$1$3$2"));
    if (!match) throw invalidHall(hall);
    const order = Number(match[2]);
    let axis = match[3]!;
    if (!axis) {
      if (order === 1 || index === 0) axis = "z";
      else if (index === 1 && order === 2) axis = firstOrder === 2 || firstOrder === 4 ? "x" : "'";
      else if (index === 2 && order === 3) axis = "*";
      else axis = "z";
    }
    let rotation: readonly number[] | undefined;
    if (axis === "*") rotation = order === 3 ? ROTATIONS["3*"] : undefined;
    else if (axis === "'" || axis === '"') rotation = order === 2 ? ROTATIONS[`2${axis}${previousAxis}`] : undefined;
    else rotation = ROTATIONS[`${order}${axis}`];
    if (!rotation) throw invalidHall(hall);
    const translation = [0, 0, 0];
    for (const symbol of match[4]!) {
      const glide = GLIDES[symbol];
      if (glide) glide.forEach((value, component) => { translation[component]! += value; });
      else {
        const component = "xyz".indexOf(axis);
        if (component < 0 || Number(symbol) >= order) throw invalidHall(hall);
        translation[component]! += (24 * Number(symbol)) / order;
      }
    }
    generators.push([...rotation.map((value) => (match[1] ? -value : value) + 0), ...translation.map(modulo24)]);
    if (index === 0) firstOrder = order;
    if ("xyz".includes(axis)) previousAxis = axis;
  }

  // Origin shift V: each operation S becomes V S V⁻¹.
  const shifted = generators.map((operation) => multiply(multiply([...IDENTITY.slice(0, 9), ...shift], operation), [...IDENTITY.slice(0, 9), ...shift.map((value) => -value)]));
  const found = new Map([[IDENTITY.join(), IDENTITY]]);
  for (const operation of found.values()) {
    for (const generator of shifted) {
      const product = multiply(generator, operation).map((value) => value + 0);
      found.set(product.join(), found.get(product.join()) ?? product);
      if (found.size > MAX_GROUP_ORDER) throw invalidHall(hall);
    }
  }
  return [...found.values()];
}

/** The operation as CIF writes it, for example "-y,x-y,z+1/3". */
export function operationToXyz(operation: SymmetryOperation): string {
  return [0, 1, 2].map((row) => {
    let text = "";
    ["x", "y", "z"].forEach((axis, column) => {
      const coefficient = operation[row * 3 + column]!;
      if (coefficient !== 0) text += `${coefficient < 0 ? "-" : text ? "+" : ""}${axis}`;
    });
    const translation = operation[9 + row]!;
    if (translation) {
      const divisor = [24, 12, 8, 6, 4, 3, 2, 1].find((value) => translation % value === 0 && 24 % value === 0)!;
      text += `+${translation / divisor}/${24 / divisor}`;
    }
    return text;
  }).join(",");
}

let settings: readonly SpaceGroupSetting[] | undefined;

export function spaceGroupSettings(): readonly SpaceGroupSetting[] {
  settings ??= SPACE_GROUP_TABLE.split("\n").map((line) => {
    const [number, names, hall, choice] = line.split("|");
    return { number: Number(number), names: names!.split(" "), hall: hall!, choice: choice! };
  });
  return settings;
}

/** Largest relative change the operations make to the cell metric: zero when the cell has the symmetry of the group. */
function metricMismatch(operations: readonly SymmetryOperation[], cell: Cell): number {
  const [a, b, c] = cell.lengths;
  const [cosAlpha, cosBeta, cosGamma] = cell.angles.map((angle) => Math.cos((angle * Math.PI) / 180));
  const metric = [
    [a * a, a * b * cosGamma!, a * c * cosBeta!],
    [a * b * cosGamma!, b * b, b * c * cosAlpha!],
    [a * c * cosBeta!, b * c * cosAlpha!, c * c],
  ];
  let worst = 0;
  for (const rotation of new Map(operations.map((operation) => [operation.slice(0, 9).join(), operation])).values()) {
    for (let i = 0; i < 3; i += 1) for (let j = i; j < 3; j += 1) {
      let value = 0;
      for (let k = 0; k < 3; k += 1) for (let l = 0; l < 3; l += 1) value += rotation[k * 3 + i]! * metric[k]![l]! * rotation[l * 3 + j]!;
      worst = Math.max(worst, Math.abs(value - metric[i]![j]!) / Math.sqrt(metric[i]![i]! * metric[j]![j]!));
    }
  }
  return worst;
}

const CELL_MISMATCH_LIMIT = 0.005;

export interface SpaceGroupCandidate {
  readonly setting?: SpaceGroupSetting;
  readonly operators: readonly string[];
}

export type SpaceGroupLookup =
  | { readonly candidates: readonly SpaceGroupCandidate[] }
  | { readonly problem: "unknown" | "number-conflict" | "cell" };

/**
 * Settings compatible with what a CIF declares about its space group and with its cell.
 * More than one candidate means the file does not say which origin or axes it uses.
 */
export function findSpaceGroup(declared: { readonly name?: string; readonly hall?: string; readonly number?: number }, cell: Cell): SpaceGroupLookup {
  let matches: { setting?: SpaceGroupSetting; operations: readonly SymmetryOperation[] }[] = [];
  if (declared.hall) {
    try { matches = [{ operations: operationsFromHall(declared.hall) }]; } catch { /* the name may still be readable */ }
  }
  if (matches.length === 0) {
    let name = (declared.name ?? "").replaceAll("_", "").trim();
    let qualifier = "";
    const suffix = /(?::\s*([\w-]+)|\s+(S|Z|H|R|HR|RS|O1|O2))$/.exec(name);
    if (suffix) {
      name = name.slice(0, suffix.index);
      qualifier = (suffix[1] ?? suffix[2]!).toUpperCase();
    }
    const compact = name.replace(/\s+/g, "").toLowerCase();
    let found = spaceGroupSettings().filter((setting, index) => compact
      ? setting.names.some((candidate) => candidate.toLowerCase() === compact)
      : index < TABULATED_SETTINGS && setting.number === declared.number);
    if (compact && found.length && declared.number !== undefined) {
      found = found.filter((setting) => setting.number === declared.number);
      if (found.length === 0) return { problem: "number-conflict" };
    }
    if (qualifier) {
      const origin = { "1": "1", S: "1", O1: "1", "2": "2", Z: "2", O2: "2" }[qualifier];
      const axes = { H: "H", HR: "H", R: "R", RS: "R" }[qualifier];
      found = found.filter((setting) => {
        if (origin && /^[12]/.test(setting.choice)) return setting.choice.startsWith(origin);
        if (axes && /^[HR]$/.test(setting.choice)) return setting.choice === axes;
        return origin || axes ? true : setting.choice.toUpperCase() === qualifier;
      });
    }
    matches = found.map((setting) => ({ setting, operations: operationsFromHall(setting.hall) }));
  }
  if (matches.length === 0) return { problem: "unknown" };

  const fitting = matches.map((match) => ({ ...match, mismatch: metricMismatch(match.operations, cell) }))
    .filter((match) => match.mismatch < CELL_MISMATCH_LIMIT);
  if (fitting.length === 0) return { problem: "cell" };
  // A slightly monoclinic cell fits its own unique axis best.
  const best = Math.min(...fitting.map((match) => match.mismatch));
  let remaining = fitting.filter((match) => match.mismatch <= best + 1e-4);
  // With three right angles the cell cannot tell the unique axis of a short monoclinic name; b is the convention.
  const uniqueB = remaining.filter((match) => match.setting && match.setting.number >= 3 && match.setting.number <= 15 && match.setting.choice.includes("b"));
  if (declared.name && uniqueB.length) remaining = uniqueB;
  const distinct = new Map(remaining.map((match) => [match.operations.map((operation) => operation.join()).sort().join(";"), match]));
  return { candidates: [...distinct.values()].map(({ setting, operations }) => ({ ...(setting ? { setting } : {}), operators: operations.map(operationToXyz) })) };
}
