import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseCif } from "../core/cif";
import { keepMainAlternative, translateSites } from "../core/editing";
import { OrderingPanel } from "./OrderingPanel";

const file = (rows: string) => parseCif(`data_t
_cell_length_a 10
_cell_length_b 10
_cell_length_c 10
_cell_angle_alpha 90
_cell_angle_beta 90
_cell_angle_gamma 90
loop_
_atom_site_label
_atom_site_type_symbol
_atom_site_fract_x
_atom_site_fract_y
_atom_site_fract_z
_atom_site_occupancy
_atom_site_disorder_group
C1 C 0.5 0.5 0.5 1 .
${rows}
`, "t.cif");
const disordered = file("O1A O 0.62 0.55 0.5 0.4 1\nN1B N 0.62 0.45 0.5 0.6 2");

afterEach(cleanup);

describe("ordering panel", () => {
  it("says what changes and hands over the atoms", () => {
    const keep = vi.fn();
    render(<OrderingPanel structure={disordered} language="es" onKeep={keep} />);
    expect(screen.getByRole("status").textContent).toContain("O 0.4 → 0, N 0.6 → 1");
    fireEvent.click(screen.getByRole("button", { name: "Dejar solo la posición principal" }));
    expect(keep).toHaveBeenCalledWith([disordered.sites[1]!.id], [disordered.sites[2]!.id]);
  });
  it("explains what was done, and why it is not offered after an edit", () => {
    const { rerender } = render(<OrderingPanel structure={keepMainAlternative(disordered, [disordered.sites[1]!.id], [disordered.sites[2]!.id])} language="en" onKeep={vi.fn()} />);
    expect(screen.getByRole("status").textContent).toContain("1 atom was removed");
    rerender(<OrderingPanel structure={translateSites(disordered, [disordered.sites[0]!.id], [0.1, 0, 0])} language="en" onKeep={vi.fn()} />);
    expect(screen.queryByText(/undo the changes/)).not.toBeNull();
  });
  it("shows nothing for an ordered crystal", () => {
    const { container } = render(<OrderingPanel structure={file("O1 O 0.62 0.55 0.5 1 .")} language="es" onKeep={vi.fn()} />);
    expect(container.childElementCount).toBe(0);
  });
});
