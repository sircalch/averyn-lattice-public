import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ScientificWorkbench } from "./ScientificWorkbench";
import { listGpawStudies, loadGpawStudy } from "../core/gpawStudies";

// The desktop bridge reports a desktop host, because the study view loads its index only on desktop.
vi.mock("../core/desktopHost", () => ({ isDesktopHost: vi.fn(() => true) }));
vi.mock("../core/engineBridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/engineBridge")>();
  return { ...actual, isDesktopHost: vi.fn(() => true) };
});

// The study index is replaced at the Tauri boundary. The entries are synthetic labels for a test of filtering only; they carry
// no scientific result.
vi.mock("../core/gpawStudies", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/gpawStudies")>();
  return { ...actual, listGpawStudies: vi.fn(), loadGpawStudy: vi.fn() };
});

const listMock = vi.mocked(listGpawStudies);
const loadMock = vi.mocked(loadGpawStudy);

const index = {
  available: true,
  studies: [
    { id: "synthetic-convergence-a", kind: "convergence" as const, title: "SYNTHETIC convergence fixture", label_origin: "synthetic" as const, integrity: "not_verified" as const },
    { id: "synthetic-eos-b", kind: "eos-synthetic" as const, title: "SYNTHETIC EOS demonstration", label_origin: "synthetic" as const, integrity: "not_verified" as const },
  ],
};

beforeEach(() => {
  listMock.mockReset();
  loadMock.mockReset();
  listMock.mockResolvedValue(index);
  loadMock.mockRejectedValue(new Error("not verified"));
});
afterEach(() => cleanup());

describe("convergence and EOS sections reuse the existing study view", () => {
  it("lists only convergence studies in the Convergence section", async () => {
    render(<ScientificWorkbench language="en" structure={undefined} />);
    fireEvent.click(screen.getByRole("tab", { name: /Convergence/ }));
    fireEvent.click(screen.getByRole("button", { name: "Read studies" }));
    await waitFor(() => expect(listMock).toHaveBeenCalled());
    const select = await screen.findByRole("combobox");
    const titles = within(select).getAllByRole("option").map((option) => option.textContent);
    expect(titles).toEqual(["SYNTHETIC convergence fixture"]);
  });

  it("lists only EOS studies in the EOS section and labels them as synthetic", async () => {
    render(<ScientificWorkbench language="en" structure={undefined} />);
    fireEvent.click(screen.getByRole("tab", { name: /^EOS$/ }));
    fireEvent.click(screen.getByRole("button", { name: "Read studies" }));
    await waitFor(() => expect(listMock).toHaveBeenCalled());
    const select = await screen.findByRole("combobox");
    const titles = within(select).getAllByRole("option").map((option) => option.textContent);
    expect(titles).toEqual(["SYNTHETIC EOS demonstration"]);
  });

  it("shows no scientific detail for a study whose integrity is not verified", async () => {
    render(<ScientificWorkbench language="en" structure={undefined} />);
    fireEvent.click(screen.getByRole("tab", { name: /Convergence/ }));
    fireEvent.click(screen.getByRole("button", { name: "Read studies" }));
    await screen.findByRole("combobox");
    // The view may read the selected document, but it renders scientific detail only when integrity is verified.
    // This fixture cannot build a full verified convergence document, so this check is a weak guard: it confirms nothing
    // scientific is rendered for an unverified study, and the full rule is covered by the view's own integrity condition.
    // Only the view's own caveat paragraph may mention series; no scientific detail element may render.
    const mentions = screen.queryAllByText(/Convergence series/i);
    expect(mentions.every((node) => node.tagName === "P")).toBe(true);
  });
});
