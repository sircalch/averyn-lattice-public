// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { parseXyz } from "../core/xyz";
import { MeanPlanePanel } from "./MeanPlanePanel";

afterEach(cleanup);
const structure = parseXyz("6\n\nC 0 0 0\nC 1 0 0\nC 0 1 0\nC 0 0 1\nC 2 0 0\nO 3 3 2\n", "a.xyz");
const id = (i: number) => structure.sites[i]!.id;

it("makes planes from clicked and from checked atoms", () => {
  let planes: readonly (readonly string[])[] = [];
  let draft: readonly string[] | undefined;
  let checked: string[] = [];
  const onLook = vi.fn();
  const view = () => <MeanPlanePanel structure={structure} selectedId={id(5)} checkedIds={checked} language="es" planes={planes} onPlanes={(next) => { planes = next; }} draft={draft} onDraft={(next) => { draft = next; }} onLook={onLook} />;
  const { rerender } = render(view());
  const press = (name: string) => { fireEvent.click(screen.getByRole("button", { name })); rerender(view()); };
  press("Elegir átomos");
  draft = [id(0), id(1), id(4)];
  rerender(view());
  // Three atoms on a line.
  expect(screen.getByRole("alert").textContent).toMatch(/en línea/);
  draft = [id(0), id(1), id(2)];
  rerender(view());
  press("Crear plano");
  expect([planes.length, draft]).toEqual([1, undefined]);
  expect(screen.getByText(`${structure.sites[5]!.label} está a 2.000 Å`)).toBeTruthy();
  checked = [id(0), id(1), id(3)];
  rerender(view());
  press("Usar los 3 marcados");
  expect(screen.getByText("Ángulo con el plano 1: 90.0°")).toBeTruthy();
  press("Ver el plano 1 de frente");
  expect(Math.abs((onLook.mock.calls[0]![0] as number[])[2]!)).toBeCloseTo(1, 6);
  press("Quitar el plano 1");
  expect(planes).toEqual([[id(0), id(1), id(3)]]);
});
