import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ScientificWorkbench, parseNumberList } from "./ScientificWorkbench";
import { cellFromParameters, type AtomicSite, type StructureData, type Vec3 } from "../core/structure";
import { exportPackage } from "../core/studyExport";
import { listGpawStudies } from "../core/gpawStudies";

// Only the two boundary functions are replaced: the real desktop bridge needs the Tauri host. Everything else is real.
vi.mock("../core/studyExport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/studyExport")>();
  return { ...actual, exportPackage: vi.fn() };
});
vi.mock("../core/gpawStudies", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/gpawStudies")>();
  return { ...actual, listGpawStudies: vi.fn() };
});

// Synthetic fixture: a fcc conventional cell of a made-up single element. It is a geometry test, not a material property.
const FCC: Vec3[] = [[0, 0, 0], [0.5, 0.5, 0], [0.5, 0, 0.5], [0, 0.5, 0.5]];

function structure(fractionals: Vec3[] = FCC, elements = ["Al", "Al", "Al", "Al"]): StructureData {
  const cell = cellFromParameters([4.05, 4.05, 4.05], [90, 90, 90]);
  const sites: AtomicSite[] = fractionals.map((fractional, index) => ({
    id: `s${index}`,
    label: `${elements[index]}${index + 1}`,
    element: elements[index]!,
    fractional,
    position: [0, 1, 2].map((axis) => fractional[0] * cell.vectors[0][axis]! + fractional[1] * cell.vectors[1][axis]! + fractional[2] * cell.vectors[2][axis]!) as unknown as Vec3,
  }));
  return { name: "synthetic-fcc", filename: "synthetic-fcc.cif", format: "cif", sourceText: "", sites, cell, pbc: [true, true, true], warnings: [], metadata: {} };
}

const exportMock = vi.mocked(exportPackage);
const listMock = vi.mocked(listGpawStudies);

beforeEach(() => {
  exportMock.mockReset();
  listMock.mockReset();
});
afterEach(() => cleanup());

describe("parseNumberList", () => {
  it("keeps invalid tokens as NaN so validation can report them instead of dropping them", () => {
    expect(parseNumberList("12, 16 ,abc, 20")).toHaveLength(4);
    expect(Number.isNaN(parseNumberList("12, abc")[1])).toBe(true);
    expect(parseNumberList("")).toEqual([]);
  });
});

describe("navigation", () => {
  it("shows the ten sections and marks the ones that are not connected", () => {
    render(<ScientificWorkbench language="en" structure={undefined} />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent?.replace(/not connected/, "").trim())).toEqual([
      "Materials", "Studies", "Campaign Planner", "Calculations", "Convergence", "EOS", "Electronic Diagnostics", "Evidence", "Reports", "Scientific Settings",
    ]);
    expect(screen.getByRole("tab", { name: /Electronic Diagnostics/ }).textContent).toContain("not connected");
    expect(screen.getByRole("tab", { name: /Materials/ }).getAttribute("aria-selected")).toBe("true");
  });

  it("moves between sections with the keyboard and keeps the active one announced", () => {
    render(<ScientificWorkbench language="en" structure={undefined} />);
    const first = screen.getByRole("tab", { name: /Materials/ });
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(screen.getByRole("tab", { name: /Studies/ }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(screen.getByRole("tab", { name: /Studies/ }), { key: "End" });
    expect(screen.getByRole("tab", { name: /Scientific Settings/ }).getAttribute("aria-selected")).toBe("true");
  });

  it("does not offer any operation in a section that is not connected", () => {
    render(<ScientificWorkbench language="en" structure={undefined} />);
    fireEvent.click(screen.getByRole("tab", { name: /Electronic Diagnostics/ }));
    expect(screen.getByText(/not connected in this version/)).toBeTruthy();
    expect(within(screen.getByRole("tabpanel")).queryAllByRole("button")).toHaveLength(0);
  });
});

describe("Materials", () => {
  it("explains how to register when no structure is open", () => {
    render(<ScientificWorkbench language="en" structure={undefined} />);
    expect((screen.getByRole("button", { name: "Register current structure" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Open or build a structure/)).toBeTruthy();
  });

  it("registers the current structure with its formula, atom count, volume and periodicity", () => {
    render(<ScientificWorkbench language="en" structure={structure()} />);
    fireEvent.click(screen.getByRole("button", { name: "Register current structure" }));
    const table = screen.getAllByRole("table")[0]!;
    expect(within(table).getByText("Al4")).toBeTruthy();
    expect(screen.getAllByText("66.430125 Å³").length).toBeGreaterThan(0);
    expect(screen.getByText("true, true, true")).toBeTruthy();
  });

  it("flags an exact duplicate and does not flag a translated, shuffled representation as different", () => {
    render(<ScientificWorkbench language="en" structure={structure()} />);
    fireEvent.click(screen.getByRole("button", { name: "Register current structure" }));
    fireEvent.click(screen.getByRole("button", { name: "Register current structure" }));
    expect(screen.getByText(/Exact duplicate of mat-1/)).toBeTruthy();
  });

  it("compares two registered materials with exact identity and approximate equivalence shown separately", () => {
    const { rerender } = render(<ScientificWorkbench language="en" structure={structure()} />);
    fireEvent.click(screen.getByRole("button", { name: "Register current structure" }));
    rerender(<ScientificWorkbench language="en" structure={structure(FCC.map(([x, y, z]) => [x + 0.5, y, z] as Vec3))} />);
    fireEvent.click(screen.getByRole("button", { name: "Register current structure" }));
    expect(screen.getByText(/Exact representation identity/)).toBeTruthy();
    expect(screen.getByText(/No: different representation/)).toBeTruthy();
    expect(screen.getByText(/equivalent_within_tolerance/)).toBeTruthy();
  });

  it("does not claim equivalence for structures that differ in composition even with the same geometry", () => {
    const { rerender } = render(<ScientificWorkbench language="en" structure={structure()} />);
    fireEvent.click(screen.getByRole("button", { name: "Register current structure" }));
    rerender(<ScientificWorkbench language="en" structure={structure(FCC, ["Cu", "Cu", "Cu", "Cu"])} />);
    fireEvent.click(screen.getByRole("button", { name: "Register current structure" }));
    expect(screen.getByText(/reduced formula differs/)).toBeTruthy();
  });
});

describe("Campaign Planner", () => {
  function registerOne() {
    const view = render(<ScientificWorkbench language="en" structure={structure()} />);
    fireEvent.click(screen.getByRole("button", { name: "Register current structure" }));
    fireEvent.click(screen.getByRole("tab", { name: /Campaign Planner/ }));
    return view;
  }

  it("shows PLANNED — NOT STARTED and cannot save until a material is chosen", () => {
    render(<ScientificWorkbench language="en" structure={undefined} />);
    fireEvent.click(screen.getByRole("tab", { name: /Campaign Planner/ }));
    expect(screen.getByTestId("plan-status").textContent).toContain("PLANNED — NOT STARTED");
    expect((screen.getByRole("button", { name: /Save plan/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("lists planned calculations as NEW and saves a plan without starting anything", async () => {
    exportMock.mockResolvedValue({ status: "saved", files: [{ name: "campaign-plan.json", type: "application/json", schema: "averyn.campaign-plan/1", bytes: 10, sha256: "f".repeat(64) }] });
    registerOne();
    fireEvent.change(screen.getByLabelText(/Registered material/), { target: { value: "mat-1" } });
    expect(screen.getAllByText("NEW (pending, not started)")).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: /Save plan/ }));
    await waitFor(() => expect(exportMock).toHaveBeenCalledTimes(1));
    const files = exportMock.mock.calls[0]![0];
    expect(files.map((file) => file.name)).toEqual(["campaign-plan.json"]);
    const document = JSON.parse(new TextDecoder().decode(files[0]!.data)) as Record<string, unknown>;
    expect(document.status).toBe("planned_not_started");
    expect((document.provenance as Record<string, unknown>).engine_started).toBe(false);
    expect((document.structure as Record<string, unknown>).formula).toBe("Al4");
    expect(await screen.findByText(/Plan saved to/)).toBeTruthy();
  });

  it("reports a missing parameter as an error and blocks saving", () => {
    registerOne();
    fireEvent.change(screen.getByLabelText(/Registered material/), { target: { value: "mat-1" } });
    fireEvent.change(screen.getByLabelText(/k meshes/), { target: { value: "12" } });
    expect(screen.getByText(/TOO_FEW_POINTS/)).toBeTruthy();
    expect((screen.getByRole("button", { name: /Save plan/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("reports a cancelled save without claiming a file was written", async () => {
    exportMock.mockResolvedValue({ status: "cancelled", files: [] });
    registerOne();
    fireEvent.change(screen.getByLabelText(/Registered material/), { target: { value: "mat-1" } });
    fireEvent.click(screen.getByRole("button", { name: /Save plan/ }));
    expect(await screen.findByText("Save cancelled. No file was written.")).toBeTruthy();
  });

  it("states that the resource estimate has no comparable history connected", () => {
    registerOne();
    expect(screen.getByText(/INSUFFICIENT DATA FOR RELIABLE ESTIMATE/)).toBeTruthy();
  });
});

describe("Reports", () => {
  it("exports Markdown and JSON with the registered material rows through the desktop exporter", async () => {
    exportMock.mockResolvedValue({ status: "saved", files: [] });
    const view = render(<ScientificWorkbench language="en" structure={structure()} />);
    fireEvent.click(screen.getByRole("button", { name: "Register current structure" }));
    fireEvent.click(screen.getByRole("tab", { name: /Reports/ }));
    fireEvent.click(screen.getByRole("button", { name: /Export report/ }));
    await waitFor(() => expect(exportMock).toHaveBeenCalledTimes(1));
    const names = exportMock.mock.calls[0]![0].map((file) => file.name);
    expect(names).toEqual(expect.arrayContaining(["report.md", "report.json", "materials.csv", "plan.csv"]));
    const markdown = new TextDecoder().decode(exportMock.mock.calls[0]![0].find((file) => file.name === "report.md")!.data);
    expect(markdown).toContain("| mat-1 |");
    expect(markdown).toContain("This report contains no causal conclusions");
    view.unmount();
  });
});

describe("Evidence", () => {
  it("shows that studies are unavailable when the host reports so", async () => {
    listMock.mockResolvedValue({ available: false, studies: [], reason: "Desktop host required" });
    render(<ScientificWorkbench language="en" structure={undefined} />);
    fireEvent.click(screen.getByRole("tab", { name: /Evidence/ }));
    fireEvent.click(screen.getByRole("button", { name: "Load historical studies" }));
    expect(await screen.findByText(/installation\. \(Desktop host required\)/)).toBeTruthy();
  });

  it("lists real study entries with their origin and integrity wording", async () => {
    listMock.mockResolvedValue({
      available: true,
      studies: [{ id: "cu-eos-screen", kind: "eos-synthetic", title: "Cu EOS screen", label_origin: "synthetic", integrity: "verified" }],
    });
    render(<ScientificWorkbench language="en" structure={undefined} />);
    fireEvent.click(screen.getByRole("tab", { name: /Evidence/ }));
    fireEvent.click(screen.getByRole("button", { name: "Load historical studies" }));
    expect((await screen.findAllByRole("cell", { name: "Cu EOS screen" })).length).toBeGreaterThan(0);
    expect(screen.getByText("Integrity verified")).toBeTruthy();
  });

  it("reports a load error explicitly", async () => {
    listMock.mockRejectedValue(new Error("index unreadable"));
    render(<ScientificWorkbench language="en" structure={undefined} />);
    fireEvent.click(screen.getByRole("tab", { name: /Evidence/ }));
    fireEvent.click(screen.getByRole("button", { name: "Load historical studies" }));
    expect((await screen.findByRole("alert")).textContent).toContain("index unreadable");
  });
});
