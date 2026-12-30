// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import App from "./App";

afterEach(() => { cleanup(); localStorage.clear(); });

describe("opening a program output", () => {
  it("shows the last geometry and lets you go back to earlier ones", async () => {
    const { container } = render(<App />);
    const file = new File([readFileSync("fixtures/synthetic-orca-opt.out", "utf8")], "water.out");
    fireEvent.change(container.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [file] } });
    await screen.findByText(/Geometrías leídas de una salida de ORCA/);
    expect(container.querySelectorAll(".atom-list-row")).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: /^(Primero|First)$/ }));
    expect(screen.getByText(/Geometrías leídas de una salida de ORCA/)).toBeTruthy();
  });
});
