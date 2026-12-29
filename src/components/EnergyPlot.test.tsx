// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { frameEnergies } from "../core/frameEnergies";
import { parseQcOutput } from "../core/qcOutput";
import { EnergyPlot } from "./EnergyPlot";

afterEach(cleanup);
const structure = parseQcOutput(readFileSync("fixtures/synthetic-orca-opt.out", "utf8"), "water.out");

describe("energy plot", () => {
  it("reads one energy per frame", () => {
    expect(frameEnergies(structure.sourceText)).toEqual([-76.3, -76.31]);
    expect(frameEnergies("1\nplain\nH 0 0 0\n")).toEqual([undefined]);
  });
  it("shows energies relative to the lowest and opens the clicked geometry", () => {
    const onChange = vi.fn();
    render(<EnergyPlot xyz={structure.sourceText} frame={1} locked={false} language="en" filename="water.xyz" onChange={onChange} />);
    expect(screen.getByRole("status").textContent).toBe("E = -76.31 Eh · +0.00 kcal/mol");
    fireEvent.click(screen.getByRole("button", { name: "Geometry 1: 6.28 kcal/mol" }));
    expect(onChange).toHaveBeenCalledWith(0);
  });
  it("is absent without at least two energies", () => {
    const { container } = render(<EnergyPlot xyz={"1\nplain\nH 0 0 0\n1\nplain\nH 0 0 1\n"} frame={0} locked={false} language="es" filename="a.xyz" onChange={() => undefined} />);
    expect(container.innerHTML).toBe("");
  });
});
