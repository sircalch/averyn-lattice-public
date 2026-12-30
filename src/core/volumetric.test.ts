import { describe, expect, it } from "vitest";
import { isSigned, isVolumetricFilename, parseCube, parseVaspGrid, suggestedIsovalue } from "./volumetric";
import { overlappingAtoms } from "./bonds";
import { cellFromParameters, type AtomicSite, type Vec3 } from "./structure";

const bytes = (text: string) => new TextEncoder().encode(text);
const BOHR = 0.529177210903;
const cube = (over: { count?: string; axes?: string[]; atoms?: string; extra?: string; data?: string } = {}) => bytes([
  "density", "second line", over.count ?? "1 1.0 0.0 0.0",
  ...(over.axes ?? ["2 0.5 0 0", "2 0 0.5 0", "3 0 0 0.5"]), over.atoms ?? "8 8.0 1.0 2.0 3.0",
  ...(over.extra ? [over.extra] : []), over.data ?? "0 1 2 3 4 5\n6 7 8 9 1.0E+01 1.1d+1", "",
].join("\n"));

describe("cube files", () => {
  it("reads atoms, axes and values in bohr", () => {
    const { structure, grids } = parseCube(cube(), "agua.cube");
    expect(structure.sites.map((site) => site.element)).toEqual(["O"]);
    structure.sites[0]!.position.forEach((value, axis) => expect(value).toBeCloseTo((axis + 1) * BOHR, 7));
    expect(structure.cell).toBeUndefined();
    expect(grids).toHaveLength(1);
    expect([...grids[0]!.values]).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(grids[0]!.origin[0]).toBeCloseTo(BOHR, 12);
    expect(grids[0]!.integral).toBeCloseTo(66 / 8, 10);
    expect([grids[0]!.min, grids[0]!.max]).toEqual([0, 11]);
  });

  it("reads lengths in Å when the number of points is negative", () => {
    const { structure, grids } = parseCube(cube({ axes: ["-2 0.5 0 0", "-2 0 0.5 0", "-3 0 0 0.5"] }), "a.cube");
    expect(structure.sites[0]!.position).toEqual([1, 2, 3]);
    expect(grids[0]!.steps[2]).toEqual([0, 0, 0.5]);
  });

  it("separates several orbitals or values per point", () => {
    const axes = ["2 1 0 0", "2 0 1 0", "2 0 0 1"];
    const data = Array.from({ length: 16 }, (_, index) => index).join(" ");
    const orbitals = parseCube(cube({ count: "-1 0 0 0", axes, extra: "2 20 21", data }), "a.cube").grids;
    expect(orbitals.map((grid) => grid.label)).toEqual(["MO 20", "MO 21"]);
    expect([...orbitals[1]!.values]).toEqual([1, 3, 5, 7, 9, 11, 13, 15]);
    expect(parseCube(cube({ count: "1 0 0 0 2", axes, data }), "a.cube").grids).toHaveLength(2);
  });

  it("uses the grid as the cell only when asked, moving the origin with the atoms", () => {
    const { structure, grids } = parseCube(cube(), "a.cube", true);
    expect(structure.pbc).toEqual([true, true, true]);
    structure.cell!.lengths.forEach((value, axis) => expect(value).toBeCloseTo([1, 1, 1.5][axis]! * BOHR, 10));
    expect(structure.sites[0]!.position[0]).toBeCloseTo(0, 7);
    expect(grids[0]!.origin).toEqual([0, 0, 0]);
    expect(structure.warnings.join(" ")).toMatch(/origin of the grid was moved/);
  });

  it("reads Fortran exponents without a letter", () => {
    expect(parseCube(cube({ data: "1.0-101 0 0 0 0 0 0 0 0 0 0 -.5E1" }), "a.cube").grids[0]!.min).toBe(-5);
  });

  it("refuses damaged files", () => {
    const cases: [Parameters<typeof cube>[0], RegExp][] = [
      [{ data: "0 1 2" }, /ends before/], [{ data: "0 1 ***** 3 4 5 6 7 8 9 10 11" }, /not a number/], [{ data: "0 1 NaN 3 4 5 6 7 8 9 10 11" }, /not a number/],
      [{ data: "0 1 1E 3 4 5 6 7 8 9 10 11" }, /not a number/], [{ axes: ["2 1 0 0", "2 1 0 0", "3 0 0 1"] }, /span a volume/],
      [{ axes: ["1000 1 0 0", "1000 0 1 0", "1000 0 0 1"] }, /12-million/], [{ axes: ["1 1 0 0", "2 0 1 0", "2 0 0 1"] }, /two points/],
      [{ atoms: "200 1 0 0 0" }, /atomic number/], [{ atoms: "0 0 0 0 0" }, /no atoms/], [{ count: "x 0 0 0" }, /header/],
    ];
    for (const [change, message] of cases) expect(() => parseCube(cube(change), "a.cube")).toThrow(message);
    expect(() => parseCube(bytes("a\nb\n"), "a.cube")).toThrow(/incomplete/);
  });
});

describe("VASP grids", () => {
  const header = "Si\n1.0\n2 0 0\n0 2 0\n0 0 4\nSi\n1\nDirect\n0 0 0\n\n";
  it("reads the density in e/bohr³ with the first axis fastest, and the spin grid", () => {
    const data = "0 1 2 3 4 5 6 7 8 9 10 11";
    const { structure, grids } = parseVaspGrid(bytes(`${header} 2 2 3\n${data}\naugmentation occupancies 1 2\n 0.1 0.2\n 2 2 3\n${data}\n`), "CHGCAR");
    expect(structure.sites).toHaveLength(1);
    expect(grids.map((grid) => grid.label)).toEqual(["total", "spin"]);
    // (i, j, k) = (1, 0, 2) is value 1 + 0·2 + 2·4 = 9 in the file.
    expect(grids[0]!.values[(1 * 2 + 0) * 3 + 2]).toBeCloseTo((9 * BOHR ** 3) / 16, 6);
    // The integral is the mean of the stored values: the number of electrons.
    expect(grids[0]!.integral).toBeCloseTo(66 / 12, 5);
    expect(grids[0]!.periodic).toBe(true);
  });

  it("keeps potentials as written", () => {
    expect(parseVaspGrid(bytes(`${header}2 2 2\n1 2 3 4 5 6 7 -8\n`), "LOCPOT").grids[0]!.min).toBe(-8);
  });

  it("recognizes the names", () => {
    expect(["a.cube", "b.CUB", "CHGCAR", "CHG", "CHGCAR_sum", "AECCAR0", "LOCPOT", "PARCHG.0021"].every(isVolumetricFilename)).toBe(true);
    expect(["CHGCARS.cif", "POSCAR", "a.xyz", "change.cif"].some(isVolumetricFilename)).toBe(false);
  });
});

describe("isovalue", () => {
  it("starts inside the range, and tells orbitals from densities", () => {
    const [density] = parseCube(cube(), "a.cube").grids;
    expect(suggestedIsovalue(density!)).toBeGreaterThan(0);
    expect(suggestedIsovalue(density!)).toBeLessThan(11);
    expect(isSigned(density!)).toBe(false);
    expect(isSigned(parseCube(cube({ data: "0 1 -2 3 4 5 6 7 8 9 10 11" }), "a.cube").grids[0]!)).toBe(true);
  });
});

describe("overlapping atoms", () => {
  const cell = cellFromParameters([5, 5, 5], [90, 90, 90]);
  const site = (id: string, position: Vec3, occupancy?: number): AtomicSite => ({ id, label: id, element: "H", position, ...(occupancy === undefined ? {} : { occupancy }) });
  const ids = (sites: AtomicSite[], periodic = true) => overlappingAtoms(sites, periodic ? cell : undefined, [periodic, periodic, periodic]).map(({ first, second }) => [first.id, second.id].sort().join());
  it("finds repeated atoms, also across the cell boundary", () => {
    expect(ids([site("a", [1, 1, 1]), site("b", [1, 1, 1]), site("c", [2, 2, 2])])).toEqual(["a,b"]);
    expect(ids([site("a", [0.05, 1, 1]), site("b", [4.95, 1, 1])])).toEqual(["a,b"]);
    expect(ids([site("a", [0.05, 1, 1]), site("b", [4.95, 1, 1])], false)).toEqual([]);
    expect(ids([site("a", [1, 1, 1]), site("b", [1, 1, 1.74])])).toEqual([]);
  });
  it("accepts species that share a site, up to full occupancy", () => {
    expect(ids([site("a", [1, 1, 1], 0.5), site("b", [1, 1, 1], 0.5)])).toEqual([]);
    expect(ids([site("a", [1, 1, 1], 0.78), site("b", [1, 1, 1], 0.23)])).toEqual([]);
    expect(ids([site("a", [1, 1, 1], 0.7), site("b", [1, 1, 1], 0.7)])).toEqual(["a,b"]);
  });
});
