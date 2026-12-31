import { possibleBonds, readDisorder, mainAlternative } from "./disorder";
import { angleDegrees, dihedralDegrees, distanceAngstrom } from "./measurements";
import { wholeMolecules } from "./molecules";
import { withoutMetalContacts } from "./polyhedra";
import type { AtomicSite, StructureData, Vec3 } from "./structure";
import { placed, rigidFit, type RigidFit } from "./superpose";

/** Atoms of one molecule, in one piece, and which are bonded to which, by index. */
export interface Molecule {
  readonly sites: readonly AtomicSite[];
  readonly neighbours: readonly (readonly number[])[];
  /** Atoms of its less occupied alternatives, which are left out. */
  readonly leftOut?: readonly string[];
}

/** How many equivalent pairings are tried one by one before going to a guided search. */
const EVERY_PAIRING = 5000;
const SEEDS = 400;
const MAX_STEPS = 400_000;

/** Molecules of a structure, without the less occupied alternatives of a disordered crystal. Chains, layers and frameworks are left out. */
export function moleculesToCompare(structure: StructureData): Molecule[] {
  const disorder = readDisorder(structure);
  const bonds = withoutMetalContacts(possibleBonds(structure, disorder));
  const { sites, moleculeOf, endless, count } = wholeMolecules(structure, bonds);
  const main = disorder && mainAlternative(structure, disorder);
  const members: AtomicSite[][] = Array.from({ length: count }, () => []);
  const others: AtomicSite[][] = Array.from({ length: count }, () => []);
  for (const site of sites) (!main || main.has(site.id) ? members : others)[moleculeOf.get(site.id)!]!.push(site);
  const index = new Map(members.flatMap((list) => list.map((site, i) => [site.id, i] as const)));
  const neighbours = members.map((list) => list.map(() => new Set<number>()));
  for (const [first, second] of bonds) {
    const i = index.get(first.id), j = index.get(second.id);
    if (i === undefined || j === undefined || i === j) continue;
    const of = neighbours[moleculeOf.get(first.id)!]!;
    of[i]!.add(j);
    of[j]!.add(i);
  }
  return members.flatMap((list, i) => endless.has(i) || !list.length ? [] : [{ sites: list, neighbours: neighbours[i]!.map((set) => [...set].sort((a, b) => a - b)), leftOut: others[i]!.map((site) => site.id) }]);
}

/** Labels the atoms of both molecules alike when their surroundings are alike. */
function classes(graphs: readonly (readonly (readonly number[])[])[], first: readonly (readonly string[])[]): number[][] {
  let keys = first.map((list) => [...list]);
  let known = 0;
  for (;;) {
    const numbers = new Map<string, number>();
    const numbered = keys.map((list) => list.map((key) => { if (!numbers.has(key)) numbers.set(key, numbers.size); return numbers.get(key)!; }));
    if (numbers.size === known) return numbered;
    known = numbers.size;
    keys = numbered.map((list, g) => list.map((own, i) => `${own}:${graphs[g]![i]!.map((j) => list[j]!).sort((a, b) => a - b).join()}`));
  }
}

interface Search {
  readonly a: readonly (readonly number[])[];
  readonly b: readonly (readonly number[])[];
  readonly classA: readonly number[];
  readonly classB: readonly number[];
  /** Atoms of A in the order in which they are paired: each one next to an earlier one when possible. */
  readonly order: readonly number[];
}

function prepare(a: Search["a"], b: Search["b"], first: readonly (readonly string[])[]): Search | undefined {
  const [classA, classB] = classes([a, b], first) as [number[], number[]];
  const counts = new Map<number, number>();
  for (const value of classA) counts.set(value, (counts.get(value) ?? 0) + 1);
  for (const value of classB) counts.set(value, (counts.get(value) ?? 0) - 1);
  if ([...counts.values()].some((value) => value)) return undefined;
  const size = new Map<number, number>();
  for (const value of classA) size.set(value, (size.get(value) ?? 0) + 1);
  const rare = (i: number, j: number) => size.get(classA[i]!)! - size.get(classA[j]!)! || a[j]!.length - a[i]!.length || i - j;
  const order: number[] = [];
  const taken = new Set<number>();
  const rest = a.map((_, i) => i).sort(rare);
  for (const root of rest) {
    if (taken.has(root)) continue;
    taken.add(root);
    order.push(root);
    for (let next = order.length - 1; next < order.length; next += 1) {
      for (const j of [...a[order[next]!]!].sort(rare)) if (!taken.has(j)) { taken.add(j); order.push(j); }
    }
  }
  return { a, b, classA, classB, order };
}

/**
 * Pairings of A with B that keep elements and bonds. `visit` returns false to stop. Up to `depth` atoms, the rest unpaired.
 * False if it stopped before the last one.
 */
function pairings(search: Search, visit: (pair: number[]) => boolean, options: { depth?: number; start?: readonly number[]; near?: (i: number, j: number) => number } = {}): boolean {
  const { a, b, classA, classB, order } = search;
  const { depth = order.length, start, near } = options;
  const pair = start ? [...start] : new Array<number>(a.length).fill(-1);
  const back = new Array<number>(b.length).fill(-1);
  pair.forEach((j, i) => { if (j >= 0) back[j] = i; });
  let steps = 0;
  const fits = (i: number, j: number) => {
    if (back[j] !== -1 || classA[i] !== classB[j]) return false;
    let mine = 0, theirs = 0;
    for (const k of a[i]!) if (pair[k]! >= 0) { if (!b[j]!.includes(pair[k]!)) return false; mine += 1; }
    for (const k of b[j]!) if (back[k]! >= 0) theirs += 1;
    return mine === theirs;
  };
  const go = (at: number): boolean => {
    if (at === depth) return visit(pair);
    const i = order[at]!;
    if (pair[i]! >= 0) return go(at + 1);
    if ((steps += 1) > MAX_STEPS) return false;
    const next = a[i]!.find((k) => pair[k]! >= 0);
    const options = (next === undefined ? b.map((_, j) => j) : [...b[pair[next]!]!]).filter((j) => fits(i, j));
    if (near) options.sort((j, k) => near(i, j) - near(i, k));
    for (const j of options) {
      pair[i] = j; back[j] = i;
      const more = go(at + 1);
      pair[i] = -1; back[j] = -1;
      if (!more) return false;
    }
    return true;
  };
  return go(0);
}

const distance2 = (p: Vec3, q: Vec3) => (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2;

/** Pairing with the smallest root-mean-square deviation. */
function bestPairing(search: Search, fixed: readonly Vec3[], moving: readonly Vec3[]): { pair: number[]; fit: RigidFit; complete: boolean } | undefined {
  let best: { pair: number[]; fit: RigidFit } | undefined;
  let tried = 0;
  const consider = (pair: readonly number[]) => {
    const fit = rigidFit(pair.map((j) => moving[j]!), fixed);
    if (fit && (!best || fit.rmsd < best.fit.rmsd - 1e-9)) best = { pair: [...pair], fit };
    return fit;
  };
  const all = pairings(search, (pair) => { tried += 1; if (tried > EVERY_PAIRING) return false; consider(pair); return true; });
  if (all) return best && { ...best, complete: true };
  // Too many to try all: from each way of placing the first atoms, pair the others with the nearest one allowed.
  const seeds = new Map<string, number[]>();
  for (let depth = Math.min(3, search.order.length); depth <= search.order.length; depth += 1) {
    const level = new Map<string, number[]>();
    pairings(search, (pair) => { level.set(pair.join(), [...pair]); return level.size <= SEEDS; }, { depth });
    if (level.size > SEEDS && seeds.size) break;
    for (const [key, pair] of level) seeds.set(key, pair);
    if (level.size > SEEDS || seeds.size > 4 * SEEDS) break;
  }
  for (const seed of seeds.values()) {
    const known = seed.flatMap((j, i) => j >= 0 ? [i] : []);
    let fit = rigidFit(known.map((i) => moving[seed[i]!]!), known.map((i) => fixed[i]!));
    let last = Infinity;
    for (let round = 0; round < 8 && fit; round += 1) {
      const at = moving.map((point) => placed(fit!, point));
      let found: number[] | undefined;
      pairings(search, (pair) => { found = [...pair]; return false; }, { start: round ? new Array<number>(fixed.length).fill(-1) : seed, near: (i, j) => distance2(fixed[i]!, at[j]!) });
      fit = found && consider(found);
      if (!fit || fit.rmsd > last - 1e-6) break;
      last = fit.rmsd;
    }
  }
  return best && { ...best, complete: false };
}

export interface Comparison {
  /** Paired atoms, those that are not hydrogen first. `b` is the second molecule as it was, or its mirror image. */
  readonly pairs: readonly { readonly a: AtomicSite; readonly b: AtomicSite; readonly placed: Vec3; readonly deviation: number }[];
  /** Pairs that are not hydrogen: only they decide the superposition. All of them, if there is nothing else. */
  readonly fitted: number;
  readonly rmsd: number;
  /** With hydrogens, in the same superposition; missing if one of the two has not the same ones. */
  readonly rmsdAll: number | undefined;
  /** The other one, all its atoms, placed on the first. */
  readonly superposed: Molecule;
  /** Paired by their order in the files, because their bonds are not the same ones. */
  readonly byOrder: boolean;
  /** Whether every equivalent pairing was tried. */
  readonly complete: boolean;
  /** Bonds of the first, by position in `pairs`; with `byOrder`, also those only in the second. */
  readonly bonds: readonly (readonly [number, number])[];
}

export type NoComparison = "atoms" | "bonds";

const heavyOf = ({ sites }: Molecule) => { const heavy = sites.flatMap((site, i) => site.element === "H" ? [] : [i]); return heavy.length ? heavy : sites.map((_, i) => i); };
const mirror = (sites: readonly AtomicSite[]): AtomicSite[] => sites.map((site) => ({ ...site, position: [-site.position[0], -site.position[1], -site.position[2]] }));

/** Superposes the second molecule on the first, atoms paired by element and bonds, with the least deviation of those that are not hydrogen. */
export function compareMolecules(first: Molecule, other: Molecule, mirrored = false): Comparison | NoComparison {
  const second: Molecule = mirrored ? { ...other, sites: mirror(other.sites) } : other;
  const [heavyA, heavyB] = [heavyOf(first), heavyOf(second)];
  const composition = (molecule: Molecule, list: readonly number[]) => list.map((i) => molecule.sites[i]!.element).sort().join();
  if (composition(first, heavyA) !== composition(second, heavyB)) return "atoms";
  const parts = [[first, heavyA], [second, heavyB]] as const;
  const graphs = parts.map(([molecule, heavy]) => { const place = new Map(heavy.map((i, at) => [i, at])); return heavy.map((i) => molecule.neighbours[i]!.flatMap((j) => place.get(j) ?? [])); }) as [number[][], number[][]];
  const hydrogens = parts.map(([molecule, heavy]) => { const known = new Set(heavy); return heavy.map((i) => molecule.neighbours[i]!.filter((j) => !known.has(j))); }) as [number[][], number[][]];
  const names = (withHydrogens: boolean) => parts.map(([molecule, heavy], g) => heavy.map((i, at) => `${molecule.sites[i]!.element}${withHydrogens ? hydrogens[g]![at]!.length : ""}`));
  const fixed = heavyA.map((i) => first.sites[i]!.position), moving = heavyB.map((i) => second.sites[i]!.position);
  const search = prepare(graphs[0], graphs[1], names(true)) ?? prepare(graphs[0], graphs[1], names(false));
  let best = search && bestPairing(search, fixed, moving);
  let byOrder = false;
  if (!best) {
    // A bond that the distance no longer gives, as in some optimised complexes: the order of the files still pairs the atoms.
    if (!heavyA.every((i, at) => first.sites[i]!.element === second.sites[heavyB[at]!]!.element)) return "bonds";
    const pair = heavyA.map((_, at) => at);
    const fit = rigidFit(moving, fixed);
    if (!fit) return "bonds";
    best = { pair, fit, complete: true };
    byOrder = true;
  }
  const { pair, fit, complete } = best;
  const at = second.sites.map((site) => placed(fit, site.position));
  const couples: [number, number][] = pair.map((j, i) => [heavyA[i]!, heavyB[j]!]);
  const total = (molecule: Molecule) => molecule.sites.length;
  let withHydrogens = total(first) === total(second) && total(first) > heavyA.length;
  if (withHydrogens) {
    const taken = new Set<number>();
    const extra: [number, number][] = [];
    pair.forEach((j, i) => {
      const mine = hydrogens[0][i]!.filter((h) => !taken.has(h)), theirs = hydrogens[1][j]!.filter((h) => !taken.has(-1 - h));
      if (mine.length !== theirs.length) { withHydrogens = false; return; }
      const match = nearestAssignment(mine.map((h) => first.sites[h]!.position), theirs.map((h) => at[h]!));
      mine.forEach((h, k) => { extra.push([h, theirs[match[k]!]!]); taken.add(h); taken.add(-1 - theirs[match[k]!]!); });
    });
    if (extra.length + couples.length !== total(first)) withHydrogens = false;
    if (withHydrogens) couples.push(...extra);
  }
  const pairs = couples.map(([i, j]) => ({ a: first.sites[i]!, b: second.sites[j]!, placed: at[j]!, deviation: Math.sqrt(distance2(first.sites[i]!.position, at[j]!)) }));
  const placeA = new Map(couples.map(([i], k) => [i, k])), placeB = new Map(couples.map(([, j], k) => [j, k]));
  const bonds = new Map<string, readonly [number, number]>();
  const collect = (molecule: Molecule, place: ReadonlyMap<number, number>) => molecule.neighbours.forEach((list, i) => list.forEach((j) => {
    const [p, q] = [place.get(i), place.get(j)];
    if (p !== undefined && q !== undefined && p < q) bonds.set(`${p}:${q}`, [p, q]);
  }));
  collect(first, placeA);
  if (byOrder) collect(second, placeB);
  return {
    pairs, fitted: heavyA.length, rmsd: fit.rmsd, byOrder, complete,
    rmsdAll: withHydrogens ? Math.sqrt(pairs.reduce((sum, item) => sum + item.deviation ** 2, 0) / pairs.length) : undefined,
    superposed: { sites: second.sites.map((site, i) => ({ ...site, position: at[i]! })), neighbours: second.neighbours },
    bonds: [...bonds.values()].sort((p, q) => p[0] - q[0] || p[1] - q[1]),
  };
}

/** Index of the point of `to` for each one of `from`, with the least sum of squared distances. Up to six points, every order is tried. */
function nearestAssignment(from: readonly Vec3[], to: readonly Vec3[]): number[] {
  if (from.length > 6) {
    const free = new Set(to.keys());
    return from.map((point) => { const j = [...free].reduce((best, k) => distance2(point, to[k]!) < distance2(point, to[best]!) ? k : best); free.delete(j); return j; });
  }
  let best: number[] = [], least = Infinity;
  const go = (chosen: number[], sum: number) => {
    if (sum >= least) return;
    if (chosen.length === from.length) { best = chosen; least = sum; return; }
    to.forEach((point, j) => { if (!chosen.includes(j)) go([...chosen, j], sum + distance2(from[chosen.length]!, point)); });
  };
  go([], 0);
  return best;
}

export interface ComparedValue {
  readonly kind: "distance" | "angle" | "dihedral";
  /** Positions in `pairs`. */
  readonly atoms: readonly number[];
  readonly first: number;
  readonly second: number;
  /** Second minus first; for dihedrals, the short way round. */
  readonly difference: number;
}

/** Bond distances, bond angles and dihedrals of both molecules, without hydrogens unless asked for. */
export function comparedValues({ pairs, fitted, bonds }: Comparison, withHydrogens = false): ComparedValue[] {
  const count = withHydrogens ? pairs.length : fitted;
  const joined = bonds.filter(([i, j]) => i < count && j < count);
  const around: number[][] = Array.from({ length: count }, () => []);
  for (const [i, j] of joined) { around[i]!.push(j); around[j]!.push(i); }
  const measure = (kind: ComparedValue["kind"], atoms: readonly number[], of: (points: Vec3[]) => number): ComparedValue => {
    const first = of(atoms.map((i) => pairs[i]!.a.position)), second = of(atoms.map((i) => pairs[i]!.placed));
    const raw = second - first;
    return { kind, atoms, first, second, difference: kind === "dihedral" ? raw - 360 * Math.round(raw / 360) : raw };
  };
  const angle = ([p, q, r]: Vec3[]) => angleDegrees(p!, q!, r!);
  const values = joined.map((bond) => measure("distance", bond, ([p, q]) => distanceAngstrom(p!, q!)));
  around.forEach((list, centre) => list.forEach((i, at) => list.slice(at + 1).forEach((j) => values.push(measure("angle", [i, centre, j], angle)))));
  const straight = (atoms: number[]) => { const { first, second } = measure("angle", atoms, angle); return first > 170 || second > 170; };
  for (const [i, j] of joined) {
    for (const h of around[i]!) for (const k of around[j]!) {
      if (h === j || k === i || h === k || straight([h, i, j]) || straight([i, j, k])) continue;
      values.push(measure("dihedral", [h, i, j, k], ([p, q, r, s]) => dihedralDegrees(p!, q!, r!, s!)));
    }
  }
  return values;
}

/** Larger ones, such as proteins, have a comparison of their own. */
export const MAX_COMPARED_ATOMS = 400;
const MAX_CANDIDATES = 12;

export interface Match { readonly comparison: Comparison; readonly molecule: Molecule }
export type MatchProblem = NoComparison | "endless" | "size" | "alone";

/** Symmetry copies of a crystal are the same molecule. */
function independent(structure: StructureData, molecules: readonly Molecule[]): Map<string, Molecule> {
  const key = (molecule: Molecule, index: number) => structure.format === "cif" ? [...new Set(molecule.sites.map((site) => site.id.split(":")[0]))].sort().join() : String(index);
  const found = new Map<string, Molecule>();
  molecules.forEach((molecule, index) => { const name = key(molecule, index); if (!found.has(name)) found.set(name, molecule); });
  return found;
}

/** Every atom of a file without cell, for complexes and pairs that the distances leave in several pieces. */
function together(molecules: readonly Molecule[], structure: StructureData): Molecule | undefined {
  if (structure.cell || molecules.length < 2) return undefined;
  const place = new Map(structure.sites.map((site, i) => [site.id, i]));
  const neighbours: (readonly number[])[] = [];
  for (const molecule of molecules) molecule.sites.forEach((site, i) => { neighbours[place.get(site.id)!] = molecule.neighbours[i]!.map((j) => place.get(molecule.sites[j]!.id)!); });
  return neighbours.filter(Boolean).length === structure.sites.length ? { sites: structure.sites, neighbours } : undefined;
}

/** Compares the molecule of an atom with those of another structure, or with the other ones of its own, best first. */
export function findMatches(structure: StructureData, siteId: string | undefined, other: StructureData | undefined, mirrored = false): readonly Match[] | MatchProblem {
  const mine = moleculesToCompare(structure);
  const has = (molecule: Molecule) => molecule.sites.some((site) => site.id === siteId) || molecule.leftOut?.includes(siteId ?? "");
  const own = mine.find(has) ?? (siteId === undefined || other === undefined ? mine[0] : undefined);
  if (!own) return "endless";
  const theirs = other ? moleculesToCompare(other) : [];
  const candidates = other ? [...independent(other, theirs).values()]
    : [...independent(structure, [own, ...mine.filter((item) => item !== own)]).values()].slice(1);
  if (!candidates.length) return other ? "endless" : "alone";
  const everything = other && together(theirs, other), all = together(mine, structure);
  let problem: MatchProblem = "atoms";
  for (const [first, list] of [[own, candidates], [own, everything ? [everything] : []], [all, everything ? [everything] : other ? candidates : []]] as const) {
    if (!first) continue;
    if (heavyOf(first).length > MAX_COMPARED_ATOMS) { problem = "size"; continue; }
    const matches: Match[] = [];
    for (const molecule of list) {
      const comparison = compareMolecules(first, molecule, mirrored);
      if (typeof comparison !== "string") matches.push({ comparison, molecule });
      else if (comparison === "bonds") problem = "bonds";
      if (matches.length === MAX_CANDIDATES) break;
    }
    if (matches.length) return matches.sort((p, q) => Number(p.comparison.byOrder) - Number(q.comparison.byOrder) || p.comparison.rmsd - q.comparison.rmsd);
  }
  return problem;
}
