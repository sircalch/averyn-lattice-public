import { apply, determinant3, identity, integerKernel, inverse3, latticeBasis, product, smithForm, transpose, type Matrix } from "./integerMatrix";
import { operationsFromHall, spaceGroupSettings, type SpaceGroupSetting, type SymmetryOperation } from "./spaceGroup";
import type { AtomicSite, StructureData, Vec3 } from "./structure";

export const MAX_SYMMETRY_SITES = 2000;

export interface UniqueSite {
  readonly site: AtomicSite;
  /** In the conventional cell, placed exactly on its symmetry element. */
  readonly fractional: Vec3;
  /** Equivalent positions in the conventional cell. */
  readonly multiplicity: number;
}

export interface FoundSymmetry {
  readonly number: number;
  readonly symbol: string;
  readonly setting: SpaceGroupSetting;
  /** Å actually used: lower than requested when the operations found did not form a group. */
  readonly tolerance: number;
  /** Lengths in Å and angles in degrees of the conventional cell, averaged over the symmetry. */
  readonly parameters: { readonly lengths: Vec3; readonly angles: Vec3 };
  readonly operations: readonly SymmetryOperation[];
  readonly unique: readonly UniqueSite[];
  /** A reduced primitive cell, in the orientation of the structure. */
  readonly primitive: { readonly vectors: readonly [Vec3, Vec3, Vec3]; readonly sites: readonly { readonly site: AtomicSite; readonly position: Vec3 }[] };
}

interface Atom { readonly key: string; readonly site: AtomicSite; readonly x: number[] }
interface Operation { readonly W: number[][]; readonly w: number[] }

const norm = (vector: readonly number[]) => Math.hypot(...vector);
const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const wrap = (value: number) => value - Math.floor(value);
const centred = (value: number) => value - Math.round(value);

/** Finds the atom of a kind nearest to a fractional position in a periodic cell. */
class Finder {
  private readonly kinds = new Map<string, { x: number; index: number }[]>();
  private readonly toCartesian: number[][];
  private readonly spacing: number;

  /** `vectors` are the rows of the cell. */
  constructor(private readonly atoms: readonly Atom[], vectors: Matrix) {
    this.toCartesian = transpose(vectors);
    // Distance between the planes x = 0 and x = 1.
    this.spacing = 1 / norm(inverse3(this.toCartesian)[0]!);
    atoms.forEach((atom, index) => {
      const list = this.kinds.get(atom.key) ?? [];
      list.push({ x: wrap(atom.x[0]!), index });
      this.kinds.set(atom.key, list);
    });
    for (const list of this.kinds.values()) list.sort((a, b) => a.x - b.x);
  }

  /** Offset in fractions from the position to the atom, if one lies within `limit` Å. */
  near(key: string, position: readonly number[], limit: number): { index: number; offset: number[]; distance: number } | undefined {
    const list = this.kinds.get(key)!;
    const width = limit / this.spacing;
    const x = wrap(position[0]!);
    let best: { index: number; offset: number[]; distance: number } | undefined;
    for (const start of [x, x - 1, x + 1]) {
      let low = 0, high = list.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (list[middle]!.x < start - width) low = middle + 1; else high = middle;
      }
      for (; low < list.length && list[low]!.x <= start + width; low += 1) {
        const { index } = list[low]!;
        const offset = this.atoms[index]!.x.map((value, axis) => centred(value - position[axis]!));
        const distance = norm(apply(this.toCartesian, offset));
        if (distance <= limit && (!best || distance < best.distance)) best = { index, offset, distance };
      }
    }
    return best;
  }
}

/** The translation that completes a rotation, refined over all atoms, if it maps the structure onto itself. */
function completes(atoms: readonly Atom[], finder: Finder, cartesian: Matrix, W: Matrix, start: readonly number[], tolerance: number): number[] | undefined {
  const offsets: number[][] = [];
  for (const atom of atoms) {
    const found = finder.near(atom.key, apply(W, atom.x).map((value, axis) => value + start[axis]!), 2 * tolerance);
    if (!found) return undefined;
    offsets.push(found.offset);
  }
  const mean = [0, 1, 2].map((axis) => offsets.reduce((sum, offset) => sum + offset[axis]!, 0) / offsets.length);
  if (offsets.some((offset) => norm(apply(cartesian, offset.map((value, axis) => value - mean[axis]!))) > tolerance)) return undefined;
  return start.map((value, axis) => value + mean[axis]!);
}

function reduced(vectors: Matrix): number[][] {
  let basis = vectors.map((vector) => [...vector]);
  for (let round = 0; round < 100; round += 1) {
    basis.sort((a, b) => norm(a) - norm(b));
    const [a, b, c] = basis as [number[], number[], number[]];
    const factor = Math.round(dot(a, b) / dot(a, a));
    if (factor) { basis = [a, b.map((value, axis) => value - factor * a[axis]!), c]; continue; }
    let best = c;
    for (let i = -2; i <= 2; i += 1) for (let j = -2; j <= 2; j += 1) {
      const other = c.map((value, axis) => value + i * a[axis]! + j * b[axis]!);
      if (norm(other) < norm(best) - 1e-9) best = other;
    }
    if (best === c) break;
    basis = [a, b, best];
  }
  return determinant3(basis) < 0 ? basis.map((vector) => vector.map((value) => -value)) : basis;
}

/** Integer matrices (columns: images of the axes) that keep the lengths and angles of a reduced cell. */
function latticeRotations(vectors: Matrix, tolerance: number): number[][][] {
  const lengths = vectors.map(norm);
  const candidates: { n: number[]; v: number[] }[][] = [[], [], []];
  for (let i = -2; i <= 2; i += 1) for (let j = -2; j <= 2; j += 1) for (let k = -2; k <= 2; k += 1) {
    const v = [0, 1, 2].map((axis) => i * vectors[0]![axis]! + j * vectors[1]![axis]! + k * vectors[2]![axis]!);
    lengths.forEach((length, axis) => { if (Math.abs(norm(v) - length) < tolerance) candidates[axis]!.push({ n: [i, j, k], v }); });
  }
  const fits = (u: readonly number[], v: readonly number[], i: number, j: number) => Math.abs(dot(u, v) - dot(vectors[i]!, vectors[j]!)) < tolerance * Math.max(lengths[i]!, lengths[j]!);
  const found: number[][][] = [];
  for (const a of candidates[0]!) for (const b of candidates[1]!) {
    if (!fits(a.v, b.v, 0, 1)) continue;
    for (const c of candidates[2]!) {
      if (!fits(a.v, c.v, 0, 2) || !fits(b.v, c.v, 1, 2)) continue;
      const W = transpose([a.n, b.n, c.n]);
      if (Math.abs(determinant3(W)) === 1) found.push(W);
    }
  }
  return found;
}

const keyOf = (W: Matrix) => W.map((row) => row.join()).join();
/** Trace and determinant tell the ten kinds of crystallographic rotation apart. */
const kindOf = (W: Matrix) => `${W[0]![0]! + W[1]![1]! + W[2]![2]!}/${determinant3(W)}`;
const signature = (rotations: readonly Matrix[]) => rotations.map(kindOf).sort().join(" ");

function closed(operations: readonly Operation[]): boolean {
  const known = new Map(operations.map((operation) => [keyOf(operation.W), operation]));
  if (known.size !== operations.length) return false;
  return operations.every((a) => operations.every((b) => {
    const c = known.get(keyOf(product(a.W, b.W)));
    // The translations must agree too; the tolerance is far below the smallest fraction, one sixth.
    return c && apply(a.W, b.w).every((value, axis) => Math.abs(centred(value + a.w[axis]! - c.w[axis]!)) < 0.06);
  }));
}

interface Reference {
  readonly setting: SpaceGroupSetting;
  readonly operations: readonly SymmetryOperation[];
  /** Columns: a primitive basis in the conventional cell. */
  readonly primitive: number[][];
  readonly generators: readonly Operation[];
  readonly signature: string;
}

let references: readonly Reference[] | undefined;
/** One conventional setting of each of the 230 groups, with its generators in a primitive basis. */
function referenceGroups(): readonly Reference[] {
  references ??= Array.from({ length: 230 }, (_, index) => {
    const settings = spaceGroupSettings().filter((setting) => setting.number === index + 1);
    // With two origins, the one on the inversion centre; the first line has the usual axes.
    const setting = settings.find((item) => item.choice === "2") ?? settings[0]!;
    const operations = operationsFromHall(setting.hall);
    const isIdentity = (operation: SymmetryOperation) => operation.slice(0, 9).join() === "1,0,0,0,1,0,0,0,1";
    const primitive = transpose(latticeBasis([[24, 0, 0], [0, 24, 0], [0, 0, 24], ...operations.filter(isIdentity).map((operation) => operation.slice(9))]).map((row) => row.map((value) => value / 24)));
    const back = inverse3(primitive);
    const unique = new Map<string, Operation>();
    for (const operation of operations) {
      const rotation = [0, 3, 6].map((at) => operation.slice(at, at + 3));
      const W = product(product(back, rotation), primitive).map((row) => row.map((value) => Math.round(value) + 0));
      if (!unique.has(keyOf(W))) unique.set(keyOf(W), { W, w: apply(back, operation.slice(9).map((value) => value / 24)) });
    }
    const all = [...unique.values()];
    const orderOf = (W: Matrix) => { let power = W, order = 1; while (keyOf(power) !== keyOf(identity(3))) { power = product(power, W); order += 1; } return order; };
    const generators: Operation[] = [];
    let generated = new Map([[keyOf(identity(3)), identity(3)]]);
    for (const operation of all.map((item) => ({ item, order: orderOf(item.W) })).sort((a, b) => b.order - a.order).map(({ item }) => item)) {
      if (generated.has(keyOf(operation.W))) continue;
      generators.push(operation);
      generated = new Map([[keyOf(identity(3)), identity(3)]]);
      for (const element of generated.values()) for (const { W } of generators) {
        const next = product(W, element).map((row) => row.map((value) => value + 0));
        if (!generated.has(keyOf(next))) generated.set(keyOf(next), next);
      }
    }
    return { setting, operations, primitive, generators, signature: signature(all.map((item) => item.W)) };
  });
  return references;
}

interface Match { readonly reference: Reference; readonly P: number[][]; readonly origin: number[] }

/**
 * Finds the change of basis P and origin that turn the operations found, in a primitive basis, into
 * those of a tabulated group. The matrices P with W·P = P·W′ for every generator form a lattice of
 * integer matrices, searched among its short elements.
 */
function identify(operations: readonly Operation[], vectors: Matrix): Match | undefined {
  const mine = signature(operations.map((operation) => operation.W));
  for (const reference of referenceGroups()) {
    if (reference.signature !== mine) continue;
    if (reference.setting.number <= 2) return { reference, P: identity(3), origin: reference.setting.number === 1 ? [0, 0, 0] : operations.find(({ W }) => W[0]![0] === -1)!.w.map((value) => value / 2) };
    const toConventional = inverse3(reference.primitive);
    let best: (Match & { size: number }) | undefined;
    const attempt = (chosen: readonly Operation[]) => {
      const { generators } = reference;
      if (chosen.length < generators.length) {
        const kind = kindOf(generators[chosen.length]!.W);
        for (const operation of operations) if (kindOf(operation.W) === kind && !chosen.includes(operation)) attempt([...chosen, operation]);
        return;
      }
      const equations: number[][] = [];
      chosen.forEach(({ W }, index) => {
        const R = generators[index]!.W;
        for (let i = 0; i < 3; i += 1) for (let j = 0; j < 3; j += 1) {
          const row = Array<number>(9).fill(0);
          for (let k = 0; k < 3; k += 1) { row[3 * k + j]! += W[i]![k]!; row[3 * i + k]! -= R[k]![j]!; }
          equations.push(row);
        }
      });
      const kernel = integerKernel(equations);
      if (!kernel.length) return;
      const shift = smithForm(chosen.flatMap(({ W }) => W.map((row, i) => row.map((value, j) => value - (i === j ? 1 : 0)))));
      const range = kernel.length === 1 ? 1 : kernel.length === 2 ? 3 : 2;
      const factors = Array<number>(kernel.length).fill(-range);
      for (;;) {
        const flat = Array.from({ length: 9 }, (_, index) => kernel.reduce((sum, vector, n) => sum + factors[n]! * vector[index]!, 0));
        let P = [0, 3, 6].map((at) => flat.slice(at, at + 3));
        // Only right-handed changes of basis: P 41 and P 43 are different groups.
        if (determinant3(P) === -1) P = P.map((row) => row.map((value) => -value + 0));
        if (determinant3(P) === 1) {
          const conventional = product(transpose(product(P, toConventional)), vectors);
          const size = conventional.reduce((sum, vector) => sum + norm(vector), 0);
          if (!best || size < best.size - 1e-6) {
            // (W − 1)·origin must equal P·w′ − w up to whole cells.
            const wanted = chosen.flatMap(({ w }, index) => apply(P, generators[index]!.w).map((value, axis) => value - w[axis]!));
            const turned = apply(shift.left, wanted);
            if (turned.every((value, index) => shift.diagonal[index] || Math.abs(centred(value)) < 0.06)) {
              const origin = apply(shift.right, [0, 1, 2].map((index) => shift.diagonal[index] ? turned[index]! / shift.diagonal[index]! : 0));
              best = { reference, P, origin, size };
            }
          }
        }
        let place = 0;
        while (place < factors.length && factors[place] === range) { factors[place] = -range; place += 1; }
        if (place === factors.length) break;
        factors[place]! += 1;
      }
    };
    attempt([]);
    if (best) return best;
  }
  return undefined;
}

function search(structure: StructureData, tolerance: number): FoundSymmetry | undefined {
  const vectors = structure.cell!.vectors;
  const toFraction = inverse3(transpose(vectors));
  const keyed = (site: AtomicSite) => `${site.element}|${site.isotopeMassNumber ?? ""}|${(site.occupancy ?? 1).toFixed(3)}`;
  const atoms: Atom[] = structure.sites.map((site) => ({ key: keyed(site), site, x: apply(toFraction, site.position) }));
  const rarest = (list: readonly Atom[]) => {
    const counts = new Map<string, Atom[]>();
    for (const atom of list) counts.set(atom.key, [...(counts.get(atom.key) ?? []), atom]);
    return [...counts.values()].reduce((best, group) => group.length < best.length ? group : best);
  };

  // Pure translations, which make the primitive cell smaller than the one given.
  const finder = new Finder(atoms, vectors);
  const probes = rarest(atoms);
  const translations = probes.flatMap((probe) => {
    const found = completes(atoms, finder, transpose(vectors), identity(3), probe.x.map((value, axis) => value - probes[0]!.x[axis]!), tolerance);
    return found ? [found] : [];
  });
  const count = translations.length;
  const basis = latticeBasis([[count, 0, 0], [0, count, 0], [0, 0, count], ...translations.map((vector) => vector.map((value) => Math.round(value * count) + 0))]).map((row) => row.map((value) => value / count));
  if (basis.length !== 3 || Math.abs(Math.abs(determinant3(basis)) * count - 1) > 1e-6) return undefined;
  const primitive = reduced(product(basis, vectors));
  const toPrimitive = inverse3(transpose(primitive));
  const inPrimitive: Atom[] = atoms.map((atom) => ({ ...atom, x: apply(toPrimitive, atom.site.position) }));
  const all = new Finder(inPrimitive, primitive);
  const kept: Atom[] = [];
  const kinds = new Map<string, Atom[]>();
  for (const atom of inPrimitive) {
    const same = kinds.get(atom.key) ?? [];
    if (same.some((other) => norm(apply(transpose(primitive), other.x.map((value, axis) => centred(value - atom.x[axis]!)))) <= 2 * tolerance)) continue;
    same.push(atom);
    kinds.set(atom.key, same);
    kept.push(atom);
  }
  if (kept.length * count !== atoms.length) return undefined;

  const start = rarest(kept);
  const operations: Operation[] = [];
  for (const W of latticeRotations(primitive, tolerance)) {
    const image = apply(W, start[0]!.x);
    for (const target of start) {
      const w = completes(kept, all, transpose(primitive), W, target.x.map((value, axis) => value - image[axis]!), tolerance);
      if (w) { operations.push({ W, w }); break; }
    }
  }
  if (!operations.length || !closed(operations)) return undefined;
  const match = identify(operations, primitive);
  if (!match) return undefined;

  const { reference, P, origin } = match;
  const toConventional = inverse3(reference.primitive);
  const conventional = product(transpose(product(P, toConventional)), primitive);
  const rotations = [...new Map(reference.operations.map((operation) => [operation.slice(0, 9).join(), [0, 3, 6].map((at) => operation.slice(at, at + 3))])).values()];
  const metric = product(conventional, transpose(conventional));
  const mean = rotations.map((W) => product(product(transpose(W), metric), W)).reduce((sum, one) => sum.map((row, i) => row.map((value, j) => value + one[i]![j]!))).map((row) => row.map((value) => value / rotations.length));
  const lengths = [0, 1, 2].map((axis) => Math.sqrt(mean[axis]![axis]!)) as unknown as Vec3;
  const angles = [[1, 2], [0, 2], [0, 1]].map(([i, j]) => Math.acos(mean[i!]![j!]! / (lengths[i!]! * lengths[j!]!)) * 180 / Math.PI) as unknown as Vec3;

  // One atom of each set of equivalent ones, averaged over the operations that leave it in place.
  const change = product(reference.primitive, inverse3(P));
  const placed: Atom[] = kept.map((atom) => ({ ...atom, x: apply(change, atom.x.map((value, axis) => value - origin[axis]!)) }));
  const cartesian = transpose(conventional);
  const perAtom = reference.operations.length / operations.length;
  const taken = new Set<number>();
  const unique: UniqueSite[] = [];
  const back = inverse3(reference.primitive);
  // Compared in the primitive cell, where each atom appears once.
  const again = new Finder(placed.map((atom) => ({ ...atom, x: apply(back, atom.x) })), product(transpose(reference.primitive), conventional));
  for (const [index, atom] of placed.entries()) {
    if (taken.has(index)) continue;
    let fixed = 0;
    const sum = [0, 0, 0];
    const orbit = new Set<number>();
    for (const operation of reference.operations) {
      const image = [0, 1, 2].map((row) => operation[3 * row]! * atom.x[0]! + operation[3 * row + 1]! * atom.x[1]! + operation[3 * row + 2]! * atom.x[2]! + operation[9 + row]! / 24);
      const found = again.near(atom.key, apply(back, image), 4 * tolerance);
      if (!found) return undefined;
      orbit.add(found.index);
      const offset = image.map((value, axis) => centred(value - atom.x[axis]!));
      if (found.index === index && norm(apply(cartesian, offset)) <= 4 * tolerance) {
        fixed += 1;
        offset.forEach((value, axis) => { sum[axis]! += value; });
      }
    }
    const multiplicity = reference.operations.length / fixed;
    if (multiplicity !== orbit.size * perAtom) return undefined;
    orbit.forEach((member) => taken.add(member));
    unique.push({ site: atom.site, fractional: atom.x.map((value, axis) => wrap(wrap(value + sum[axis]! / fixed) + 1e-10) - 1e-10) as unknown as Vec3, multiplicity });
  }
  const { setting } = reference;
  return {
    number: setting.number,
    // Monoclinic lines give the full name first and the usual short one after it.
    symbol: setting.number >= 3 && setting.number <= 15 ? setting.names[1]! : setting.names[0]!,
    setting, tolerance, parameters: { lengths, angles }, operations: reference.operations, unique,
    primitive: { vectors: primitive as unknown as [Vec3, Vec3, Vec3], sites: kept.map(({ site, x }) => ({ site, position: apply(transpose(primitive), x.map(wrap)) as unknown as Vec3 })) },
  };
}

/**
 * Space group of a crystal: atoms count as equivalent when an operation brings one within `tolerance` Å
 * of another of the same element, isotope and occupancy. If the result is not a group, a smaller
 * tolerance is tried.
 */
export function findSymmetry(structure: StructureData, tolerance = 0.01): FoundSymmetry | undefined {
  if (!structure.cell || !structure.pbc.every(Boolean) || !structure.sites.length || structure.sites.length > MAX_SYMMETRY_SITES) return undefined;
  for (let used = tolerance; used > tolerance / 50; used *= 0.7) {
    const found = search(structure, used);
    if (found) return found;
  }
  return undefined;
}

export function crystalSystem(number: number): "triclinic" | "monoclinic" | "orthorhombic" | "tetragonal" | "trigonal" | "hexagonal" | "cubic" {
  return number <= 2 ? "triclinic" : number <= 15 ? "monoclinic" : number <= 74 ? "orthorhombic" : number <= 142 ? "tetragonal" : number <= 167 ? "trigonal" : number <= 194 ? "hexagonal" : "cubic";
}
