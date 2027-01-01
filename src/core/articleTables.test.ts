import { expect, it } from "vitest";
import { articleHtml, articlePlain, geometryArticle, hydrogenBondArticle, meanPlaneArticle, roman } from "./articleTables";
import { parseCif } from "./cif";
import { hydrogenBonds, hydrogenBondTable } from "./hydrogenBonds";
import { meanPlane } from "./meanPlanes";
import type { StructureData } from "./structure";
import { readUncertainties } from "./uncertainties";
import { parseXyz } from "./xyz";

const crystal = (atoms: string, operations = "x,y,z\n-x,-y,-z") => parseCif(`data_x\n_cell_length_a 10.000(2)\n_cell_length_b 10.000(2)\n_cell_length_c 10.000(2)\n_cell_angle_alpha 90\n_cell_angle_beta 90\n_cell_angle_gamma 90\nloop_\n_symmetry_equiv_pos_as_xyz\n${operations}\nloop_\n_atom_site_label\n_atom_site_type_symbol\n_atom_site_fract_x\n_atom_site_fract_y\n_atom_site_fract_z\n${atoms}`, "x.cif");
const whole = (structure: StructureData, everyAtom = true, indices = structure.sites.map((_, i) => i)) => articlePlain(geometryArticle(structure, { indices, everyAtom }, readUncertainties(structure), "en")!).split("\r\n");

it("numbers symmetry codes as crystallography does", () => {
  expect([1, 4, 9, 14, 40].map(roman)).toEqual(["i", "iv", "ix", "xiv", "xl"]);
});

it("writes each independent distance and angle once, with its symmetry code", () => {
  // Across an inversion centre: C1–C1 of the next copy.
  const ethane = crystal("C1 C 0.0760(3) 0 0\nO1 O 0.1260(3) 0.1300(3) 0\nH1 H 0.1 -0.09 0\n");
  expect(whole(ethane)).toEqual([
    "Distances (Å)", "C1—O1\t1.393(3)", "C1—C1i\t1.520(6)",
    "Angles (°)", "O1—C1—C1i\t111.04(17)",
    "Symmetry codes: (i) −x, −y, −z.", "Hydrogen atoms are not included.",
  ]);
  // An image as the centre gives the values of the file too.
  const image = ethane.sites.findIndex(({ label }) => label === "C1@2");
  expect(whole(ethane, false, [image]).slice(1, 4).map((row) => row.split("\t")[0])).toEqual(["C1—H1", "C1—O1", "C1—C1i"]);
  // The label of the code is a superscript, and there is nothing else to tell it from the name of the atom.
  expect(articleHtml(geometryArticle(ethane, { indices: [0], everyAtom: true }, undefined, "en")!)).toContain("C1—C1<sup>i</sup>");
});

it("does not give a code to an atom on a symmetry element", () => {
  const onCentre = crystal("Cu1 Cu 0 0 0\nO1 O 0.19 0 0\n");
  expect(whole(onCentre)).toEqual(["Distances (Å)", "Cu1—O1\t1.900", "Cu1—O1i\t1.900", "Angles (°)", "O1—Cu1—O1i\t180.0", "Symmetry codes: (i) −x, −y, −z."]);
});

it("names the atoms of a structure that is not as in its file", () => {
  const water = parseXyz("3\n\nO 0 0 0\nH 0.96 0 0\nH -0.24 0.93 0\n", "w.xyz");
  const lines = whole(water);
  expect(lines[0]).toBe("Distances (Å)");
  expect(lines).toHaveLength(5);
  expect(lines.join()).not.toMatch(/Symmetry|Hydrogen/);
});

it("refuses a table that is too long for a document", () => {
  const sites = Array.from({ length: 1100 }, (_, i) => `C ${(i % 11) * 1.5} ${(Math.floor(i / 11) % 10) * 1.5} ${Math.floor(i / 110) * 1.5}`);
  const block = parseXyz(`${sites.length}\n\n${sites.join("\n")}\n`, "b.xyz");
  expect(geometryArticle(block, { indices: block.sites.map((_, i) => i), everyAtom: true }, undefined, "en")).toBeUndefined();
});

it("gives a code to a donor that is not the listed copy", () => {
  // The hydrogen is listed beside the copy of O1, not beside O1.
  const structure = crystal("O1 O 0.1 0.1 0.1\nH1 H -0.19 -0.1 -0.1\nN1 N -0.38 -0.1 -0.1\n");
  const { rows } = hydrogenBondTable(structure, hydrogenBonds(structure, false));
  const table = hydrogenBondArticle(rows, undefined, "es");
  expect(articlePlain(table).split("\r\n").slice(1)).toEqual(["O1i–H1···N1\t0.90\t1.90\t2.800\t180", "Códigos de simetría: (i) −x, −y, −z."]);
});

it("writes the planes with their atoms", () => {
  const ring = crystal("C1 C 0.1 0.1 0.1\nC2 C 0.25 0.1 0.1\nC3 C 0.25 0.25 0.1\nC4 C 0.1 0.25 0.1\n");
  const plane = meanPlane(ring, ring.sites.filter(({ id }) => id.endsWith(":0")).map(({ id }) => id))!;
  expect(articlePlain(meanPlaneArticle(ring, [plane, plane], undefined, "es")).split("\r\n").filter((row) => !/^C/.test(row)))
    .toEqual(["Átomo\tDistancia al plano (Å)", "Plano 1 (rms 0.000 Å)", "Plano 2 (rms 0.000 Å; ángulo con el plano 1: 0.0°)"]);
});
