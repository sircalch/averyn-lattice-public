// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { parseCif } from "../core/cif";
import { parseXyz } from "../core/xyz";
import { CalculationInputPanel } from "./CalculationInputPanel";

afterEach(cleanup);

describe("calculation input panel", () => {
  it("starts with a possible multiplicity and explains an impossible one", () => {
    render(<CalculationInputPanel structure={parseXyz("2\noh\nO 0 0 0\nH 0 0 0.97\n", "oh.xyz")} language="es" />);
    expect((screen.getByLabelText("Multiplicidad") as HTMLInputElement).value).toBe("2");
    expect(screen.getByLabelText("oh.inp").textContent).toContain("* xyz 0 2");
    fireEvent.change(screen.getByLabelText("Carga"), { target: { value: "-1" } });
    expect(screen.getByLabelText("oh.inp").textContent).toContain("* xyz -1 1");
    fireEvent.change(screen.getByLabelText("Multiplicidad"), { target: { value: "2" } });
    expect(screen.getByRole("alert").textContent).toBe("La multiplicidad 2 no es posible con 10 electrones.");
    expect((screen.getByRole("option", { name: "VASP" }) as HTMLOptionElement).disabled).toBe(true);
  });
  it("shows each VASP file of a crystal", () => {
    render(<CalculationInputPanel structure={parseXyz(readFileSync("fixtures/halite.extxyz", "utf8"), "halite.extxyz")} language="en" />);
    expect(screen.getByRole("status").textContent).toBe("k-point mesh 5 × 5 × 5 · 8 atoms");
    fireEvent.change(screen.getByLabelText("Program"), { target: { value: "vasp" } });
    expect(screen.getByLabelText("INCAR").textContent).toContain("ENCUT = 520");
    fireEvent.click(screen.getByText("KPOINTS"));
    expect(screen.getByLabelText("KPOINTS").textContent).toContain("5 5 5");
  });
  it("writes only the molecule of the selected atom of a crystal, or the whole cell", () => {
    const crystal = parseCif("data_t\n_cell_length_a 9\n_cell_length_b 9\n_cell_length_c 9\n_cell_angle_alpha 90\n_cell_angle_beta 90\n_cell_angle_gamma 90\n_chemical_formula_sum 'C H6 O2'\n_cell_formula_units_Z 1\nloop_\n_atom_site_label\n_atom_site_type_symbol\n_atom_site_fract_x\n_atom_site_fract_y\n_atom_site_fract_z\nO1 O 0.1 0.1 0.1\nH1 H 0.2 0.1 0.1\nH2 H 0.07 0.2 0.1\nC1 C 0.6 0.6 0.6\nO2 O 0.75 0.6 0.6\n", "t.cif");
    const { rerender } = render(<CalculationInputPanel structure={crystal} selectedId={crystal.sites[4]!.id} language="es" />);
    expect(screen.queryByLabelText("Átomos")).toBeNull();
    fireEvent.change(screen.getByLabelText("Programa"), { target: { value: "orca" } });
    expect(screen.getByRole("option", { name: "Una molécula: C O" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("14 electrones · 2 átomos");
    expect(screen.getByText(/La celda tiene menos átomos que la fórmula del archivo: H 2\/6/)).toBeTruthy();
    rerender(<CalculationInputPanel structure={crystal} selectedId={crystal.sites[0]!.id} language="es" />);
    expect(screen.getByRole("status").textContent).toBe("10 electrones · 3 átomos");
    fireEvent.change(screen.getByLabelText("Átomos"), { target: { value: "cell" } });
    expect(screen.getByRole("status").textContent).toBe("24 electrones · 5 átomos");
  });
});
