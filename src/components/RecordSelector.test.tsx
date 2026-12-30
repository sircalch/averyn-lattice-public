// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { parseMolfile } from "../core/mol";
import { RecordSelector } from "./RecordSelector";

afterEach(cleanup);

it("lists the molecules of an SDF and locks the choice after an edit", () => {
  const water = readFileSync("fixtures/isotope-water.sdf", "utf8").replace(/\s*\$\$\$\$\s*$/, "\n");
  const structure = parseMolfile([water, water.replace(/^.*/, "second")].map((text) => `${text}$$$$\n`).join(""), "two.sdf");
  const change = vi.fn();
  const { rerender } = render(<RecordSelector structure={structure} language="es" onChange={change} />);
  expect(screen.getAllByRole("option")[1]!.textContent).toBe("2 · second");
  fireEvent.change(screen.getByLabelText("Molécula"), { target: { value: "1" } });
  expect(change).toHaveBeenCalledWith(1);
  rerender(<RecordSelector structure={{ ...structure, operations: [{ type: "set-formal-charge", siteId: "mol:1" }] }} language="es" onChange={change} />);
  expect((screen.getByLabelText("Molécula") as HTMLSelectElement).disabled).toBe(true);
});
