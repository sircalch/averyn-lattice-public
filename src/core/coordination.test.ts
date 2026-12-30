import { describe, expect, it } from "vitest";
import { anglesCsv, coordinationShape, distancesCsv, neighbourAngles, neighbourFinder } from "./coordination";
import { parsePoscar } from "./poscar";
import { parseXyz } from "./xyz";

const nacl = parsePoscar("NaCl\n1\n0 2.82 2.82\n2.82 0 2.82\n2.82 2.82 0\nNa Cl\n1 1\nDirect\n0 0 0\n.5 .5 .5\n", "POSCAR");
const around = (rows: readonly string[]) => {
  const structure = parseXyz(`${rows.length}\n\n${rows.join("\n")}\n`, "x.xyz");
  const neighbours = neighbourFinder(structure)(0);
  return coordinationShape(neighbours, neighbourAngles(structure.sites[0]!, neighbours))!;
};

describe("coordination of an atom", () => {
  it("finds the neighbours in every periodic image", () => {
    const shell = neighbourFinder(nacl)(0);
    expect(shell.map((item) => item.site.element)).toEqual(Array(6).fill("Cl"));
    expect(shell.every((item) => Math.abs(item.distance - 2.82) < 1e-9)).toBe(true);
    // Up to 4 Å, the 12 sodium atoms at a/√2 also count.
    expect(neighbourFinder(nacl, 4)(0)).toHaveLength(18);
    expect(coordinationShape(shell, neighbourAngles(nacl.sites[0]!, shell))).toMatchObject({ distortion: expect.closeTo(0, 10), angleVariance: expect.closeTo(0, 10) });
  });
  it("does not depend on the cell in which each atom is written", () => {
    const moved = { ...nacl, sites: nacl.sites.map((site, i) => i ? { ...site, position: site.position.map((x) => x + 3 * 5.64) as unknown as typeof site.position } : site) };
    expect(neighbourFinder(moved)(0)).toHaveLength(6);
  });
  it("gives the reference values of the shape indices", () => {
    const square = around(["Cu 0 0 0", "N 2 0 0", "N -2 0 0", "N 0 2 0", "N 0 -2 0"]);
    expect(square.tau4).toBeCloseTo(0, 10);
    const t = 2 / Math.sqrt(3);
    expect(around(["Zn 0 0 0", `N ${t} ${t} ${t}`, `N ${-t} ${-t} ${t}`, `N ${-t} ${t} ${-t}`, `N ${t} ${-t} ${-t}`]).tau4).toBeCloseTo(1, 2);
    expect(around(["Cu 0 0 0", "N 0 0 2", "N 0 0 -2", "N 2 0 0", "N -1 1.7320508 0", "N -1 -1.7320508 0"]).tau5).toBeCloseTo(1, 6);
    expect(around(["Cu 0 0 0", "N 0 0 2.2", "N 2 0 0", "N -2 0 0", "N 0 2 0", "N 0 -2 0"]).tau5).toBeCloseTo(0, 6);
    const prism = [0, 120, 240].flatMap((a) => [1.2, -1.2].map((z) => `S ${2 * Math.cos(a * Math.PI / 180)} ${2 * Math.sin(a * Math.PI / 180)} ${z}`));
    expect(around(["Mo 0 0 0", ...prism]).angleVariance).toBeUndefined();
  });
  it("leaves metal contacts out in a compound but not in a metal", () => {
    const dimer = parseXyz("3\n\nCu 0 0 0\nCu 2.6 0 0\nO 1.3 1.4 0\n", "x.xyz");
    expect(neighbourFinder(dimer)(0).map((item) => item.site.element)).toEqual(["O"]);
    expect(neighbourFinder(parseXyz("2\n\nCu 0 0 0\nCu 2.6 0 0\n", "x.xyz"))(0)).toHaveLength(1);
  });
  it("writes each distance once for the whole structure", () => {
    expect(distancesCsv(nacl, [0, 1]).trim().split("\n")).toHaveLength(1 + 6);
    expect(distancesCsv(nacl, [1]).trim().split("\n")).toHaveLength(1 + 6);
    expect(anglesCsv(nacl, [0])!.trim().split("\n")).toHaveLength(1 + 15);
    expect(anglesCsv(nacl, Array(500).fill(0) as number[], 6)).toBeUndefined();
    const copper = parsePoscar("Cu\n1\n0 1.8 1.8\n1.8 0 1.8\n1.8 1.8 0\nCu\n1\nDirect\n0 0 0\n", "POSCAR");
    expect(distancesCsv(copper, [0]).trim().split("\n")).toHaveLength(1 + 6);
  });
});
