import type { AtomicSite, Vec3 } from "./structure";

export interface VibrationMode {
  /** Number of the mode in the output. */
  readonly number: number;
  /** cm⁻¹; negative for an imaginary frequency, as programs print it. */
  readonly frequency: number;
  /** km/mol */
  readonly intensity?: number;
  /** Cartesian displacement of each atom, as printed (arbitrary scale). */
  readonly vectors?: readonly Vec3[];
}

export interface Vibrations {
  /** The geometry the modes belong to, in Å and in the orientation shown. */
  readonly positions: readonly Vec3[];
  readonly modes: readonly VibrationMode[];
}

const fields = (line: string) => line.trim().split(/\s+/);
const lastIndex = (lines: readonly string[], test: (line: string) => boolean, before = lines.length) => {
  for (let index = before - 1; index >= 0; index -= 1) if (test(lines[index]!)) return index;
  return -1;
};

function orcaVibrations(lines: readonly string[]): Vibrations | undefined {
  const start = lastIndex(lines, (line) => line.trim() === "VIBRATIONAL FREQUENCIES");
  if (start < 0) return undefined;
  const positions: Vec3[] = [];
  const geometry = lastIndex(lines, (line) => line.trim() === "CARTESIAN COORDINATES (ANGSTROEM)", start);
  let ghosts = false;
  for (let at = geometry + 2; geometry >= 0 && lines[at]?.trim(); at += 1) {
    const [symbol = "", x, y, z] = fields(lines[at]!);
    if (symbol === "DA" || symbol.endsWith(":")) ghosts = true;
    else positions.push([Number(x), Number(y), Number(z)]);
  }

  const frequencies = new Map<number, number>();
  const intensities = new Map<number, number>();
  const columns = new Map<number, number[]>();
  let section = "frequencies";
  let current: number[] = [];
  let intensityField = 3;
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index]!;
    const title = line.trim();
    if (title === "NORMAL MODES") section = "modes";
    else if (title === "IR SPECTRUM") section = "ir";
    else if (/^(RAMAN SPECTRUM|THERMOCHEMISTRY|The first frequency considered)/.test(title)) section = "";
    else if (section === "frequencies") {
      const found = /^\s*(\d+):\s+(-?\d+\.\d+)\s+cm\*\*-1/.exec(line);
      if (found) frequencies.set(Number(found[1]), Number(found[2]));
    } else if (section === "modes") {
      if (/^\s*\d+(\s+\d+)*\s*$/.test(line)) {
        current = fields(line).map(Number);
        current.forEach((mode) => columns.set(mode, []));
      } else if (current.length && /^\s*\d+(\s+-?\d+\.\d+)+\s*$/.test(line)) {
        const values = fields(line).map(Number);
        if (values.length === current.length + 1) current.forEach((mode, column) => { columns.get(mode)![values[0]!] = values[column + 1]!; });
      }
    } else if (section === "ir") {
      // Up to ORCA 4 the intensity in km/mol is the column "T**2"; later it is "Int", after "eps".
      if (/^\s*Mode\s+freq/.test(line)) intensityField = /\bInt\b/.test(line) ? 3 : 2;
      const found = /^\s*(\d+):/.exec(line);
      const value = Number(fields(line)[intensityField]);
      if (found && Number.isFinite(value)) intensities.set(Number(found[1]), value);
    }
  }
  const size = 3 * positions.length;
  const modes = [...frequencies].filter(([, frequency]) => frequency !== 0).map(([number, frequency]): VibrationMode => {
    const values = columns.get(number);
    const complete = !ghosts && size > 0 && values?.length === size && !values.includes(undefined as unknown as number);
    const intensity = intensities.get(number);
    return {
      number, frequency,
      ...(intensity === undefined ? {} : { intensity }),
      ...(complete ? { vectors: positions.map((_, atom): Vec3 => [values[3 * atom]!, values[3 * atom + 1]!, values[3 * atom + 2]!]) } : {}),
    };
  });
  return modes.length ? { positions, modes } : undefined;
}

function gaussianTable(lines: readonly string[], title: string, before: number): Vec3[] {
  const start = lastIndex(lines, (line) => line.trim() === title, before);
  const positions: Vec3[] = [];
  for (let at = start + 5; start >= 0 && at < lines.length; at += 1) {
    const row = fields(lines[at]!);
    if (row.length < 6) break;
    if (Number(row[1]) > 0) positions.push([Number(row[3]), Number(row[4]), Number(row[5])]);
  }
  return positions;
}

function gaussianVibrations(lines: readonly string[]): Vibrations | undefined {
  let modes: { number: number; frequency: number; intensity?: number; vectors: Vec3[] }[] = [];
  let first = -1;
  for (let index = 0; index < lines.length; index += 1) {
    // With HPModes a table of five columns ("Frequencies ---") comes before the usual one.
    const found = /^\s*Frequencies --\s+(.*)$/.exec(lines[index]!);
    if (!found) continue;
    const frequencies = fields(found[1]!).map(Number);
    // Two lines above: the numbers of the modes, then their symmetries.
    const numbers = fields(lines[index - 2] ?? "").map(Number);
    if (numbers.length !== frequencies.length || numbers.some((value) => !Number.isInteger(value)) || frequencies.some((value) => !Number.isFinite(value))) continue;
    if (numbers[0] === 1) { modes = []; first = index; }
    const block = frequencies.map((frequency, column) => ({ number: numbers[column]!, frequency, vectors: [] as Vec3[] } as typeof modes[0]));
    let at = index + 1;
    for (; at < lines.length && !/^\s*Atom\s+AN/.test(lines[at]!) && !/Frequencies --/.test(lines[at]!); at += 1) {
      const ir = /^\s*IR Inten\s+--\s+(.*)$/.exec(lines[at]!);
      if (ir) fields(ir[1]!).map(Number).forEach((value, column) => { if (block[column] && Number.isFinite(value)) block[column]!.intensity = value; });
      if (!lines[at]!.trim()) break;
    }
    if (/^\s*Atom\s+AN/.test(lines[at] ?? "")) for (at += 1; at < lines.length; at += 1) {
      const row = fields(lines[at]!).map(Number);
      if (row.length !== 2 + 3 * block.length || row.some((value) => !Number.isFinite(value))) break;
      block.forEach((mode, column) => mode.vectors.push([row[2 + 3 * column]!, row[3 + 3 * column]!, row[4 + 3 * column]!]));
    }
    modes.push(...block);
    index = at - 1;
  }
  if (!modes.length) return undefined;
  const input = gaussianTable(lines, "Input orientation:", first);
  const standard = gaussianTable(lines, "Standard orientation:", first);
  // Modes are printed in the standard orientation; the structure is shown in the input one.
  const positions = input.length ? input : standard;
  const turn = input.length && input.length === standard.length ? bestRotation(standard, input) : undefined;
  return {
    positions,
    modes: modes.map(({ vectors, ...mode }) => vectors.length && vectors.length === positions.length ? { ...mode, vectors: turn ? vectors.map(turn) : vectors } : mode),
  };
}

/** Rotation that takes the points `from` onto `to` with the least squared distance (Horn's quaternion method). */
export function bestRotation(from: readonly Vec3[], to: readonly Vec3[]): (vector: Vec3) => Vec3 {
  const centre = (points: readonly Vec3[]) => [0, 1, 2].map((axis) => points.reduce((sum, point) => sum + point[axis]!, 0) / points.length);
  const [p, q] = [centre(from), centre(to)];
  const s = [0, 1, 2].map((i) => [0, 1, 2].map((j) => from.reduce((sum, point, n) => sum + (point[i]! - p[i]!) * (to[n]![j]! - q[j]!), 0)));
  const [[xx, xy, xz], [yx, yy, yz], [zx, zy, zz]] = s as [[number, number, number], [number, number, number], [number, number, number]];
  const a = [
    [xx + yy + zz, yz - zy, zx - xz, xy - yx],
    [yz - zy, xx - yy - zz, xy + yx, zx + xz],
    [zx - xz, xy + yx, yy - xx - zz, yz + zy],
    [xy - yx, zx + xz, yz + zy, zz - xx - yy],
  ];
  // Jacobi rotations leave the eigenvalues on the diagonal and the eigenvectors in the columns of v.
  const v = [0, 1, 2, 3].map((i) => [0, 1, 2, 3].map((j): number => (i === j ? 1 : 0)));
  for (let sweep = 0; sweep < 30; sweep += 1) for (let i = 0; i < 3; i += 1) for (let j = i + 1; j < 4; j += 1) {
    if (Math.abs(a[i]![j]!) < 1e-14) continue;
    const angle = 0.5 * Math.atan2(2 * a[i]![j]!, a[j]![j]! - a[i]![i]!);
    const [c, d] = [Math.cos(angle), Math.sin(angle)];
    for (let k = 0; k < 4; k += 1) [a[k]![i], a[k]![j]] = [c * a[k]![i]! - d * a[k]![j]!, d * a[k]![i]! + c * a[k]![j]!];
    for (let k = 0; k < 4; k += 1) [a[i]![k], a[j]![k]] = [c * a[i]![k]! - d * a[j]![k]!, d * a[i]![k]! + c * a[j]![k]!];
    for (let k = 0; k < 4; k += 1) [v[k]![i], v[k]![j]] = [c * v[k]![i]! - d * v[k]![j]!, d * v[k]![i]! + c * v[k]![j]!];
  }
  const best = [0, 1, 2, 3].reduce((top, k) => a[k]![k]! > a[top]![top]! ? k : top, 0);
  const [w, x, y, z] = v.map((row) => row[best]!) as [number, number, number, number];
  const matrix = [
    [w * w + x * x - y * y - z * z, 2 * (x * y - w * z), 2 * (x * z + w * y)],
    [2 * (x * y + w * z), w * w - x * x + y * y - z * z, 2 * (y * z - w * x)],
    [2 * (x * z - w * y), 2 * (y * z + w * x), w * w - x * x - y * y + z * z],
  ];
  return (vector) => matrix.map((line) => line[0]! * vector[0] + line[1]! * vector[1] + line[2]! * vector[2]) as unknown as Vec3;
}

/** Vibrations of the last frequency calculation in an ORCA or Gaussian output. */
export function parseVibrations(text: string): Vibrations | undefined {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  return lines.some((line) => line.trim() === "VIBRATIONAL FREQUENCIES") ? orcaVibrations(lines) : gaussianVibrations(lines);
}

/** The modes can be drawn on this geometry only: another frame or an edited structure has others. */
export const vibrationsFit = (vibrations: Vibrations, sites: readonly AtomicSite[]): boolean =>
  sites.length === vibrations.positions.length && sites.every((site, index) => site.position.every((value, axis) => Math.abs(value - vibrations.positions[index]![axis]!) < 1e-4));

/** Displacements scaled so that the atom that moves most moves `amplitude` Å. */
export function scaledDisplacements(mode: VibrationMode, amplitude: number): Vec3[] | undefined {
  const largest = Math.max(...(mode.vectors ?? []).map((vector) => Math.hypot(...vector)), 0);
  if (!largest) return undefined;
  return mode.vectors!.map((vector) => vector.map((value) => value * amplitude / largest) as unknown as Vec3);
}

/** Infrared absorption on a relative scale (strongest = 100): one Lorentzian of the given width per mode. */
export function infraredSpectrum(modes: readonly VibrationMode[], from: number, to: number, width: number, scale = 1, points = 2001): { readonly x: Float64Array; readonly y: Float64Array } {
  const x = Float64Array.from({ length: points }, (_, index) => from + (to - from) * index / (points - 1));
  const y = x.map((value) => modes.reduce((sum, mode) => mode.frequency > 0 && mode.intensity ? sum + mode.intensity / (1 + (2 * (value - mode.frequency * scale) / width) ** 2) : sum, 0));
  const top = y.reduce((value, item) => Math.max(value, item), 0) || 1;
  return { x, y: y.map((value) => 100 * value / top) };
}
