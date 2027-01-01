// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { parseXyz } from "../core/xyz";
import { RingPanel } from "./RingPanel";

afterEach(cleanup);

it("lists the stacked rings, selects one and says when there are none", () => {
  const ring = (z: number) => [0, 1, 2, 3, 4, 5].map((i) => `C ${1.39 * Math.cos(i * Math.PI / 3)} ${1.39 * Math.sin(i * Math.PI / 3)} ${z}`);
  const pair = parseXyz(`12\n\n${[...ring(0), ...ring(3.5)].join("\n")}\n`, "pair.xyz");
  const onSelect = vi.fn();
  const onShown = vi.fn();
  const props = { language: "es", shown: false, onShown, onSelect } as const;
  const { rerender } = render(<RingPanel structure={pair} {...props} />);
  expect(screen.getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["Cg1···Cg2", "3.500", "3.500", "0.000", "0.0"]);
  fireEvent.click(screen.getByRole("button", { name: "Cg1···Cg2" }));
  expect(onSelect).toHaveBeenCalledWith(pair.sites[0]!.id);
  fireEvent.click(screen.getByLabelText("Dibujar"));
  expect(onShown).toHaveBeenCalledWith(true);
  rerender(<RingPanel structure={{ ...pair, sites: pair.sites.slice(0, 6) }} {...props} />);
  expect(screen.getByText("No hay anillos apilados.")).toBeTruthy();
  rerender(<RingPanel structure={{ ...pair, sites: pair.sites.slice(0, 5) }} {...props} />);
  expect(screen.getByText("No hay anillos planos de 5 o 6 átomos.")).toBeTruthy();
});
