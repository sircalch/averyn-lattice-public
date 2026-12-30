import { describe, expect, it } from "vitest";
import { bondsByDistance } from "./bonds";
import { boundaryImages, boundaryPolyhedra } from "./boundaryImages";
import { coordinationPolyhedra, withoutMetalContacts } from "./polyhedra";
import type { AtomicSite, Cell, Vec3 } from "./structure";

const cube = (a: number) => ({ vectors: [[a, 0, 0], [0, a, 0], [0, 0, a]], lengths: [a, a, a], angles: [90, 90, 90] }) as unknown as Cell;
const site = (id: string, element: string, position: Vec3): AtomicSite => ({ id, label: id, element, position });
const all = [true, true, true] as const;
const a = 3.905;
const perovskite = [site("Sr", "Sr", [0, 0, 0]), site("Ti", "Ti", [a / 2, a / 2, a / 2]), site("O1", "O", [0, a / 2, a / 2]), site("O2", "O", [a / 2, 0, a / 2]), site("O3", "O", [a / 2, a / 2, 0])];

describe("atoms on the cell faces", () => {
  it("gives the familiar 27 atoms of the rock-salt cell", () => {
    const na = [[0, 0, 0], [0, .5, .5], [.5, 0, .5], [.5, .5, 0]], cl = [[.5, 0, 0], [0, .5, 0], [0, 0, .5], [.5, .5, .5]];
    const sites = [...na.map((p, i) => site(`Na${i}`, "Na", p.map((v) => v * 5.64) as unknown as Vec3)), ...cl.map((p, i) => site(`Cl${i}`, "Cl", p.map((v) => v * 5.64) as unknown as Vec3))];
    expect(sites.length + boundaryImages(sites, cube(5.64), all).length).toBe(27);
  });

  it("repeats only along periodic axes and never an interior atom", () => {
    expect(boundaryImages([perovskite[0]!], cube(a), [true, true, false])).toHaveLength(3);
    expect(boundaryImages([perovskite[1]!], cube(a), all)).toHaveLength(0);
  });

  it("takes an atom on the far face back to the near one", () => {
    expect(boundaryImages([site("X", "O", [a, 1, 1])], cube(a), all).map((item) => item.site.position[0])).toEqual([0]);
  });

  it("completes the TiO6 octahedron with drawn atoms and drops metal contacts", () => {
    const sites = [...perovskite, ...boundaryImages(perovskite, cube(a), all).map((item) => item.site)];
    const bonds = withoutMetalContacts(bondsByDistance(sites));
    expect(bonds.filter(([first, second]) => first.id === "Ti" || second.id === "Ti")).toHaveLength(6);
    expect(bonds.some(([first, second]) => first.element !== "O" && second.element !== "O")).toBe(false);
  });

  it("keeps the contacts of a pure metal", () => {
    const copper = [site("A", "Cu", [0, 0, 0]), site("B", "Cu", [0, 1.8, 1.8])];
    expect(withoutMetalContacts(bondsByDistance(copper))).toHaveLength(1);
  });

  it("repeats the polyhedra centred on a corner", () => {
    const polyhedra = coordinationPolyhedra(bondsByDistance(perovskite, cube(a), all));
    expect(boundaryPolyhedra(polyhedra, cube(a), all).map((item) => item.element)).toEqual(Array(7).fill("Sr"));
  });
});
