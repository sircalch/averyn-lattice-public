// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { PanelSection } from "./PanelSection";

afterEach(cleanup);

it("opens and closes from its title and stays as it was left", () => {
  localStorage.removeItem("averyn.openSections");
  const view = <PanelSection id="ring" className="ring-panel" title="Anillos" count={3}><p>tabla</p></PanelSection>;
  const first = render(view);
  expect(screen.queryByText("tabla")).toBeNull();
  // The count is seen while it is closed.
  expect(screen.getByText("3")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Anillos" }));
  expect(screen.getByText("tabla")).toBeTruthy();
  first.unmount();
  render(view);
  expect(screen.getByRole("button", { name: "Anillos" }).getAttribute("aria-expanded")).toBe("true");
});
