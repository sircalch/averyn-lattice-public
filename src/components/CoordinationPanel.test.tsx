// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { parsePoscar } from "../core/poscar";
import { CoordinationPanel } from "./CoordinationPanel";

afterEach(cleanup);
const nacl = parsePoscar("NaCl\n1\n0 2.82 2.82\n2.82 0 2.82\n2.82 2.82 0\nNa Cl\n1 1\nDirect\n0 0 0\n.5 .5 .5\n", "POSCAR");

it("shows the neighbours of the selected atom and follows the typed distance", () => {
  const { container } = render(<CoordinationPanel structure={nacl} selectedId={nacl.sites[0]!.id} language="es" />);
  const count = () => container.querySelector(".coordination-summary dd")!.textContent;
  expect(count()).toBe("6");
  expect(screen.getByText("Ángulos (15)")).toBeTruthy();
  expect(screen.getByText("0.00°²")).toBeTruthy();
  const limit = screen.getByLabelText("Distancia máxima (Å)");
  fireEvent.change(limit, { target: { value: "4,0" } });
  expect(count()).toBe("18");
  fireEvent.change(limit, { target: { value: "50" } });
  expect(screen.getByRole("alert").textContent).toMatch(/entre 0.5 y 6/);
});

it("gives no mean or shape index when a neighbour is partly occupied", () => {
  const mixed = { ...nacl, sites: nacl.sites.map((site, i) => i ? { ...site, occupancy: 0.5 } : site) };
  render(<CoordinationPanel structure={mixed} selectedId={mixed.sites[0]!.id} language="en" />);
  expect(screen.queryByText("Mean distance")).toBeNull();
  expect(screen.getByRole("alert").textContent).toMatch(/partly occupied/);
});
