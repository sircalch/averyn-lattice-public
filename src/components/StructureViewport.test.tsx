// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { parseXyz } from "../core/xyz";
import { StructureViewport } from "./StructureViewport";

afterEach(cleanup);

const view = (xyz: string) => render(<StructureViewport structure={parseXyz(xyz)} selectedId={undefined} onSelect={() => {}} language="en" />);

describe("hiding hydrogens", () => {
  it("removes them from the drawing and says so, then brings them back", () => {
    const { container } = view("3\nwater\nO 0 0 0\nH 0.96 0 0\nH -0.24 0.93 0\n");
    const drawn = () => container.querySelectorAll(".atom-hit-area").length;
    expect(drawn()).toBe(3);
    fireEvent.click(screen.getByLabelText("Hide hydrogens"));
    expect(drawn()).toBe(1);
    expect(screen.getByRole("status").textContent).toContain("2 hydrogens hidden");
    fireEvent.click(screen.getByLabelText("Hide hydrogens"));
    expect(drawn()).toBe(3);
  });
  it("is not offered when nothing but hydrogen would be left", () => {
    view("2\nh2\nH 0 0 0\nH 0.74 0 0\n");
    expect(screen.queryByLabelText("Hide hydrogens")).toBeNull();
  });
});
