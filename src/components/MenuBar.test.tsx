import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MenuBar } from "./MenuBar";

afterEach(cleanup);

const setup = () => {
  const run = vi.fn(), blocked = vi.fn();
  render(<MenuBar label="Menu" menus={[
    { title: "File", items: [{ label: "Open", shortcut: "Ctrl+O", run }, null, { label: "Save", disabled: true, run: blocked }] },
    { title: "Edit", items: [{ label: "Undo", run }] },
  ]} />);
  return { run, blocked };
};

describe("menu bar", () => {
  it("opens, runs an entry and closes", () => {
    const { run } = setup();
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "File" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Open/ }));
    expect(run).toHaveBeenCalledOnce();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("does not run a disabled entry", () => {
    const { blocked } = setup();
    fireEvent.click(screen.getByRole("menuitem", { name: "File" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Save" }));
    expect(blocked).not.toHaveBeenCalled();
  });

  it("works with the keyboard", () => {
    setup();
    const file = screen.getByRole("menuitem", { name: "File" });
    file.focus();
    fireEvent.keyDown(file, { key: "ArrowDown" });
    fireEvent.keyDown(file, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toContain("Open");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(screen.getByRole("menu", { name: "Edit" })).toBeTruthy();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement?.textContent).toBe("Edit");
  });
});
