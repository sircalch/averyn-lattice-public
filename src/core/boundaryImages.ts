import type { Polyhedron } from "./polyhedra";
import { cartesianToFractional, type AtomicSite, type Cell, type Vec3 } from "./structure";

const FACE_TOLERANCE_ANGSTROM = 0.05;

type Periodic = readonly [boolean, boolean, boolean];

/** Lattice translations that take a point on a face, edge or corner of the cell to its equivalent ones. */
export function faceShifts(position: Vec3, cell: Cell, pbc: Periodic): Vec3[] {
  const fractional = cartesianToFractional(position, cell);
  const steps = fractional.map((value, axis) => {
    const tolerance = FACE_TOLERANCE_ANGSTROM / cell.lengths[axis]!;
    if (!pbc[axis]) return [0];
    return Math.abs(value) <= tolerance ? [0, 1] : Math.abs(value - 1) <= tolerance ? [0, -1] : [0];
  });
  const shifts: Vec3[] = [];
  for (const i of steps[0]!) for (const j of steps[1]!) for (const k of steps[2]!) {
    if (!i && !j && !k) continue;
    shifts.push([0, 1, 2].map((axis) => i * cell.vectors[0][axis]! + j * cell.vectors[1][axis]! + k * cell.vectors[2][axis]!) as unknown as Vec3);
  }
  return shifts;
}

const moved = (position: Vec3, shift: Vec3): Vec3 => [position[0] + shift[0], position[1] + shift[1], position[2] + shift[2]];

/** Copies that complete the drawn cell, as crystal viewers show it. A display aid: they are not part of the structure. */
export function boundaryImages(sites: readonly AtomicSite[], cell: Cell, pbc: Periodic): { readonly site: AtomicSite; readonly original: string }[] {
  const ids = new Set(sites.map((site) => site.id));
  return sites.flatMap((site) => faceShifts(site.position, cell, pbc).map((shift, index) => {
    let id = `${site.id}~${index + 1}`;
    while (ids.has(id)) id += "~";
    ids.add(id);
    return { site: { ...site, id, position: moved(site.position, shift) }, original: site.id };
  }));
}

export function boundaryPolyhedra(polyhedra: readonly Polyhedron[], cell: Cell, pbc: Periodic): Polyhedron[] {
  return polyhedra.flatMap((item) => faceShifts(item.centre, cell, pbc).map((shift) => ({
    ...item,
    centre: moved(item.centre, shift),
    ligands: item.ligands.map((ligand) => ({ ...ligand, position: moved(ligand.position, shift), image: true })),
  })));
}
