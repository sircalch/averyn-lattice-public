import { describe, expect, it } from "vitest";
import { InputProblem, kPointMesh, writeMolecularInput, writePeriodicInput, type MolecularSettings } from "./inputWriter";
import { cellFromParameters, fractionalToCartesian, type StructureData, type Vec3 } from "./structure";
import { parsePoscar } from "./poscar";
import { parseXyz } from "./xyz";

const water = parseXyz("3\nwater\nO 0 0 0.119\nH 0 0.763 -0.477\nH 0 -0.763 -0.477\n", "agua día 1.xyz");
const settings: MolecularSettings = { task: "optimize-frequencies", method: "B3LYP D4", basis: "def2-SVP", charge: 0, multiplicity: 1, solvent: "thf", processors: 4, memoryGb: 8 };
const crystal = (lengths: Vec3, atoms: readonly (readonly [string, number, number, number])[]): StructureData => {
  const cell = cellFromParameters(lengths, [90, 90, 90]);
  return { ...water, name: "x", cell, pbc: [true, true, true], sites: atoms.map(([element, ...f], id) => ({ id: String(id), label: element, element, position: fractionalToCartesian(f, cell) })) };
};
const copper = crystal([3.6, 3.6, 3.6], [["Cu", 0, 0, 0], ["Cu", 0, 0.5, 0.5], ["Cu", 0.5, 0, 0.5], ["Cu", 0.5, 0.5, 0]]);

describe("calculation inputs", () => {
  it("writes an ORCA input", () => {
    const { filename, content } = writeMolecularInput(water, "orca", settings);
    expect(filename).toBe("agua_dia_1.inp");
    expect(content).toContain("! B3LYP D4 def2-SVP Opt Freq\n%cpcm\n  smd true\n  SMDsolvent \"tetrahydrofuran\"\nend\n%pal nprocs 4 end\n%maxcore 1536\n");
    expect(content).toContain("* xyz 0 1\nO       0.00000000     0.00000000     0.11900000\n");
    expect(content.endsWith("*\n")).toBe(true);
  });
  it("writes a Gaussian input with the basis next to the functional and the final blank line", () => {
    const { content } = writeMolecularInput(water, "gaussian", { ...settings, method: "B3LYP EmpiricalDispersion=GD3BJ", basis: "def2SVP", task: "transition-state" });
    expect(content).toContain("#P B3LYP/def2SVP EmpiricalDispersion=GD3BJ Opt=(CalcFC,TS,NoEigenTest) Freq SCRF=(SMD,Solvent=TetraHydroFuran)\n\n");
    expect(content.endsWith("\n\n")).toBe(true);
  });
  it("refuses what cannot be calculated, in both languages", () => {
    const attempt = (work: () => unknown) => { try { work(); } catch (error) { return error as InputProblem; } throw new Error("accepted"); };
    expect(attempt(() => writeMolecularInput(water, "orca", { ...settings, multiplicity: 2 })).spanish).toBe("La multiplicidad 2 no es posible con 10 electrones.");
    expect(attempt(() => writeMolecularInput(water, "orca", { ...settings, charge: 1 })).message).toContain("9 electrons");
    expect(attempt(() => writeMolecularInput(water, "orca", { ...settings, method: "HF\n%pal" })).message).toContain("one short line");
    expect(attempt(() => writeMolecularInput({ ...water, sites: [...water.sites, { ...water.sites[0]!, id: "z" }] }, "orca", settings)).message).toContain("on top of each other");
    expect(attempt(() => writePeriodicInput({ ...copper, sites: copper.sites.map((site) => ({ ...site, occupancy: 0.5 })) }, "vasp", { task: "energy", cutoff: 400, spacing: 0.2, metal: true, spin: false })).message).toContain("Partially occupied");
    expect(attempt(() => writePeriodicInput(water, "vasp", { task: "energy", cutoff: 400, spacing: 0.2, metal: true, spin: false })).message).toContain("needs a cell");
  });
  it("chooses the k-points from the cell, with one along a vacuum", () => {
    // 2π/3.6 = 1.745 Å⁻¹, so 0.25 needs 7 points.
    expect(kPointMesh(copper, 0.25)).toEqual({ mesh: [7, 7, 7], vacuum: [false, false, false] });
    const slab = crystal([3.6, 3.6, 20], [["Cu", 0, 0, 0.45], ["Cu", 0.5, 0.5, 0.54]]);
    expect(kPointMesh(slab, 0.25)).toEqual({ mesh: [7, 7, 1], vacuum: [false, false, true] });
  });
  it("writes the VASP files and a Quantum ESPRESSO input", () => {
    const options = { task: "optimize-cell", spacing: 0.25, metal: true, spin: true } as const;
    const [incar, kpoints, poscar] = writePeriodicInput(copper, "vasp", { ...options, cutoff: 400 });
    expect(incar!.content).toContain("ISIF = 3");
    expect(kpoints!.content).toContain("Gamma\n7 7 7\n");
    expect(parsePoscar(poscar!.content, "POSCAR").sites).toHaveLength(4);
    const [pw] = writePeriodicInput(copper, "espresso", { ...options, cutoff: 50 });
    expect(pw!.content).toContain("calculation = 'vc-relax'");
    expect(pw!.content).toContain("ATOMIC_SPECIES\n  Cu 63.546 Cu.UPF\n");
    expect(pw!.content).toContain("K_POINTS automatic\n7 7 7 0 0 0\n");
  });
});
