import type { Bond } from "./bonds";
import type { Vec3 } from "./structure";

const NONMETALS = new Set("H He B C N O F Ne P S Cl Ar As Se Br Kr Te I Xe At Rn".split(" "));
/** Nonmetals that also sit at the centre of a polyhedron when surrounded only by O or F. */
const OXO_CENTRES = new Set(["P", "S", "As", "Se"]);
const METALLOIDS = new Set(["Si", "Ge", "Sb"]);
const MAXIMUM_NEIGHBOURS = 16;
export const isMetal = (element: string): boolean => !NONMETALS.has(element) && !METALLOIDS.has(element);

/**
 * In a compound, metal atoms closer than the sum of their radii are usually neighbours, not bonded.
 * Leaves them out when some metal is bonded to a nonmetal; in a pure metal every contact stays.
 */
export function withoutMetalContacts(bonds: readonly Bond[]): Bond[] {
  if (!bonds.some(([first, second]) => isMetal(first.element) !== isMetal(second.element))) return [...bonds];
  return bonds.filter(([first, second]) => !isMetal(first.element) || !isMetal(second.element));
}

export interface Ligand { readonly element: string; readonly position: Vec3; readonly image: boolean }
export interface Polyhedron {
  readonly element: string;
  readonly centre: Vec3;
  readonly ligands: readonly Ligand[];
  /** Flat polygons of the outer surface, as ordered indices into `ligands`. */
  readonly faces: readonly (readonly number[])[];
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Outer faces of a few points. Four coplanar points (square planar) give one flat polygon. */
export function hullFaces(points: readonly Vec3[], tolerance = 0.15): number[][] {
  const faces = new Map<string, number[]>();
  for (let i = 0; i < points.length; i += 1) for (let j = i + 1; j < points.length; j += 1) for (let k = j + 1; k < points.length; k += 1) {
    const normal = cross(sub(points[j]!, points[i]!), sub(points[k]!, points[i]!));
    const length = Math.hypot(...normal);
    if (length < 1e-6) continue;
    const unit: Vec3 = [normal[0] / length, normal[1] / length, normal[2] / length];
    const heights = points.map((point) => dot(sub(point, points[i]!), unit));
    if (heights.some((h) => h > tolerance) && heights.some((h) => h < -tolerance)) continue;
    const members = points.map((_, index) => index).filter((index) => Math.abs(heights[index]!) <= tolerance);
    const key = members.join(",");
    if (faces.has(key)) continue;
    const centre = [0, 1, 2].map((axis) => members.reduce((sum, index) => sum + points[index]![axis]!, 0) / members.length) as unknown as Vec3;
    const first = sub(points[members[0]!]!, centre);
    const second = cross(unit, first);
    const angle = (index: number) => Math.atan2(dot(sub(points[index]!, centre), second), dot(sub(points[index]!, centre), first));
    faces.set(key, [...members].sort((a, b) => angle(a) - angle(b)));
  }
  return [...faces.values()];
}

/** Coordination polyhedra (four or more neighbours) built from the bonds by distance. A display aid only. */
export function coordinationPolyhedra(bonds: readonly Bond[]): Polyhedron[] {
  const neighbours = new Map<string, { element: string; position: Vec3; ligands: Ligand[] }>();
  for (const [first, second, shift] of bonds) {
    for (const [centre, other, sign] of [[first, second, 1], [second, first, -1]] as const) {
      const allowed = !NONMETALS.has(centre.element) ? NONMETALS.has(other.element) && other.element !== "H"
        : OXO_CENTRES.has(centre.element) && (other.element === "O" || other.element === "F");
      if (!allowed) continue;
      const entry = neighbours.get(centre.id) ?? { element: centre.element, position: centre.position, ligands: [] };
      const position: Vec3 = shift ? [other.position[0] + sign * shift[0], other.position[1] + sign * shift[1], other.position[2] + sign * shift[2]] : other.position;
      entry.ligands.push({ element: other.element, position, image: Boolean(shift) });
      neighbours.set(centre.id, entry);
    }
  }
  return [...neighbours.values()].flatMap(({ element, position, ligands }) => {
    if (ligands.length < 4 || ligands.length > MAXIMUM_NEIGHBOURS) return [];
    const faces = hullFaces(ligands.map((ligand) => ligand.position));
    return faces.length ? [{ element, centre: position, ligands, faces }] : [];
  });
}
