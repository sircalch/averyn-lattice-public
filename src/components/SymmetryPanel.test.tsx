// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, expect, it } from "vitest";
import { parseXyz } from "../core/xyz";
import { SymmetryPanel } from "./SymmetryPanel";

afterEach(cleanup);

it("finds the group on request and forgets it when the structure changes", async () => {
  const structure = parseXyz(readFileSync("fixtures/halite.extxyz", "utf8"), "halite.extxyz");
  const { rerender } = render(<SymmetryPanel structure={structure} language="en" />);
  expect(screen.queryByText("CIF with symmetry")).toBeNull();
  fireEvent.click(screen.getByText("Find symmetry"));
  expect((await screen.findByText(/Fm-3m/)).textContent).toBe("Fm-3m · no. 225");
  expect(screen.getByText("CIF with symmetry")).toBeTruthy();
  rerender(<SymmetryPanel structure={{ ...structure }} language="en" />);
  expect(screen.queryByText(/Fm-3m/)).toBeNull();
});
