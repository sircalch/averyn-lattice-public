// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { parseXyz } from "../core/xyz";
import { HydrogenBondPanel } from "./HydrogenBondPanel";

afterEach(cleanup);

it("lists the hydrogen bonds, selects one and says when there are none", () => {
  const onSelect = vi.fn();
  const onChoice = vi.fn();
  const dimer = parseXyz("6\n\nO 0 0 0\nH 0.96 0 0\nH -0.24 0.93 0\nO 2.9 0 0\nH 3.2 0.76 0.5\nH 3.2 -0.76 0.5\n", "dimer.xyz");
  const props = { language: "es", choice: { shown: false, weak: false }, onChoice, onSelect } as const;
  const { rerender } = render(<HydrogenBondPanel structure={dimer} {...props} />);
  expect(screen.getAllByRole("cell").slice(1).map((cell) => cell.textContent)).toEqual(["1.94", "2.900", "180"]);
  fireEvent.click(screen.getByRole("button", { name: /···/ }));
  expect(onSelect).toHaveBeenCalledWith(dimer.sites[1]!.id);
  fireEvent.click(screen.getByLabelText("Dibujar"));
  expect(onChoice).toHaveBeenCalledWith({ shown: true, weak: false });
  rerender(<HydrogenBondPanel structure={{ ...dimer, sites: dimer.sites.slice(0, 3) }} {...props} />);
  expect(screen.getByText("No hay ninguno con estos criterios.")).toBeTruthy();
  rerender(<HydrogenBondPanel structure={{ ...dimer, sites: dimer.sites.slice(0, 1) }} {...props} />);
  expect(screen.getByText("La estructura no tiene hidrógenos.")).toBeTruthy();
});
