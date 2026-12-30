// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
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
});
