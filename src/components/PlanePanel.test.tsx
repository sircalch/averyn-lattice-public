// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { LatticePlane } from "../core/latticePlanes";
import { parsePoscar } from "../core/poscar";
import type { Cell, StructureData } from "../core/structure";
import { PlanePanel } from "./PlanePanel";

afterEach(cleanup);
const copper = parsePoscar("Cu\n1.0\n3.615 0 0\n0 3.615 0\n0 0 3.615\nCu\n4\nDirect\n0 0 0\n0 0.5 0.5\n0.5 0 0.5\n0.5 0.5 0\n", "POSCAR") as StructureData & { cell: Cell };

it("adds planes, gives their data, turns the view and removes them", () => {
  let planes: readonly LatticePlane[] = [];
  const onLook = vi.fn();
  const view = () => <PlanePanel structure={copper} selectedId={copper.sites[3]!.id} language="es" planes={planes} onPlanes={(next) => { planes = next; }} onLook={onLook} />;
  const { rerender } = render(view());
  const press = (name: string) => { fireEvent.click(screen.getByRole("button", { name })); rerender(view()); };
  press("Dibujar");
  expect(planes).toEqual([{ hkl: [1, 1, 1] }]);
  expect(screen.getByText(/d = 2\.0871 Å · 2θ = 43\.32°/)).toBeTruthy();
  for (const name of ["h", "k"]) fireEvent.change(screen.getByLabelText(`Plano ${name}`), { target: { value: "0" } });
  press("Dibujar");
  expect(screen.getByText("Ángulo con (1 1 1): 54.74°")).toBeTruthy();
  press("Ver (0 0 1) de frente");
  const [x, y, z] = onLook.mock.calls[0]![0] as number[];
  expect([x, y]).toEqual([0, 0]);
  expect(z).toBeGreaterThan(0);
  press("Quitar (1 1 1)");
  press(`Solo por ${copper.sites[3]!.label}`);
  expect(planes).toEqual([{ hkl: [0, 0, 1], at: 0 }]);
  press("Todos");
  expect(planes).toEqual([{ hkl: [0, 0, 1] }]);
  fireEvent.change(screen.getByLabelText("Plano l"), { target: { value: "0" } });
  press("Dibujar");
  expect(screen.getByRole("alert").textContent).toMatch(/no todos cero/);
});
