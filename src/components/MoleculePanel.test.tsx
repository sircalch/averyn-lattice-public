// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { parseXyz } from "../core/xyz";
import { MoleculePanel } from "./MoleculePanel";

afterEach(cleanup);
const text = "3\n\nN 0 0 0\nC 1.2 0 0\nO 1.8 1.2 0\n";

it("superposes the molecule of a file, draws it and stops drawing it on closing", async () => {
  const onView = vi.fn();
  const { unmount } = render(<MoleculePanel structure={parseXyz(text, "a.xyz")} selectedId="0" language="es" onView={onView} onClose={() => {}} />);
  const pick = (content: string, name: string) => fireEvent.change(screen.getByLabelText("Archivo con la otra molécula"), { target: { files: [new File([content], name)] } });
  pick("3\n\nO 1.8 0 1.2\nN 0 0 0\nC 1.2 0 0\n", "b.xyz");
  expect((await screen.findByText("RMSD 0.000 Å")).parentElement!.textContent).toContain("b.xyz");
  // The drawing follows the text a moment later.
  await waitFor(() => expect(onView.mock.lastCall![0]?.sticks).toHaveLength(2));
  expect(screen.getAllByRole("table")).toHaveLength(2);
  pick("1\n\nHe 0 0 0\n", "c.xyz");
  expect((await screen.findByRole("alert")).textContent).toMatch(/mismos átomos/);
  await waitFor(() => expect(onView.mock.lastCall![0]).toBeUndefined());
  pick("x", "c.doc");
  expect(await screen.findByText(/Ese formato no se puede comparar/)).toBeTruthy();
  unmount();
  expect(onView.mock.lastCall![0]).toBeUndefined();
});
