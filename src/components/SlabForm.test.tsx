import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SlabForm } from "./SlabForm";

describe("Miller-slab form semantics", () => {
  afterEach(cleanup);
  it.each([
    {
      language: "es" as const,
      layerName: "Capas equivalentes del slab",
      explanation: "Usa una celda convencional para comparar con ASE; algunos índices pueden producir terminaciones distintas. La terminación indica los planos de átomos de abajo y de arriba; no se evalúa su estabilidad. Se añade vacío por cada lado.",
    },
    {
      language: "en" as const,
      layerName: "Slab equivalent layers",
      explanation: "Use a conventional cell for ASE comparisons; some Miller indices may produce different terminations. The termination names the bottom and top atomic planes; its stability is not evaluated. Vacuum is added on each side.",
    },
  ])("describes the equivalent-layer contract in $language and submits it", ({ language, layerName, explanation }) => {
    const onApply = vi.fn();
    render(<SlabForm language={language} onApply={onApply} />);

    const repeatInput = screen.getByRole("spinbutton", { name: layerName });
    expect(repeatInput.getAttribute("aria-describedby")).toBe("slab-layer-help");
    expect(screen.getByText(explanation)).toBeTruthy();
    fireEvent.change(repeatInput, { target: { value: "4" } });
    fireEvent.submit(repeatInput.closest("form")!);

    expect(onApply).toHaveBeenCalledWith([0, 0, 1], 4, 10);
  });

  it("offers the available terminations and forgets the choice when the indices change", () => {
    const onApply = vi.fn();
    render(<SlabForm language="en" onApply={onApply} terminationsFor={() => [{ bottom: "O2Ti2", top: "O" }, { bottom: "O", top: "O" }]} />);
    const select = screen.getByRole("combobox", { name: "Slab termination" });
    fireEvent.change(select, { target: { value: "1" } });
    fireEvent.submit(select.closest("form")!);
    expect(onApply).toHaveBeenLastCalledWith([0, 0, 1], 3, 10, 1);
    fireEvent.change(screen.getByRole("spinbutton", { name: "Miller h" }), { target: { value: "1" } });
    fireEvent.submit(select.closest("form")!);
    expect(onApply).toHaveBeenLastCalledWith([1, 0, 1], 3, 10);
  });
});
