// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { parsePoscar } from "../core/poscar";
import type { Cell, StructureData } from "../core/structure";
import type { Voids } from "../core/voids";
import { VoidPanel } from "./VoidPanel";

afterEach(cleanup);
vi.setConfig({ testTimeout: 60_000 });
const open = parsePoscar("C\n1.0\n6 0 0\n0 6 0\n0 0 6\nC\n1\nDirect\n0 0 0\n", "open.vasp") as StructureData & { cell: Cell };

it("calculates the voids and explains them", async () => {
  let voids: Voids | undefined;
  const onShown = vi.fn();
  const view = () => <VoidPanel structure={open} language="es" voids={voids} onVoids={(next) => { voids = next; }} shown onShown={onShown} />;
  const { rerender } = render(view());
  fireEvent.change(screen.getByLabelText("Radio de la sonda (Å)"), { target: { value: "9" } });
  fireEvent.click(screen.getByRole("button", { name: "Calcular" }));
  expect(screen.getByRole("alert").textContent).toBe("Usa un radio de 0.5 a 3 Å.");
  fireEvent.change(screen.getByLabelText("Radio de la sonda (Å)"), { target: { value: "1,4" } });
  fireEvent.click(screen.getByRole("button", { name: "Calcular" }));
  await vi.waitFor(() => expect(voids?.probe).toBe(1.4), 30_000);
  rerender(view());
  expect(screen.getByText("Red (3D)")).toBeTruthy();
  expect(screen.getByText("0.50 0.50 0.50")).toBeTruthy();
  // Twice 3√2 Å minus the radius of carbon.
  expect(screen.getByText("4.9 Å")).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toMatch(/no tiene hidrógenos/);
  fireEvent.click(screen.getByLabelText("Dibujar"));
  expect(onShown).toHaveBeenCalledWith(false);
});

it("leaves out the molecules that are checked", async () => {
  const solvate = parsePoscar("C\n1.0\n8 0 0\n0 8 0\n0 0 8\nC O\n1 1\nDirect\n0 0 0\n0.5 0.5 0.5\n", "solvate.vasp") as StructureData & { cell: Cell };
  const found: Voids[] = [];
  render(<VoidPanel structure={solvate} language="en" voids={undefined} onVoids={(next) => { if (next) found.push(next); }} shown onShown={() => undefined} />);
  fireEvent.click(screen.getByRole("button", { name: "Calculate" }));
  await vi.waitFor(() => expect(found).toHaveLength(1), 30_000);
  fireEvent.click(screen.getByLabelText("O (1)"));
  fireEvent.click(screen.getByRole("button", { name: "Calculate" }));
  await vi.waitFor(() => expect(found).toHaveLength(2), 30_000);
  // The volume of the oxygen sphere, and the gap around it.
  expect(found[1]!.volume - found[0]!.volume).toBeGreaterThan(14);
});
