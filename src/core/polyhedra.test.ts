import { describe, expect, it } from "vitest";
import { bondsByDistance } from "./bonds";
import { coordinationPolyhedra } from "./polyhedra";
import { parseXyz } from "./xyz";

const build = (xyz: string) => {
  const { sites, cell, pbc } = parseXyz(xyz);
  return coordinationPolyhedra(bondsByDistance(sites, cell, pbc));
};

describe("coordination polyhedra", () => {
  it("draws an octahedron with eight triangles", () => {
    const [octahedron] = build("7\no\nTi 0 0 0\nO 1.9 0 0\nO -1.9 0 0\nO 0 1.9 0\nO 0 -1.9 0\nO 0 0 1.9\nO 0 0 -1.9\n");
    expect(octahedron!.element).toBe("Ti");
    expect(octahedron!.faces).toHaveLength(8);
    expect(octahedron!.faces.every((face) => face.length === 3)).toBe(true);
  });
  it("draws a square planar site as one flat square", () => {
    const [square] = build("5\ns\nCu 0 0 0\nN 2 0 0\nN 0 2 0\nN -2 0 0\nN 0 -2 0\n");
    expect(square!.faces).toHaveLength(1);
    expect(square!.faces[0]).toHaveLength(4);
  });
  it("needs four neighbours and ignores hydrogen", () => {
    expect(build("4\nt\nCu 0 0 0\nN 2 0 0\nN 0 2 0\nN -2 0 0\n")).toEqual([]);
    expect(build("5\nm\nC 0 0 0\nH 0.63 0.63 0.63\nH -0.63 -0.63 0.63\nH -0.63 0.63 -0.63\nH 0.63 -0.63 -0.63\n")).toEqual([]);
  });
  it("puts a tetrahedron around sulfur only when it is surrounded by oxygen", () => {
    expect(build("5\nso4\nS 0 0 0\nO 0.85 0.85 0.85\nO -0.85 -0.85 0.85\nO -0.85 0.85 -0.85\nO 0.85 -0.85 -0.85\n")[0]!.faces).toHaveLength(4);
  });
  it("completes the octahedra of rock salt across the cell boundary", () => {
    const na = "Na 0 0 0\nNa 0 2.82 2.82\nNa 2.82 0 2.82\nNa 2.82 2.82 0\n";
    const cl = "Cl 2.82 0 0\nCl 0 2.82 0\nCl 0 0 2.82\nCl 2.82 2.82 2.82\n";
    const result = build(`8\nLattice="5.64 0 0 0 5.64 0 0 0 5.64" pbc="T T T"\n${na}${cl}`);
    expect(result).toHaveLength(4);
    expect(result.every((item) => item.element === "Na" && item.ligands.length === 6 && item.faces.length === 8)).toBe(true);
    expect(result.some((item) => item.ligands.some((ligand) => ligand.image))).toBe(true);
  });
});
