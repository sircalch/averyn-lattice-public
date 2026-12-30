import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AtomList, ROW_HEIGHT } from "./AtomList";

afterEach(cleanup);

const sites = Array.from({ length: 10_000 }, (_, index) => ({
  id: `atom-${index}`,
  label: `ATOM-${index}`,
  element: "C",
  position: [index, 0, 0] as const,
}));

describe("virtualized atom list", () => {
  it("keeps only a bounded window of sites in the accessible tree", () => {
    const { getByRole } = render(
      <AtomList sites={sites} selectedId={undefined} selectedGroupIds={[]} language="en" onSelect={vi.fn()} onToggleGroupSite={vi.fn()} />,
    );
    const list = getByRole("list", { name: "Atomic sites" });
    expect(list.getAttribute("aria-setsize")).toBe("10000");
    expect(within(list).getAllByRole("listitem").length).toBeLessThanOrEqual(20);
    expect(within(list).getByText("ATOM-0")).toBeTruthy();
  });

  it("renders and selects the correct items after scrolling", () => {
    const onSelect = vi.fn();
    const onToggleGroupSite = vi.fn();
    const { getByRole } = render(
      <AtomList sites={sites} selectedId={undefined} selectedGroupIds={[]} language="en" onSelect={onSelect} onToggleGroupSite={onToggleGroupSite} />,
    );
    const list = getByRole("list", { name: "Atomic sites" });
    fireEvent.scroll(list, { target: { scrollTop: ROW_HEIGHT * 500 } });

    const row = within(list).getByRole("button", { name: /ATOM-500/ });
    fireEvent.click(row);
    fireEvent.click(within(list).getByRole("checkbox", { name: /ATOM-500/ }));
    expect(onSelect).toHaveBeenCalledWith("atom-500");
    expect(onToggleGroupSite).toHaveBeenCalledWith("atom-500");
    expect(within(list).getAllByRole("listitem").length).toBeLessThanOrEqual(20);
  });
});
