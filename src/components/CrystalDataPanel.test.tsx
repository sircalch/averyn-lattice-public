// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { parseCif } from "../core/cif";
import { CrystalDataPanel } from "./CrystalDataPanel";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const text = readFileSync("fixtures/cod-9008678.cif", "utf8");

it("shows the table, copies it and says what does not agree", async () => {
  const writeText = vi.fn(() => Promise.resolve());
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const { rerender } = render(<CrystalDataPanel structure={parseCif(text, "halite.cif")} language="es" />);
  expect(screen.getByRole("row", { name: /Grupo espacial/ }).textContent).toBe("Grupo espacialFm3m (225)");
  expect(screen.queryByRole("note")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Copiar tabla" }));
  expect(await screen.findByRole("button", { name: "Copiada" })).toBeTruthy();
  expect(writeText).toHaveBeenCalledWith(expect.stringContaining("Sistema cristalino\tCúbico"));
  rerender(<CrystalDataPanel structure={parseCif(text.replace(/^_cell_volume.*$/m, "_cell_volume 200.0"), "halite.cif")} language="es" />);
  expect(screen.getByRole("note").textContent).toMatch(/El volumen del archivo es 200.0, pero la celda da 179/);
});
