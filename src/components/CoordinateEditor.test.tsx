import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CoordinateEditor } from "./CoordinateEditor";

describe("coordinate editor interaction", () => {
  it("applies three Cartesian values and rejects a missing component", () => {
    const onApply = vi.fn();
    render(<CoordinateEditor site={{ id: "na-0", label: "Na", element: "Na", position: [0, 0, 0] }} language="es" onApply={onApply} />);
    fireEvent.change(screen.getByRole("spinbutton", { name: "x (Å)" }), { target: { value: "1.25" } });
    fireEvent.change(screen.getByRole("spinbutton", { name: "y (Å)" }), { target: { value: "-2" } });
    fireEvent.change(screen.getByRole("spinbutton", { name: "z (Å)" }), { target: { value: "3.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Aplicar cambio" }));
    expect(onApply).toHaveBeenCalledWith("na-0", [1.25, -2, 3.5]);

    fireEvent.change(screen.getByRole("spinbutton", { name: "z (Å)" }), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Aplicar cambio" }));
    expect(screen.getByRole("alert").textContent).toMatch(/tres coordenadas/i);
    expect(onApply).toHaveBeenCalledTimes(1);
  });
});
