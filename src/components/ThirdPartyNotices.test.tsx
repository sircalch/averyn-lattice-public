import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThirdPartyNotices } from "./ThirdPartyNotices";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

describe("ThirdPartyNotices", () => {
  beforeEach(() => {
    invoke.mockReset();
  });
  afterEach(() => cleanup());

  it("reads nothing until the user opens it, then shows the file text in a named dialog", async () => {
    invoke.mockResolvedValue({ available: true, text: "AVISOS DE TERCEROS - fixture", bytes: 28 });
    render(<ThirdPartyNotices language="es" />);
    expect(invoke).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Avisos de terceros" }));
    const dialog = screen.getByRole("dialog", { name: "Avisos y licencias de terceros" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    await waitFor(() => expect(screen.getByText("AVISOS DE TERCEROS - fixture")).toBeTruthy());
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("third_party_notices");
  });

  it("says plainly when the file is missing instead of showing an empty dialog", async () => {
    invoke.mockResolvedValue({ available: false, reason: "missing" });
    render(<ThirdPartyNotices language="en" />);
    fireEvent.click(screen.getByRole("button", { name: "Third-party notices" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/not available in this installation/);
  });

  it("treats a failed read as unavailable", async () => {
    invoke.mockRejectedValue(new Error("boom"));
    render(<ThirdPartyNotices language="es" />);
    fireEvent.click(screen.getByRole("button", { name: "Avisos de terceros" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/no está disponible/);
  });

  it("closes with the button or Escape and returns focus to the entry that opened it", async () => {
    invoke.mockResolvedValue({ available: true, text: "texto", bytes: 5 });
    render(<ThirdPartyNotices language="es" />);
    const entry = screen.getByRole("button", { name: "Avisos de terceros" });
    fireEvent.click(entry);
    await screen.findByText("texto");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cerrar" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(entry);

    fireEvent.click(entry);
    fireEvent.click(screen.getByRole("button", { name: "Cerrar" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    // The second opening reuses the text already read.
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("does not move focus again when the text arrives after the dialog is already open", async () => {
    let deliver: (value: unknown) => void = () => {};
    invoke.mockReturnValue(new Promise((resolve) => { deliver = resolve; }));
    render(<><button type="button">otro</button><ThirdPartyNotices language="es" /></>);
    fireEvent.click(screen.getByRole("button", { name: "Avisos de terceros" }));
    const elsewhere = screen.getByRole("button", { name: "otro" });
    elsewhere.focus();
    deliver({ available: true, text: "texto tardío", bytes: 12 });
    await screen.findByText("texto tardío");
    // A second pass of the effects must have run before this check.
    await act(async () => {});
    expect(document.activeElement).toBe(elsewhere);
  });
});
