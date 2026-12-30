import { ELEMENT_SYMBOLS } from "./elements";
import { FORM_FACTOR_TABLE } from "./formFactorTable";
import type { StructureData, Vec3 } from "./structure";

export interface PowderSettings {
  /** Å */
  readonly wavelength: number;
  /** Degrees 2θ */
  readonly from: number;
  readonly to: number;
  /** One isotropic displacement parameter B for every atom, in Å². */
  readonly displacement: number;
}

export interface PowderPeak {
  /** Reflections at this angle: one, or in a cubic cell one of each family. */
  readonly hkl: string;
  readonly d: number;
  readonly twoTheta: number;
  /** Number of reflections that coincide, Friedel mates included. */
  readonly multiplicity: number;
  /** Percent of the strongest peak. */
  readonly intensity: number;
}

export type PowderProblem = "cell" | "element" | "settings" | "size";

/** Atoms × reflections summed at most, to keep the window responsive. */
const MAX_TERMS = 60_000_000;
const RADIANS = Math.PI / 180;

const FACTORS = FORM_FACTOR_TABLE.split("\n").map((line) => line.split(" ").map(Number));

/** f0 for s² = (sin θ / λ)². */
export function formFactor(element: string, s2: number): number | undefined {
  const row = FACTORS[ELEMENT_SYMBOLS.indexOf(element)];
  if (!row) return undefined;
  let value = row[8]!;
  for (let n = 0; n < 4; n += 1) value += row[n]! * Math.exp(-row[n + 4]! * s2);
  return value;
}

/**
 * Peaks of an ideal powder (random orientations) in kinematic theory: |F|² of every reflection times
 * the Lorentz-polarization factor for an unpolarized beam. Neutral-atom scattering factors, without
 * anomalous dispersion, absorption or preferred orientation.
 */
export function powderPeaks(structure: StructureData, settings: PowderSettings): readonly PowderPeak[] | PowderProblem {
  const { cell, sites } = structure;
  if (!cell || !structure.pbc.every(Boolean) || !sites.length) return "cell";
  const { wavelength, from, to, displacement } = settings;
  if (![wavelength, from, to, displacement].every(Number.isFinite) || wavelength < 0.1 || wavelength > 10 || from < 0 || to <= from || to > 165 || displacement < 0) return "settings";
  const elements = [...new Set(sites.map((site) => site.element))];
  if (elements.some((element) => formFactor(element, 0) === undefined)) return "element";

  const [a, b, c] = cell.vectors;
  const cross = (u: Vec3, v: Vec3): Vec3 => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const dot = (u: Vec3, v: Vec3) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const volume = dot(a, cross(b, c));
  const reciprocal = [cross(b, c), cross(c, a), cross(a, b)].map((vector) => vector.map((value) => value / volume) as unknown as Vec3) as [Vec3, Vec3, Vec3];
  const longest = 2 * Math.sin((to / 2) * RADIANS) / wavelength;
  const shortest = 2 * Math.sin((from / 2) * RADIANS) / wavelength;
  if ((2 / 3) * Math.PI * longest ** 3 * Math.abs(volume) * sites.length > MAX_TERMS) return "size";
  const [H, K, L] = [a, b, c].map((vector) => Math.floor(Math.hypot(...vector) * longest + 1e-9)) as [number, number, number];

  // exp(2πi n x) of every atom, built once per axis.
  const count = sites.length;
  const waves = ([H, K, L] as const).map((limit, axis) => {
    const cos = new Float64Array((2 * limit + 1) * count);
    const sin = new Float64Array((2 * limit + 1) * count);
    sites.forEach((site, index) => {
      const x = 2 * Math.PI * dot(reciprocal[axis]!, site.position);
      for (let n = -limit; n <= limit; n += 1) {
        cos[(n + limit) * count + index] = Math.cos(n * x);
        sin[(n + limit) * count + index] = Math.sin(n * x);
      }
    });
    return { cos, sin };
  });
  const kind = Uint16Array.from(sites, (site) => elements.indexOf(site.element));
  const occupancy = Float64Array.from(sites, (site) => site.occupancy ?? 1);
  const real = new Float64Array(elements.length);
  const imaginary = new Float64Array(elements.length);
  const planeCos = new Float64Array(count);
  const planeSin = new Float64Array(count);

  const reflections: { hkl: [number, number, number]; g2: number; f2: number }[] = [];
  const [first, second, third] = waves as [typeof waves[0], typeof waves[0], typeof waves[0]];
  // Half of reciprocal space: the other half has the same |F| (Friedel's law).
  for (let h = 0; h <= H; h += 1) for (let k = h ? -K : 0; k <= K; k += 1) {
    let ready = false;
    for (let l = h || k ? -L : 1; l <= L; l += 1) {
      const g = [0, 1, 2].map((axis) => h * reciprocal[0][axis]! + k * reciprocal[1][axis]! + l * reciprocal[2][axis]!) as unknown as Vec3;
      const g2 = dot(g, g);
      if (g2 > longest * longest || g2 < shortest * shortest) continue;
      if (!ready) {
        const hAt = (h + H) * count, kAt = (k + K) * count;
        for (let n = 0; n < count; n += 1) {
          const [ch, sh, ck, sk] = [first.cos[hAt + n]!, first.sin[hAt + n]!, second.cos[kAt + n]!, second.sin[kAt + n]!];
          planeCos[n] = (ch * ck - sh * sk) * occupancy[n]!;
          planeSin[n] = (sh * ck + ch * sk) * occupancy[n]!;
        }
        ready = true;
      }
      real.fill(0);
      imaginary.fill(0);
      const lAt = (l + L) * count;
      for (let n = 0; n < count; n += 1) {
        const cl = third.cos[lAt + n]!, sl = third.sin[lAt + n]!;
        real[kind[n]!]! += planeCos[n]! * cl - planeSin[n]! * sl;
        imaginary[kind[n]!]! += planeSin[n]! * cl + planeCos[n]! * sl;
      }
      let A = 0, B = 0;
      elements.forEach((element, index) => {
        const f = formFactor(element, g2 / 4)!;
        A += f * real[index]!;
        B += f * imaginary[index]!;
      });
      reflections.push({ hkl: [h, k, l], g2, f2: (A * A + B * B) * Math.exp(-displacement * g2 / 2) });
    }
  }

  reflections.sort((x, y) => x.g2 - y.g2);
  const angle = (g2: number) => 2 * Math.asin(Math.min(1, Math.sqrt(g2) * wavelength / 2)) / RADIANS;
  const [la, lb, lc] = [a, b, c].map((vector) => Math.hypot(...vector)) as [number, number, number];
  const cubic = Math.max(Math.abs(la - lb), Math.abs(lb - lc)) < 1e-4 * la && Math.max(Math.abs(dot(a, b)), Math.abs(dot(b, c)), Math.abs(dot(a, c))) < 1e-4 * la * la;
  const peaks: (PowderPeak & { raw: number })[] = [];
  for (let start = 0; start < reflections.length;) {
    let end = start + 1;
    // Cells written with four or five decimals split equivalent reflections by a little.
    while (end < reflections.length && angle(reflections[end]!.g2) - angle(reflections[end - 1]!.g2) < 5e-4) end += 1;
    const group = reflections.slice(start, end);
    const sum = group.reduce((total, item) => total + 2 * item.f2, 0);
    const g2 = group.reduce((total, item) => total + item.g2, 0) / group.length;
    const theta = Math.asin(Math.sqrt(g2) * wavelength / 2);
    const names = new Map<string, readonly number[]>();
    for (const { hkl, f2 } of group) {
      if (f2 * 2 * group.length < 1e-6 * sum) continue;
      const indices = cubic ? hkl.map(Math.abs).sort((x, y) => y - x) : hkl;
      const key = cubic ? indices.join() : "";
      const known = names.get(key);
      const rank = (item: readonly number[]) => item.reduce((total, value) => total + (value < 0 ? 100 : 0), 0) - item[0]! - item[1]! / 100;
      if (!known || rank(indices) < rank(known)) names.set(key, indices);
    }
    peaks.push({
      hkl: [...names.values()].sort((x, y) => y[0]! - x[0]! || y[1]! - x[1]!).map((item) => item.join(" ")).join(", "),
      d: 1 / Math.sqrt(g2), twoTheta: 2 * theta / RADIANS, multiplicity: 2 * group.length, intensity: 0,
      raw: sum * (1 + Math.cos(2 * theta) ** 2) / (Math.sin(theta) ** 2 * Math.cos(theta)),
    });
    start = end;
  }
  const strongest = peaks.reduce((value, peak) => Math.max(value, peak.raw), 0);
  // Extinct reflections leave only rounding noise.
  return peaks.flatMap(({ raw, ...peak }) => raw > 1e-8 * strongest ? [{ ...peak, intensity: 100 * raw / strongest }] : []);
}

/** Peaks widened to pseudo-Voigt profiles (half Gaussian, half Lorentzian) of one width, scaled to 100. */
export function powderProfile(peaks: readonly PowderPeak[], from: number, to: number, width: number, points = 4001): { readonly x: Float64Array; readonly y: Float64Array } {
  const x = Float64Array.from({ length: points }, (_, index) => from + (to - from) * index / (points - 1));
  const y = new Float64Array(points);
  const step = (to - from) / (points - 1);
  for (const { twoTheta, intensity } of peaks) {
    const reach = 40 * width;
    const last = Math.min(points - 1, Math.ceil((twoTheta + reach - from) / step));
    for (let index = Math.max(0, Math.floor((twoTheta - reach - from) / step)); index <= last; index += 1) {
      const u = ((x[index]! - twoTheta) / width) ** 2;
      y[index]! += intensity * 0.5 * (Math.exp(-4 * Math.LN2 * u) + 1 / (1 + 4 * u));
    }
  }
  const top = y.reduce((value, item) => Math.max(value, item), 0) || 1;
  return { x, y: y.map((value) => 100 * value / top) };
}

/** A measured pattern: two columns, 2θ and intensity, separated by spaces, tabs, commas or semicolons. */
export function parsePattern(text: string): { readonly x: number; readonly y: number }[] | undefined {
  const points: { x: number; y: number }[] = [];
  for (const line of text.split(/\r\n?|\n/)) {
    // "10,5;200" uses decimal commas; "10.5,200" separates columns with them.
    const fields = (/[;\t ]/.test(line.trim()) && !line.includes(".") ? line.replace(/(\d),(\d)/g, "$1.$2") : line).trim().split(/[\s,;]+/);
    const [x, y] = [Number(fields[0]), Number(fields[1])];
    if (fields.length < 2 || !fields[0] || !Number.isFinite(x) || !Number.isFinite(y)) continue; // header or comment
    points.push({ x, y });
    if (points.length > 200_000) return undefined;
  }
  if (points.length < 10 || points.some((point, index) => index > 0 && point.x <= points[index - 1]!.x)) return undefined;
  return points;
}
