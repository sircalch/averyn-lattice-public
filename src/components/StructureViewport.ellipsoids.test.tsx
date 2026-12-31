// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseCif } from "../core/cif";
import type { StructureData } from "../core/structure";
import { StructureViewport } from "./StructureViewport";

let drawn: { structure: StructureData; representation: string; ellipsoids?: ReadonlyMap<string, { semiAxes: readonly number[]; isotropic: boolean }> };
vi.mock("./InstancedStructureViewport", () => ({ InstancedStructureViewport: (props: typeof drawn) => { drawn = props; return <div data-testid="drawing" />; } }));

// Two C–O–H groups, the first cut by the cell along a.
const source = (aniso: boolean) => `data_t
_cell_length_a 10
_cell_length_b 10
_cell_length_c 10
_cell_angle_alpha 90
_cell_angle_beta 90
_cell_angle_gamma 90
loop_
_atom_site_label
_atom_site_type_symbol
_atom_site_fract_x
_atom_site_fract_y
_atom_site_fract_z
_atom_site_U_iso_or_equiv
C1 C 0.95 0.5 0.5 0.02
O1 O 0.08 0.5 0.5 0.02
H1 H 0.12 0.58 0.5 0.04
C2 C 0.30 0.1 0.2 0.02
O2 O 0.43 0.1 0.2 0.02
${aniso ? "loop_\n_atom_site_aniso_label\n_atom_site_aniso_U_11\n_atom_site_aniso_U_22\n_atom_site_aniso_U_33\n_atom_site_aniso_U_12\n_atom_site_aniso_U_13\n_atom_site_aniso_U_23\nC1 0.01 0.02 0.04 0 0 0\nO1 0.01 -0.02 0.04 0 0 0\n" : ""}`;
const show = async (text: string, selectedId?: string) => {
  render(<StructureViewport structure={parseCif(text)} selectedId={selectedId} onSelect={() => {}} language="en" />);
  await screen.findByTestId("drawing");
};
const choose = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("ellipsoids and molecules in the view", () => {
  beforeEach(() => vi.stubGlobal("WebGLRenderingContext", class {}));
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it("draws the ellipsoids at the chosen probability and names the atoms that have none", async () => {
    await show(source(true), "0:0");
    choose("Representation", "ellipsoids");
    expect(drawn.representation).toBe("ellipsoids");
    expect(drawn.ellipsoids!.get("0:0")!.semiAxes[2]).toBeCloseTo(0.2 * 1.5382, 4);
    expect([...drawn.ellipsoids!.keys()]).toEqual(["0:0", "3:0", "4:0"]);
    expect(screen.getByText(/small spheres.*\(1\): O1\./)).toBeTruthy();
    expect(screen.getByText(/0\.100, 0\.141, 0\.200 Å \(rms\)/)).toBeTruthy();
    choose("Ellipsoid probability", "90");
    expect(drawn.ellipsoids!.get("0:0")!.semiAxes[2]).toBeCloseTo(0.2 * 2.5003, 4);
    fireEvent.click(screen.getByLabelText("Hydrogens as small spheres"));
    expect(drawn.ellipsoids!.get("2:0")!.isotropic).toBe(true);
  });
  it("does not offer them without anisotropic data", async () => {
    await show(source(false));
    expect(screen.queryByText("Thermal ellipsoids")).toBeNull();
  });
  it("shows whole molecules, or only that of the selected atom without the cell", async () => {
    await show(source(false), "3:0");
    choose("Atoms shown", "whole");
    const at = (id: string) => drawn.structure.sites.find((site) => site.id === id)!.position;
    expect(Math.abs(at("0:0")[0] - at("1:0")[0])).toBeCloseTo(1.3, 9);
    choose("Atoms shown", "one");
    expect(drawn.structure.sites.map((site) => site.label)).toEqual(["C2", "O2"]);
    expect(drawn.structure.cell).toBeUndefined();
  });
  it("draws only the main position of a disordered crystal, as whole atoms", async () => {
    const text = source(false).replace("_atom_site_U_iso_or_equiv", "_atom_site_occupancy\n_atom_site_disorder_group").split("\n")
      .map((line) => line.replace(/^(C1 .*) 0\.02$/, "$1 1 .").replace(/^(O1 .*) 0\.02$/, "$1 0.7 1").replace(/^(H1 .*) 0\.04$/, "$1 0.3 2").replace(/^([CO]2 .*) 0\.02$/, "$1 1 .")).join("\n");
    await show(text);
    fireEvent.click(screen.getByLabelText("Disorder: main position only"));
    expect(drawn.structure.sites.map((site) => [site.label, site.occupancy])).toEqual([["C1", 1], ["O1", undefined], ["C2", 1], ["O2", 1]]);
    expect(screen.getByText(/1 atoms hidden/)).toBeTruthy();
  });
});
