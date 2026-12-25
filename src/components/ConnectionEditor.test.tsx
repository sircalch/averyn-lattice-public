import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { AtomicSite } from "../core/structure";
import { ConnectionEditor } from "./ConnectionEditor";

describe("large-structure connection target picker", () => {
  it("bounds rendered choices and lets users search the full site inventory", () => {
    const sites: AtomicSite[] = Array.from({ length: 5_000 }, (_, index) => ({
      id: `site-${index}`,
      label: `SITE ${String(index).padStart(4, "0")}`,
      element: index % 2 === 0 ? "C" : "N",
      position: [index, 0, 0],
    }));
    const onSet = vi.fn();
    render(<ConnectionEditor sites={sites} selectedId="site-0" connections={[]} language="en" onSet={onSet} onBondOrder={vi.fn()} />);

    const targetPicker = screen.getByRole("combobox", { name: "Second connection atom" }) as HTMLSelectElement;
    expect(targetPicker.options.length).toBeLessThanOrEqual(51);
    fireEvent.change(screen.getByRole("searchbox", { name: "Find site to connect" }), { target: { value: "SITE 4999" } });
    expect(targetPicker.options.length).toBe(2); // The current choice remains available alongside the search result.
    fireEvent.change(targetPicker, { target: { value: "site-4999" } });
    fireEvent.click(screen.getByRole("button", { name: "Add connection" }));
    expect(onSet).toHaveBeenCalledWith("site-4999", true, undefined);
  });
});
