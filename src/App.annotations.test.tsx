// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import App from "./App";

afterEach(() => { cleanup(); localStorage.clear(); });

describe("distance labels", () => {
  it("adds a measured distance once, and drops it when another file is opened", async () => {
    const { container } = render(<App />);
    const input = () => container.querySelector('input[type="file"]') as HTMLInputElement;
    const open = (name: string, text: string) => fireEvent.change(input(), { target: { files: [new File([text], name)] } });
    open("co.xyz", "2\nco\nC 0 0 0\nO 1.128 0 0\n");
    await screen.findByText(/^(Medir distancia|Measure distance)$/);
    const measure = () => within(container.querySelector("#tool-panel-measure") as HTMLElement);
    fireEvent.click(measure().getByText(/^(Medir distancia|Measure distance)$/));
    for (const index of [0, 1]) fireEvent.click(container.querySelectorAll<HTMLElement>(".atom-list-row")[index]!);
    const label = await measure().findByText(/Anotar en la imagen|Label on image/);
    fireEvent.click(label);
    fireEvent.click(label);
    expect(measure().getByText(/(Quitar anotaciones|Remove labels) \(1\)/)).toBeTruthy();
    open("n2.xyz", "2\nn2\nN 0 0 0\nN 1.098 0 0\n");
    await waitFor(() => expect(measure().queryByText(/Quitar anotaciones|Remove labels/)).toBeNull());
  });
});
