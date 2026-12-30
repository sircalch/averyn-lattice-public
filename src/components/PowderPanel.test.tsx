// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parsePoscar } from "../core/poscar";
import { PowderPanel } from "./PowderPanel";

afterEach(cleanup);
const copper = parsePoscar("Cu\n1.0\n3.615 0 0\n0 3.615 0\n0 0 3.615\nCu\n4\nDirect\n0 0 0\n0 0.5 0.5\n0.5 0 0.5\n0.5 0.5 0\n", "POSCAR");
const rows = Array.from({ length: 20 }, (_, index) => `${20 + index} ${index + 1}`).join("\n");

describe("powder panel", () => {
  it("lists the peaks, follows the range and closes", () => {
    const onClose = vi.fn();
    render(<PowderPanel structure={copper} language="en" onClose={onClose} />);
    expect(screen.getByRole("status").textContent).toMatch(/^4 peaks/);
    fireEvent.change(screen.getByLabelText("to (°)"), { target: { value: "60" } });
    expect(screen.getByRole("status").textContent).toMatch(/^2 peaks/);
    fireEvent.change(screen.getByLabelText("to (°)"), { target: { value: "" } });
    expect(screen.getByRole("alert").textContent).toMatch(/Check the values/);
    fireEvent.click(screen.getByText("Close"));
    expect(onClose).toHaveBeenCalled();
  });

  it("overlays a measured pattern and refuses other files", async () => {
    render(<PowderPanel structure={copper} language="en" onClose={() => {}} />);
    const pick = (name: string, text: string) => fireEvent.change(screen.getByLabelText("File with the measured pattern"), { target: { files: [Object.assign(new File([text], name), { text: async () => text })] } });
    pick("notes.txt", "hello");
    expect(await screen.findByText(/Could not be read/)).toBeTruthy();
    pick("scan.xy", rows);
    expect(await screen.findByText(/scan\.xy/)).toBeTruthy();
    expect(screen.getByRole("status").textContent).toMatch(/peaks/);
  });
});
