import { ELEMENT_SYMBOLS } from "./elements";
import { parsePoscar } from "./poscar";
import { MAX_RENDER_SITES, StructureInputError, type StructureData, type Vec3 } from "./structure";
import { parseXyz } from "./xyz";

export const MAX_GRID_FILE_BYTES = 128 * 1024 * 1024;
export const MAX_GRID_POINTS = 12_000_000;
const BOHR = 0.529177210903;

/** Values on a regular grid; the third axis runs fastest, as in a cube file. */
export interface VolumetricGrid {
  readonly label: string;
  readonly dims: readonly [number, number, number];
  /** Position of the first point, in Å. */
  readonly origin: Vec3;
  /** Vectors between neighbouring points, in Å. */
  readonly steps: readonly [Vec3, Vec3, Vec3];
  readonly values: Float32Array;
  /** The grid fills one cell and continues into the next one. */
  readonly periodic: boolean;
  readonly min: number;
  readonly max: number;
  /** Sum of the values (and of their squares) times the volume of a grid step in bohr³. */
  readonly integral: number;
  readonly squareIntegral: number;
}

export interface VolumetricFile {
  readonly structure: StructureData;
  readonly grids: readonly VolumetricGrid[];
}

export function isVolumetricFilename(name: string): boolean {
  return /\.(cube|cub)$/i.test(name) || isVaspGrid(name);
}
const isVaspGrid = (name: string) => /^(CHG|CHGCAR|AECCAR\d|PARCHG|LOCPOT|ELFCAR)(?![A-Za-z])/i.test(name);

const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const determinant = (steps: readonly [Vec3, Vec3, Vec3]) => {
  const normal = cross(steps[1], steps[2]);
  return steps[0][0] * normal[0] + steps[0][1] * normal[1] + steps[0][2] * normal[2];
};

function makeGrid(grid: Pick<VolumetricGrid, "label" | "dims" | "origin" | "steps" | "values" | "periodic">): VolumetricGrid {
  let min = Infinity, max = -Infinity, sum = 0, squares = 0;
  for (const value of grid.values) {
    if (value < min) min = value;
    if (value > max) max = value;
    sum += value;
    squares += value * value;
  }
  const volume = Math.abs(determinant(grid.steps)) / BOHR ** 3;
  return { ...grid, min, max, integral: sum * volume, squareIntegral: squares * volume };
}

/** Reads numbers directly from the bytes: a grid can hold millions of them. */
class NumberReader {
  constructor(private readonly bytes: Uint8Array, public at: number) {}

  next(): number {
    const { bytes } = this;
    let at = this.at;
    while (at < bytes.length && bytes[at]! <= 32) at += 1;
    if (at >= bytes.length) throw new StructureInputError("The grid ends before all its values.");
    let sign = 1;
    if (bytes[at] === 45 || bytes[at] === 43) { sign = bytes[at] === 45 ? -1 : 1; at += 1; }
    let mantissa = 0, scale = 0, digits = 0, code = bytes[at]!;
    for (; code >= 48 && code <= 57; code = bytes[++at]!) { mantissa = mantissa * 10 + code - 48; digits += 1; }
    if (code === 46) {
      code = bytes[++at]!;
      for (; code >= 48 && code <= 57; code = bytes[++at]!) { mantissa = mantissa * 10 + code - 48; scale -= 1; digits += 1; }
    }
    // E, D, or a bare sign: Fortran drops the letter when the exponent has three digits.
    const letter = code === 69 || code === 101 || code === 68 || code === 100;
    if (digits && (letter || code === 45 || code === 43)) {
      if (letter) code = bytes[++at]!;
      let exponentSign = 1, exponent = 0, exponentDigits = 0;
      if (code === 45 || code === 43) { exponentSign = code === 45 ? -1 : 1; code = bytes[++at]!; }
      for (; code >= 48 && code <= 57; code = bytes[++at]!) { exponent = exponent * 10 + code - 48; exponentDigits += 1; }
      if (!exponentDigits) digits = 0;
      scale += exponentSign * exponent;
    }
    if (!digits || (at < bytes.length && code > 32)) throw new StructureInputError("The grid contains a value that is not a number.");
    const value = sign * mantissa * 10 ** scale;
    if (!(Math.abs(value) < 3e38)) throw new StructureInputError("The grid contains a value out of range.");
    this.at = at;
    return value;
  }
}

/** The next line as text, and where the following one starts. */
function lineAt(bytes: Uint8Array, start: number): { text: string; next: number } {
  if (start >= bytes.length) throw new StructureInputError("The grid file is incomplete.");
  let end = bytes.indexOf(10, start);
  if (end < 0) end = bytes.length;
  return { text: new TextDecoder("latin1").decode(bytes.subarray(start, Math.min(end, start + 4096))).trim(), next: end + 1 };
}

function checkedDims(dims: readonly number[], count = 1): readonly [number, number, number] {
  if (dims.length !== 3 || dims.some((value) => !Number.isInteger(value) || value < 2)) throw new StructureInputError("The grid needs at least two points along each axis.");
  if (dims[0]! * dims[1]! * dims[2]! * count > MAX_GRID_POINTS) throw new StructureInputError("The grid exceeds the 12-million-value limit.");
  return dims as unknown as readonly [number, number, number];
}

const xyzRow = (element: string, position: Vec3) => `${element} ${position.map((value) => String(Number(value.toFixed(8)))).join(" ")}`;

/**
 * Gaussian cube file. The format does not say whether the grid is the cell of a crystal, so
 * `periodic` comes from the user.
 */
export function parseCube(bytes: Uint8Array, filename: string, periodic = false): VolumetricFile {
  let line = lineAt(bytes, 0);
  const title = line.text;
  line = lineAt(bytes, line.next);
  const numbers = (text: string, needed: number) => {
    const values = text.split(/\s+/).map(Number);
    if (values.length < needed || values.some((value) => !Number.isFinite(value))) throw new StructureInputError("The header of the cube file is not valid.");
    return values;
  };
  line = lineAt(bytes, line.next);
  const [signedCount, ox, oy, oz, perPoint = 1] = numbers(line.text, 4);
  const atomCount = Math.abs(signedCount!);
  if (!Number.isInteger(atomCount) || atomCount > MAX_RENDER_SITES) throw new StructureInputError("Structure exceeds the 5,000-site viewport limit.");
  const rows = [0, 1, 2].map(() => { line = lineAt(bytes, line.next); return numbers(line.text, 4); });
  // A negative number of points marks lengths in Å instead of bohr.
  const unit = rows[0]![0]! < 0 ? 1 : BOHR;
  const scaled = (x: number, y: number, z: number): Vec3 => [x * unit, y * unit, z * unit];
  const steps = rows.map((row) => scaled(row[1]!, row[2]!, row[3]!)) as unknown as [Vec3, Vec3, Vec3];
  if (Math.abs(determinant(steps)) < 1e-12) throw new StructureInputError("The axes of the grid do not span a volume.");
  const fileOrigin = scaled(ox!, oy!, oz!);
  // In a crystal the origin of the cell is arbitrary: the grid is moved to it, with its atoms.
  const move: Vec3 = periodic ? fileOrigin : [0, 0, 0];
  const origin = fileOrigin.map((value, axis) => value - move[axis]!) as unknown as Vec3;

  const atoms: string[] = [];
  for (let index = 0; index < atomCount; index += 1) {
    line = lineAt(bytes, line.next);
    const [number, , x, y, z] = numbers(line.text, 5);
    if (number === 0) continue; // dummy atom
    const element = ELEMENT_SYMBOLS[number! - 1];
    if (!element) throw new StructureInputError("The cube file has an unsupported atomic number.");
    atoms.push(xyzRow(element, scaled(x!, y!, z!).map((value, axis) => value - move[axis]!) as unknown as Vec3));
  }
  if (!atoms.length) throw new StructureInputError("The cube file has no atoms.");

  const reader = new NumberReader(bytes, line.next);
  const orbitals: number[] = [];
  if (signedCount! < 0) {
    const count = reader.next();
    if (!Number.isInteger(count) || count < 1 || count > 1000) throw new StructureInputError("The header of the cube file is not valid.");
    for (let index = 0; index < count; index += 1) orbitals.push(reader.next());
  }
  const sets = orbitals.length || Math.max(1, Math.trunc(perPoint));
  const dims = checkedDims(rows.map((row) => Math.abs(row[0]!)), sets);
  const points = dims[0] * dims[1] * dims[2];
  const values = Array.from({ length: sets }, () => new Float32Array(points));
  for (let point = 0; point < points; point += 1) for (const set of values) set[point] = reader.next();

  const comment = `comment="${filename.replace(/["\n]/g, "")}"`;
  const lattice = steps.map((step, axis) => step.map((value) => String(value * dims[axis]!)).join(" ")).join(" ");
  const header = periodic ? `Lattice="${lattice}" Properties=species:S:1:pos:R:3 pbc="T T T" ${comment}` : comment;
  const text = `${atoms.length}\n${header}\n${atoms.join("\n")}\n`;
  const structure = parseXyz(text, `${filename.replace(/\.[^.]*$/, "")}.${periodic ? "extxyz" : "xyz"}`);
  return {
    structure: { ...structure, name: filename, warnings: [GRID_NOT_KEPT, ...(move.some((value) => Math.abs(value) > 1e-9) ? [GRID_MOVED] : []), ...structure.warnings] },
    grids: values.map((set, index) => makeGrid({ label: orbitals.length ? `MO ${orbitals[index]}` : sets > 1 ? String(index + 1) : title.slice(0, 80), dims, origin, steps, values: set, periodic })),
  };
}

export const GRID_NOT_KEPT = "The grid is only shown: saving and exporting keep the atoms, not the grid.";
export const GRID_MOVED = "The origin of the grid was moved to the origin of the cell, together with its atoms.";

/** VASP grids: a POSCAR, a blank line, the number of points and the values, first axis fastest. */
export function parseVaspGrid(bytes: Uint8Array, filename: string): VolumetricFile {
  let at = 0;
  const header: string[] = [];
  for (;;) {
    const { text, next } = lineAt(bytes, at);
    at = next;
    if (!text && header.length > 7) break;
    header.push(text);
    if (header.length > MAX_RENDER_SITES + 20) throw new StructureInputError("Structure exceeds the 5,000-site viewport limit.");
  }
  const poscar = `${header.join("\n")}\n`;
  const structure = parsePoscar(poscar, filename);
  const cell = structure.cell!;
  const dimsLine = lineAt(bytes, at);
  const dims = checkedDims(dimsLine.text.split(/\s+/).map(Number));
  const [nx, ny, nz] = dims;
  const steps = cell.vectors.map((vector, axis) => vector.map((value) => value / dims[axis]!)) as unknown as [Vec3, Vec3, Vec3];
  // Densities are stored multiplied by the cell volume; they are shown in e/bohr³, as in a cube file.
  const potential = /^(LOCPOT|ELFCAR)/i.test(filename);
  const factor = potential ? 1 : BOHR ** 3 / cell.volume;
  const read = (start: number) => {
    const reader = new NumberReader(bytes, start);
    const values = new Float32Array(nx * ny * nz);
    for (let k = 0; k < nz; k += 1) for (let j = 0; j < ny; j += 1) for (let i = 0; i < nx; i += 1) values[(i * ny + j) * nz + k] = reader.next() * factor;
    return { values, end: reader.at };
  };
  const first = read(dimsLine.next);
  const sets = [first.values];
  // A spin-polarized calculation repeats the line with the number of points before its second grid.
  for (at = lineAt(bytes, first.end).next; at < bytes.length;) {
    const { text, next } = lineAt(bytes, at);
    if (text === dimsLine.text) { sets.push(read(next).values); break; }
    at = next;
  }
  const labels = potential ? ["1", "2"] : ["total", "spin"];
  return {
    structure: { ...structure, name: structure.name || filename, warnings: [GRID_NOT_KEPT, ...structure.warnings] },
    grids: sets.map((values, index) => makeGrid({ label: sets.length > 1 ? labels[index]! : filename, dims, origin: [0, 0, 0], steps, values, periodic: true })),
  };
}

export function parseVolumetric(bytes: Uint8Array, filename: string, periodic = false): VolumetricFile {
  return isVaspGrid(filename) ? parseVaspGrid(bytes, filename) : parseCube(bytes, filename, periodic);
}

/** Both signs carry meaning, as in an orbital or a density difference. */
export const isSigned = (grid: VolumetricGrid): boolean => grid.min < -0.02 * Math.max(Math.abs(grid.max), Math.abs(grid.min));

/** A starting value: the mean of |v| plus two standard deviations, rounded to two figures. */
export function suggestedIsovalue(grid: VolumetricGrid): number {
  let sum = 0, squares = 0;
  for (const value of grid.values) { sum += Math.abs(value); squares += value * value; }
  const mean = sum / grid.values.length;
  const largest = Math.max(Math.abs(grid.min), Math.abs(grid.max));
  const value = mean + 2 * Math.sqrt(Math.max(0, squares / grid.values.length - mean * mean));
  return Number((value > 0 && value < largest ? value : largest / 2).toPrecision(2));
}
