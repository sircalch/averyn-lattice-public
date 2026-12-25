import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToolTabs } from "./ToolTabs";

afterEach(cleanup);

describe("ToolTabs", () => {
  it("marks the active tab and wraps around with the arrow keys", () => {
    const onSelect = vi.fn();
    render(<ToolTabs language="en" active="inspect" onSelect={onSelect} />);
    expect(screen.getByRole("tab", { name: "Inspect" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(screen.getByRole("tablist"), { key: "ArrowLeft" });
    expect(onSelect).toHaveBeenCalledWith("export");
  });
});
