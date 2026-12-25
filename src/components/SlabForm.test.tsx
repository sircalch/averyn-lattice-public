import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SlabForm } from "./SlabForm";

describe("Miller-slab form semantics", () => {
  it.each([
    {
      language: "es" as const,
      layerName: "Capas equivalentes del slab",
      explanation: "Usa una celda convencional para comparar con ASE; algunos índices pueden producir terminaciones distintas. La terminación es determinista; no se evalúan alternativas ni estabilidad. Se añade vacío por cada lado.",
    },
    {
      language: "en" as const,
      layerName: "Slab equivalent layers",
      explanation: "Use a conventional cell for ASE comparisons; some Miller indices may produce different terminations. The termination is deterministic; alternatives and stability are not evaluated. Vacuum is added on each side.",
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
});
