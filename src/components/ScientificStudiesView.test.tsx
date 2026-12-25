import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ScientificStudiesView } from "./ScientificStudiesView";

// The same view is embedded by the convergence and the EOS sections. Each one must name itself: the EOS section must not show the
// convergence heading and lead. Nothing is read from disk here: the study list is loaded only when the user presses "Leer estudios".
describe("ScientificStudiesView headings by section", () => {
  afterEach(() => cleanup());

  it("names the EOS section with its own heading and lead", () => {
    render(<ScientificStudiesView language="es" desktop={true} kinds={["eos-synthetic"]} />);
    expect(screen.getByRole("heading", { name: "Ecuaciones de estado" })).toBeTruthy();
    expect(screen.queryByText(/series de convergencia/)).toBeNull();
  });

  it("keeps the generic heading for the convergence section", () => {
    render(<ScientificStudiesView language="es" desktop={true} kinds={["convergence"]} />);
    expect(screen.getByRole("heading", { name: "Estudios científicos" })).toBeTruthy();
  });

  it("uses the English EOS heading when the language is English", () => {
    render(<ScientificStudiesView language="en" desktop={true} kinds={["eos-synthetic"]} />);
    expect(screen.getByRole("heading", { name: "Equations of state" })).toBeTruthy();
  });
});
